import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { assertNoSecretFields } from "./account.js";
import { OmegaProviderStore } from "./provider-store.js";
import { listPooledAccountStatuses, selectPooledAccounts } from "./account-pool.js";
import { availableQuotaAccounts, isCredentialQuotaExhaustion, isCredentialRateLimit, withQuotaAccountFallback } from "./quota-failover.js";
import type { ModelProvider } from "@omega/core";

const request = { agent: {}, messages: [], tools: [], modalities: ["text"] } as never;
const provider = (id: string, generate: ModelProvider["generate"]): ModelProvider => ({
  id,
  supports: ["text"],
  generate,
});

async function fixture(): Promise<{ store: OmegaProviderStore; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "omega-pool-regression-"));
  return { store: new OmegaProviderStore({ dir, env: {} }), dir };
}

describe("multi-account pool regressions", () => {
  it("deduplicates an OAuth principal and refreshes it in place", async () => {
    const { store, dir } = await fixture();
    try {
      const first = await store.addAccount({
        providerId: "openai",
        label: "primary",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "chatgpt-principal-1" },
        material: {
          kind: "oauth",
          access: new RedactedSecret("access-one", "test"),
          refresh: new RedactedSecret("refresh-one", "test"),
        },
      });
      await store.markRevoked(first.id, "token_revoked");
      const refreshed = await store.addAccount({
        providerId: "openai",
        label: "refreshed",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "chatgpt-principal-1" },
        material: {
          kind: "oauth",
          access: new RedactedSecret("access-two", "test"),
          refresh: new RedactedSecret("refresh-two", "test"),
        },
      });
      expect(refreshed.id).toBe(first.id);
      expect(refreshed.status).toBe("active");
      expect((await store.list()).accounts.filter((account) => account.providerId === "openai")).toHaveLength(1);
      const secret = await store.resolveSecret(first.id);
      expect(secret?.kind === "oauth" && secret.access.reveal()).toBe("access-two");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("deduplicates an API key by fingerprint while preserving the public projection", async () => {
    const { store, dir } = await fixture();
    try {
      const first = await store.addAccount({
        providerId: "openrouter",
        label: "old label",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-pool-same-key", "test") },
      });
      const second = await store.addAccount({
        providerId: "openrouter",
        label: "new label",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-pool-same-key", "test") },
      });
      expect(second.id).toBe(first.id);
      expect((await store.accountsFor("openrouter")).map((account) => account.label)).toEqual(["new label"]);
      const view = await store.list();
      assertNoSecretFields(view);
      expect(JSON.stringify(view)).not.toContain("sk-pool-same-key");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("persists strategy and records terminal revocation without exposing secrets", async () => {
    const { store, dir } = await fixture();
    try {
      const account = await store.addAccount({
        providerId: "anthropic",
        label: "subscription",
        authMethod: "oauth",
        material: {
          kind: "oauth",
          access: new RedactedSecret("access-secret", "test"),
          refresh: new RedactedSecret("refresh-secret", "test"),
        },
      });
      await store.setStrategy("anthropic", "least_used");
      await store.markRevoked(account.id, "invalid_grant");
      expect(await store.getStrategy("anthropic")).toBe("least_used");
      const record = await store.account(account.id);
      expect(record).toMatchObject({ status: "revoked", deadReason: "invalid_grant", lastErrorCode: "revoked" });
      expect(JSON.stringify(record)).not.toContain("access-secret");
      expect(JSON.stringify(record)).not.toContain("refresh-secret");
      expect(await store.availableAccountsFor("anthropic")).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });


  it("selects healthy accounts with each Hermes strategy and reports read-only status", async () => {
    const { store, dir } = await fixture();
    try {
      const make = async (label: string, requestCount: number) => {
        const account = await store.addAccount({
          providerId: "openai", label, authMethod: "api-key",
          material: { kind: "api-key", secret: new RedactedSecret(`key-${label}`, "test") },
        });
        for (let index = 0; index < requestCount; index += 1) await store.touch(account.id);
        return await store.account(account.id);
      };
      const low = await make("low", 1);
      const high = await make("high", 3);
      if (low === undefined || high === undefined) throw new Error("fixture account missing");
      expect(selectPooledAccounts([high, low], "fill_first").map((account) => account.id)).toEqual([high.id, low.id]);
      expect(selectPooledAccounts([high, low], "least_used").map((account) => account.id)).toEqual([low.id, high.id]);
      expect(selectPooledAccounts([high, low], "round_robin", Date.now(), 1).map((account) => account.id)).toEqual([low.id, high.id]);
      const statuses = await listPooledAccountStatuses(store, { providerId: "openai", now: Date.now() });
      expect(statuses).toHaveLength(2);
      expect(statuses.map((status) => status.requestCount).sort()).toEqual([1, 3]);
      expect(statuses.every((status) => status.status === "ok")).toBe(true);
      expect(JSON.stringify(statuses)).not.toContain("key-low");
      expect(JSON.stringify(statuses)).not.toContain("key-high");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails over on an account-level 429 quota signal and leaves OAuth/API pools independent", async () => {
    const first = {
      id: "oauth-1",
      providerId: "openai",
      label: "oauth",
      authMethod: "oauth",
      scope: "local",
      createdAt: "2026-01-01T00:00:00.000Z",
      status: "active",
      provenance: "providers-v2",
    } as const;
    const second = { ...first, id: "oauth-2", label: "oauth-2" };
    const mark = vi.fn();
    const fallback = withQuotaAccountFallback({
      candidates: [
        { account: first, provider: provider("openai-model", async () => { throw Object.assign(new Error("insufficient_quota"), { status: 429, retryAfterMs: 10_000 }); }) },
        { account: second, provider: provider("openai-model", async () => ({ content: "ok" })) },
      ],
      markExhausted: mark,
    });
    await expect(fallback.generate(request)).resolves.toEqual({ content: "ok" });
    expect(mark).toHaveBeenCalledWith("oauth-1", expect.any(Number));
    expect(isCredentialQuotaExhaustion({ status: 429, message: "insufficient_quota" })).toBe(true);
    expect(isCredentialRateLimit({ status: 429, message: "too many requests" })).toBe(true);
    expect(availableQuotaAccounts([{ ...first, quotaExhaustedUntil: Date.now() + 60_000 }, second])).toEqual([second]);
  });
});
