import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { builtinModelRegistry } from "@omega/core";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { assertNoSecretFields, describeAccount } from "./account.js";
import { crossesPlanToMeteredFailover, meteredFailoverPermission } from "../chat/durable-turn.js";
import type { TuiModelOption } from "../chat/tui/types.js";
import { OmegaProviderStore } from "./provider-store.js";
import { providersCommand } from "./providers-command.js";

const API_SENTINEL = "sk-pool-export-sentinel-9f2c1a4b7e33d0";
const OAUTH_SENTINEL = "oauth-pool-export-sentinel-7c31be99f0";
const REFRESH_SENTINEL = "oauth-pool-refresh-sentinel-22ab41de08";

async function fixture(): Promise<{ store: OmegaProviderStore; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "omega-pool-billing-secret-"));
  return { store: new OmegaProviderStore({ dir, env: {} }), dir };
}

function model(overrides: Partial<TuiModelOption> = {}): TuiModelOption {
  return {
    vendor: "anthropic",
    label: "Claude subscription",
    defaultModel: "claude-opus-4-8",
    configured: true,
    via: "connect",
    authMode: "oauth",
    ...overrides,
  };
}

describe("pooled account billing boundary", () => {
  it("recognizes a plan-to-API-key or environment failover as a spend boundary", () => {
    expect(
      crossesPlanToMeteredFailover({ sourceBilling: "plan", target: model({ via: "env" }) }),
    ).toBe(true);
    expect(
      crossesPlanToMeteredFailover({
        sourceBilling: "plan",
        target: model({ via: "connect", authMode: "apiKey" }),
      }),
    ).toBe(true);
    expect(
      crossesPlanToMeteredFailover({
        sourceBilling: "plan",
        target: model({ via: "connect", authMode: "oauth" }),
      }),
    ).toBe(false);
    expect(
      crossesPlanToMeteredFailover({ sourceBilling: undefined, target: model({ via: "env" }) }),
    ).toBe(false);
  });

  it("asks before an interactive crossing, denies an unattended crossing, and allows explicit consent", () => {
    expect(
      meteredFailoverPermission({
        crossesBillingBoundary: true,
        explicitOptIn: false,
        headless: false,
        canAsk: true,
      }),
    ).toBe("ask");
    expect(
      meteredFailoverPermission({
        crossesBillingBoundary: true,
        explicitOptIn: false,
        headless: true,
        canAsk: true,
      }),
    ).toBe("deny");
    expect(
      meteredFailoverPermission({
        crossesBillingBoundary: true,
        explicitOptIn: false,
        headless: false,
        canAsk: false,
      }),
    ).toBe("deny");
    expect(
      meteredFailoverPermission({
        crossesBillingBoundary: true,
        explicitOptIn: true,
        headless: true,
        canAsk: false,
      }),
    ).toBe("allow");
    expect(
      meteredFailoverPermission({
        crossesBillingBoundary: false,
        explicitOptIn: false,
        headless: true,
        canAsk: false,
      }),
    ).toBe("allow");
  });
});

describe("pooled account secret-free exports", () => {
  it("keeps API and OAuth material behind resolveSecret while every public export remains structural", async () => {
    const { store, dir } = await fixture();
    try {
      const api = await store.addAccount({
        providerId: "openrouter",
        label: "metered API",
        authMethod: "api-key",
        material: { kind: "api-key", secret: new RedactedSecret(API_SENTINEL, "test") },
      });
      const oauth = await store.addAccount({
        providerId: "anthropic",
        label: "Claude plan",
        authMethod: "oauth",
        material: {
          kind: "oauth",
          access: new RedactedSecret(OAUTH_SENTINEL, "test"),
          refresh: new RedactedSecret(REFRESH_SENTINEL, "test"),
        },
      });

      const apiSecret = await store.resolveSecret(api.id);
      const oauthSecret = await store.resolveSecret(oauth.id);
      expect(apiSecret?.kind).toBe("api-key");
      expect(oauthSecret?.kind).toBe("oauth");
      if (apiSecret?.kind !== "api-key" || oauthSecret?.kind !== "oauth")
        throw new Error("fixture secrets missing");
      expect(apiSecret.secret.reveal()).toBe(API_SENTINEL);
      expect(oauthSecret.access.reveal()).toBe(OAUTH_SENTINEL);
      expect(oauthSecret.refresh?.reveal()).toBe(REFRESH_SENTINEL);

      const view = await store.list();
      assertNoSecretFields(view);
      const publicJson = JSON.stringify(view);
      expect(publicJson).not.toContain(API_SENTINEL);
      expect(publicJson).not.toContain(OAUTH_SENTINEL);
      expect(publicJson).not.toContain(REFRESH_SENTINEL);
      expect(publicJson).not.toContain('"secrets"');
      expect(
        describeAccount(view.accounts.find((account) => account.id === api.id)!),
      ).not.toContain(API_SENTINEL);

      let stdout = "";
      const code = await providersCommand(["list", "--json"], {
        store,
        env: {},
        registry: builtinModelRegistry(),
        stdout: {
          write: (chunk: string) => {
            stdout += chunk;
          },
        },
      });
      expect(code).toBe(0);
      const exported = JSON.parse(stdout) as Record<string, unknown>;
      assertNoSecretFields(exported);
      expect(exported).not.toHaveProperty("secrets");
      expect(stdout).not.toContain(API_SENTINEL);
      expect(stdout).not.toContain(OAUTH_SENTINEL);
      expect(stdout).not.toContain(REFRESH_SENTINEL);

      const onDisk = await readFile(path.join(dir, "providers.json"), "utf8");
      expect(onDisk).toContain(API_SENTINEL);
      expect(onDisk).toContain(OAUTH_SENTINEL);
      expect(onDisk).toContain(REFRESH_SENTINEL);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
