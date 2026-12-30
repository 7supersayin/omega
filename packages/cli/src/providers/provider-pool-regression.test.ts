import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { assertNoSecretFields } from "./account.js";
import { OmegaProviderStore } from "./provider-store.js";
import { listPooledAccountStatuses, selectPooledAccounts } from "./account-pool.js";
import {
  availableQuotaAccounts,
  isCredentialQuotaExhaustion,
  isCredentialRateLimit,
  withQuotaAccountFallback,
} from "./quota-failover.js";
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
      expect(
        (await store.list()).accounts.filter((account) => account.providerId === "openai"),
      ).toHaveLength(1);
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
      expect((await store.accountsFor("openrouter")).map((account) => account.label)).toEqual([
        "new label",
      ]);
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
      expect(record).toMatchObject({
        status: "revoked",
        deadReason: "invalid_grant",
        lastErrorCode: "revoked",
      });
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
          providerId: "openai",
          label,
          authMethod: "api-key",
          material: { kind: "api-key", secret: new RedactedSecret(`key-${label}`, "test") },
        });
        for (let index = 0; index < requestCount; index += 1) await store.touch(account.id);
        return await store.account(account.id);
      };
      const low = await make("low", 1);
      const high = await make("high", 3);
      if (low === undefined || high === undefined) throw new Error("fixture account missing");
      expect(selectPooledAccounts([high, low], "fill_first").map((account) => account.id)).toEqual([
        high.id,
        low.id,
      ]);
      expect(selectPooledAccounts([high, low], "least_used").map((account) => account.id)).toEqual([
        low.id,
        high.id,
      ]);
      expect(
        selectPooledAccounts([high, low], "round_robin", Date.now(), 1).map(
          (account) => account.id,
        ),
      ).toEqual([low.id, high.id]);
      const statuses = await listPooledAccountStatuses(store, {
        providerId: "openai",
        now: Date.now(),
      });
      expect(statuses).toHaveLength(2);
      expect(statuses.map((status) => status.requestCount).sort()).toEqual([1, 3]);
      expect(statuses.every((status) => status.status === "ok")).toBe(true);
      expect(JSON.stringify(statuses)).not.toContain("key-low");
      expect(JSON.stringify(statuses)).not.toContain("key-high");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("exports the exact secret-free account status contract", async () => {
    const { store, dir } = await fixture();
    try {
      const now = Date.now();
      const ok = await store.addAccount({
        providerId: "contract",
        label: "ok",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-contract" },
        meta: { subscriptionType: "plus" },
        material: {
          kind: "oauth",
          access: new RedactedSecret("contract-access-secret", "test"),
          refresh: new RedactedSecret("contract-refresh-secret", "test"),
        },
      });
      const cooldown = await store.addAccount({
        providerId: "contract",
        label: "cooldown",
        authMethod: "api-key",
        material: {
          kind: "api-key",
          secret: new RedactedSecret("contract-cooldown-secret", "test"),
        },
      });
      const exhausted = await store.addAccount({
        providerId: "contract",
        label: "exhausted",
        authMethod: "api-key",
        material: {
          kind: "api-key",
          secret: new RedactedSecret("contract-exhausted-secret", "test"),
        },
      });
      const revoked = await store.addAccount({
        providerId: "contract",
        label: "revoked",
        authMethod: "api-key",
        material: {
          kind: "api-key",
          secret: new RedactedSecret("contract-revoked-secret", "test"),
        },
      });
      await store.markRateLimited(cooldown.id, now + 10_000, "rate limited");
      await store.markQuotaExhausted(exhausted.id, now + 20_000);
      await store.markRevoked(revoked.id, "invalid key");

      const statuses = await listPooledAccountStatuses(store, { providerId: "contract", now });
      expect(Object.fromEntries(statuses.map((status) => [status.label, status.status]))).toEqual({
        ok: "ok",
        cooldown: "cooldown",
        exhausted: "exhausted",
        revoked: "revoked",
      });
      const okStatus = statuses.find((status) => status.id === ok.id);
      expect(okStatus).toMatchObject({
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-contract" },
        meta: { subscriptionType: "plus" },
      });
      const cooldownStatus = statuses.find((status) => status.id === cooldown.id);
      expect(cooldownStatus).toMatchObject({ authMethod: "api-key", cooldownUntil: now + 10_000 });
      const exhaustedStatus = statuses.find((status) => status.id === exhausted.id);
      expect(exhaustedStatus).toMatchObject({
        authMethod: "api-key",
        cooldownUntil: now + 20_000,
        quotaExhaustedUntil: now + 20_000,
      });
      for (const status of statuses) {
        expect(status).not.toHaveProperty("hint");
        expect(status).not.toHaveProperty("authMode");
        expect(status).not.toHaveProperty("resetAt");
        expect(status).not.toHaveProperty("resetInMs");
      }
      expect(JSON.stringify(statuses)).not.toContain("contract-access-secret");
      expect(JSON.stringify(statuses)).not.toContain("contract-cooldown-secret");
      expect(JSON.stringify(statuses)).not.toContain("contract-exhausted-secret");
      expect(JSON.stringify(statuses)).not.toContain("contract-revoked-secret");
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
        {
          account: first,
          provider: provider("openai-model", async () => {
            throw Object.assign(new Error("insufficient_quota"), {
              status: 429,
              retryAfterMs: 10_000,
            });
          }),
        },
        { account: second, provider: provider("openai-model", async () => ({ content: "ok" })) },
      ],
      markExhausted: mark,
    });
    await expect(fallback.generate(request)).resolves.toEqual({ content: "ok" });
    expect(mark).toHaveBeenCalledWith("oauth-1", expect.any(Number));
    expect(isCredentialQuotaExhaustion({ status: 429, message: "insufficient_quota" })).toBe(true);
    expect(isCredentialRateLimit({ status: 429, message: "too many requests" })).toBe(true);
    expect(
      availableQuotaAccounts([{ ...first, quotaExhaustedUntil: Date.now() + 60_000 }, second]),
    ).toEqual([second]);
  });
  it("orders only healthy candidates for every strategy without mutating the pool", () => {
    const account = (
      id: string,
      requestCount: number,
      createdAt: string,
      patch: Record<string, unknown> = {},
    ) =>
      ({
        id,
        providerId: "openai",
        label: id,
        authMethod: "api-key",
        scope: "local",
        createdAt,
        status: "active",
        requestCount,
        provenance: "providers-v2",
        ...patch,
      }) as unknown as import("./account.js").ProviderAccount;
    const primary = account("primary", 4, "2026-01-01T00:00:00.000Z");
    const leastUsed = account("least-used", 1, "2026-01-02T00:00:00.000Z");
    const cooldown = account("cooldown", 0, "2026-01-03T00:00:00.000Z", { cooldownUntil: 2_000 });
    const revoked = account("revoked", 0, "2026-01-04T00:00:00.000Z", { status: "revoked" });
    const pool = [primary, leastUsed, cooldown, revoked];
    const now = 1_000;
    expect(selectPooledAccounts(pool, "fill_first", now).map((entry) => entry.id)).toEqual([
      "primary",
      "least-used",
    ]);
    expect(selectPooledAccounts(pool, "least_used", now).map((entry) => entry.id)).toEqual([
      "least-used",
      "primary",
    ]);
    expect(selectPooledAccounts(pool, "round_robin", now, 1).map((entry) => entry.id)).toEqual([
      "least-used",
      "primary",
    ]);
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      expect(selectPooledAccounts(pool, "random", now).map((entry) => entry.id)).toEqual([
        "least-used",
        "primary",
      ]);
    } finally {
      random.mockRestore();
    }
    expect(pool.map((entry) => entry.id)).toEqual(["primary", "least-used", "cooldown", "revoked"]);
  });

  it("persists provider-specific strategies and falls back to the default after reopening", async () => {
    const { store, dir } = await fixture();
    try {
      await store.setStrategy(undefined, "round_robin");
      await store.setStrategy("anthropic", "least_used");
      expect(await store.getStrategy("anthropic")).toBe("least_used");
      expect(await store.getStrategy("openai")).toBe("round_robin");
      const reopened = new OmegaProviderStore({ dir, env: {} });
      expect(await reopened.getStrategy("anthropic")).toBe("least_used");
      expect(await reopened.getStrategy("openai")).toBe("round_robin");
      expect((await reopened.list()).strategies).toEqual({
        default: "round_robin",
        anthropic: "least_used",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("scopes API-key deduplication by provider and allocates a new id for a different key", async () => {
    const { store, dir } = await fixture();
    try {
      const openrouter = await store.addAccount({
        providerId: "openrouter",
        label: "shared",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-cross-provider", "test") },
        idSeed: "shared",
      });
      const sameOpenrouter = await store.addAccount({
        providerId: "openrouter",
        label: "renamed",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-cross-provider", "test") },
        idSeed: "different-seed",
      });
      const openai = await store.addAccount({
        providerId: "openai",
        label: "same material",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-cross-provider", "test") },
        idSeed: "shared",
      });
      const different = await store.addAccount({
        providerId: "openrouter",
        label: "different",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-different", "test") },
        idSeed: "shared",
      });
      expect(sameOpenrouter.id).toBe(openrouter.id);
      expect(sameOpenrouter.label).toBe("renamed");
      expect(openai.id).not.toBe(openrouter.id);
      expect(different.id).not.toBe(openrouter.id);
      expect((await store.accountsFor("openrouter")).map((entry) => entry.id)).toHaveLength(2);
      expect((await store.accountsFor("openai")).map((entry) => entry.id)).toEqual([openai.id]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refreshes an OAuth principal in place and clears terminal health state", async () => {
    const { store, dir } = await fixture();
    try {
      const first = await store.addAccount({
        providerId: "anthropic",
        label: "old",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-refresh" },
        material: {
          kind: "oauth",
          access: new RedactedSecret("access-old", "test"),
          refresh: new RedactedSecret("refresh-old", "test"),
        },
      });
      await store.markRateLimited(first.id, Date.now() + 60_000, "temporary");
      await store.markRevoked(first.id, "invalid_grant");
      const refreshed = await store.addAccount({
        providerId: "anthropic",
        label: "new",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-refresh" },
        material: {
          kind: "oauth",
          access: new RedactedSecret("access-new", "test"),
          refresh: new RedactedSecret("refresh-new", "test"),
        },
      });
      expect(refreshed.id).toBe(first.id);
      expect(refreshed).toMatchObject({ label: "new", status: "active" });
      expect(refreshed).not.toHaveProperty("cooldownUntil");
      expect(refreshed).not.toHaveProperty("deadReason");
      expect(refreshed).not.toHaveProperty("lastErrorCode");
      expect(await store.accountsFor("anthropic")).toHaveLength(1);
      expect(
        (
          (await store.resolveSecret(first.id)) as { kind: "oauth"; access: RedactedSecret }
        ).access.reveal(),
      ).toBe("access-new");
      const otherProvider = await store.addAccount({
        providerId: "openai",
        label: "same principal",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-refresh" },
        material: {
          kind: "oauth",
          access: new RedactedSecret("openai-access", "test"),
          refresh: new RedactedSecret("openai-refresh", "test"),
        },
      });
      expect(otherProvider.id).not.toBe(first.id);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
