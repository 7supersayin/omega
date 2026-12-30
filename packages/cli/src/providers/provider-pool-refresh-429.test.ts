import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { assertNoSecretFields } from "./account.js";
import { listPooledAccountStatuses } from "./account-pool.js";
import { OmegaProviderStore } from "./provider-store.js";

async function fixture(): Promise<{ dir: string; store: OmegaProviderStore }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "omega-pool-refresh-429-"));
  return { dir, store: new OmegaProviderStore({ dir, env: {} }) };
}

function oauth(access: string, refresh: string) {
  return {
    kind: "oauth" as const,
    access: new RedactedSecret(access, "test-access"),
    refresh: new RedactedSecret(refresh, "test-refresh"),
  };
}

describe("account pool refresh isolation and persisted 429 state", () => {
  it("refreshes only the matching OAuth principal and leaves another account's health and secret untouched", async () => {
    const { dir, store } = await fixture();
    try {
      const first = await store.addAccount({
        providerId: "openai",
        label: "work ChatGPT",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-work" },
        material: oauth("work-access-before", "work-refresh-before"),
      });
      const second = await store.addAccount({
        providerId: "openai",
        label: "personal ChatGPT",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-personal" },
        material: oauth("personal-access-before", "personal-refresh-before"),
      });
      const otherProvider = await store.addAccount({
        providerId: "anthropic",
        label: "same principal, different provider",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-work" },
        material: oauth("anthropic-access-before", "anthropic-refresh-before"),
      });
      const personalCooldown = Date.now() + 120_000;
      await store.markRateLimited(second.id, personalCooldown, "HTTP 429 rate limit");

      const refreshed = await store.addAccount({
        providerId: "openai",
        label: "work ChatGPT refreshed",
        authMethod: "oauth",
        binding: { kind: "chatgpt-account", id: "principal-work" },
        material: oauth("work-access-after", "work-refresh-after"),
      });

      expect(refreshed.id).toBe(first.id);
      expect(refreshed.label).toBe("work ChatGPT refreshed");
      expect(refreshed.status).toBe("active");
      expect(refreshed).not.toHaveProperty("cooldownUntil");
      expect(refreshed).not.toHaveProperty("quotaExhaustedUntil");
      expect((await store.accountsFor("openai")).map((account) => account.id)).toEqual([
        first.id,
        second.id,
      ]);

      const personal = await store.account(second.id);
      expect(personal).toMatchObject({
        label: "personal ChatGPT",
        cooldownUntil: personalCooldown,
        lastErrorCode: "rate_limit",
        lastErrorReason: "HTTP 429 rate limit",
      });
      const other = await store.account(otherProvider.id);
      expect(other).toMatchObject({
        providerId: "anthropic",
        binding: { kind: "chatgpt-account", id: "principal-work" },
      });

      const refreshedSecret = await store.resolveSecret(first.id);
      const personalSecret = await store.resolveSecret(second.id);
      const otherSecret = await store.resolveSecret(otherProvider.id);
      expect(refreshedSecret?.kind === "oauth" && refreshedSecret.access.reveal()).toBe(
        "work-access-after",
      );
      expect(refreshedSecret?.kind === "oauth" && refreshedSecret.refresh?.reveal()).toBe(
        "work-refresh-after",
      );
      expect(personalSecret?.kind === "oauth" && personalSecret.access.reveal()).toBe(
        "personal-access-before",
      );
      expect(personalSecret?.kind === "oauth" && personalSecret.refresh?.reveal()).toBe(
        "personal-refresh-before",
      );
      expect(otherSecret?.kind === "oauth" && otherSecret.access.reveal()).toBe(
        "anthropic-access-before",
      );
      expect(otherSecret?.kind === "oauth" && otherSecret.refresh?.reveal()).toBe(
        "anthropic-refresh-before",
      );

      const view = await store.list();
      assertNoSecretFields(view);
      expect(JSON.stringify(view)).not.toContain("work-access-after");
      expect(JSON.stringify(view)).not.toContain("personal-access-before");
      expect(JSON.stringify(view)).not.toContain("anthropic-access-before");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("persists per-account 429 cooldowns across a fresh store and excludes only cooled accounts", async () => {
    const { dir, store } = await fixture();
    try {
      const primary = await store.addAccount({
        providerId: "openrouter",
        label: "primary key",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-primary-429-persist", "test") },
      });
      const spare = await store.addAccount({
        providerId: "openrouter",
        label: "spare key",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret("sk-spare-429-persist", "test") },
      });
      const now = Date.now();
      const retryAt = now + 90_000;
      const quotaAt = now + 300_000;
      expect(
        await store.markRateLimited(primary.id, retryAt, "429 too many requests"),
      ).toMatchObject({
        cooldownUntil: retryAt,
        lastErrorCode: "rate_limit",
      });
      expect(await store.markQuotaExhausted(primary.id, quotaAt)).toBe(true);
      // A later read must observe the longest persisted 429/quota boundary.
      expect(await store.markQuotaExhausted(primary.id, quotaAt - 1)).toBe(true);

      const reloaded = new OmegaProviderStore({ dir, env: {} });
      const persisted = await reloaded.account(primary.id);
      expect(persisted).toMatchObject({
        id: primary.id,
        quotaExhaustedUntil: quotaAt,
        cooldownUntil: quotaAt,
        lastErrorCode: "rate_limit",
        lastErrorReason: "429 too many requests",
      });
      expect(
        (await reloaded.availableAccountsFor("openrouter", now)).map((account) => account.id),
      ).toEqual([spare.id]);
      const statuses = await listPooledAccountStatuses(reloaded, { providerId: "openrouter", now });
      expect(statuses.find((status) => status.id === primary.id)).toMatchObject({
        status: "exhausted",
        cooldownUntil: quotaAt,
        quotaExhaustedUntil: quotaAt,
      });
      expect(statuses.find((status) => status.id === spare.id)?.status).toBe("ok");

      // Reset is persisted too: a subsequent process sees the account available again.
      expect(await reloaded.resetCooldown(primary.id)).toBe(1);
      const afterReset = new OmegaProviderStore({ dir, env: {} });
      expect(
        (await afterReset.availableAccountsFor("openrouter", now)).map((account) => account.id),
      ).toEqual([primary.id, spare.id]);
      expect(await afterReset.account(primary.id)).not.toHaveProperty("quotaExhaustedUntil");
      expect(await afterReset.account(primary.id)).not.toHaveProperty("cooldownUntil");

      const publicView = await afterReset.list();
      assertNoSecretFields(publicView);
      expect(JSON.stringify(publicView)).not.toContain("sk-primary-429-persist");
      expect(JSON.stringify(publicView)).not.toContain("sk-spare-429-persist");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
