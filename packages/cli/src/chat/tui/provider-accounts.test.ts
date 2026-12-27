import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { RedactedSecret } from "../../connect/redacted-secret.js";
import { OmegaProviderStore } from "../../providers/provider-store.js";
import { providerAccounts } from "./provider-accounts.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "provider-accounts-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

it("lists each company of providers.json once, and none where there is no such file", async () => {
  expect(await providerAccounts([home], {})).toEqual([]);
  const store = new OmegaProviderStore({ env: {}, dir: home });
  const add = async (providerId: string, label: string) =>
    await store.addAccount({
      providerId,
      label,
      authMethod: "api-key",
      material: { kind: "api-key", secret: new RedactedSecret("made-up") },
    });
  await add("anthropic", "work");
  await add("anthropic", "home");
  await add("groq", "groq");
  const rows = await providerAccounts([home, home], {});
  expect(rows.map(({ vendor }) => vendor)).toEqual(["anthropic", "groq"]);
  expect(rows[0]).toMatchObject({ configured: true, via: "connect", authMode: "apiKey" });
  expect(JSON.stringify(rows)).not.toContain("made-up");
});
