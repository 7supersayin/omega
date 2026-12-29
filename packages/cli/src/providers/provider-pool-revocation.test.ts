import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { assertNoSecretFields } from "./account.js";
import { listPooledAccountStatuses, selectPooledAccounts } from "./account-pool.js";
import { OmegaProviderStore } from "./provider-store.js";

async function fixture(): Promise<{ store: OmegaProviderStore; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "omega-pool-revocation-"));
  return { store: new OmegaProviderStore({ dir, env: {} }), dir };
}

describe("multi-account pool revocation", () => {
  it("persists terminal revocation across a store restart and excludes the account from selection", async () => {
    const { store, dir } = await fixture();
    const revokedSecret = "sk-revoked-account-secret";
    const readySecret = "sk-ready-account-secret";
    try {
      const revoked = await store.addAccount({
        providerId: "openai",
        label: "revoked",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret(revokedSecret, "test") },
      });
      const ready = await store.addAccount({
        providerId: "openai",
        label: "ready",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret(readySecret, "test") },
      });

      const result = await store.markRevoked(revoked.id, "invalid_api_key");
      expect(result).toMatchObject({
        id: revoked.id,
        status: "revoked",
        deadReason: "invalid_api_key",
        lastErrorCode: "revoked",
        lastErrorReason: "invalid_api_key",
      });

      const restarted = new OmegaProviderStore({ dir, env: {} });
      const persisted = await restarted.account(revoked.id);
      expect(persisted).toMatchObject({
        id: revoked.id,
        status: "revoked",
        deadReason: "invalid_api_key",
        lastErrorCode: "revoked",
      });
      expect((await restarted.availableAccountsFor("openai")).map((account) => account.id)).toEqual(
        [ready.id],
      );
      expect(
        selectPooledAccounts(await restarted.accountsFor("openai"), "fill_first").map(
          (account) => account.id,
        ),
      ).toEqual([ready.id]);

      const statuses = await listPooledAccountStatuses(restarted, { providerId: "openai" });
      expect(statuses.find((status) => status.id === revoked.id)).toMatchObject({
        status: "revoked",
      });
      expect(statuses.find((status) => status.id === ready.id)).toMatchObject({ status: "ok" });

      const view = await restarted.list();
      assertNoSecretFields(view);
      expect(JSON.stringify(view)).not.toContain(revokedSecret);
      expect(JSON.stringify(view)).not.toContain(readySecret);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("does not mutate the pool when revoking an unknown account", async () => {
    const { store, dir } = await fixture();
    try {
      const account = await store.addAccount({
        providerId: "anthropic",
        label: "subscription",
        authMethod: "oauth",
        material: {
          kind: "oauth",
          access: new RedactedSecret("access-revocation-secret", "test"),
          refresh: new RedactedSecret("refresh-revocation-secret", "test"),
        },
      });
      expect(await store.markRevoked("acct-missing", "invalid_grant")).toBeUndefined();
      expect(await store.account(account.id)).toMatchObject({ status: "active" });
      expect(await store.availableAccountsFor("anthropic")).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
