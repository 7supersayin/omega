import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { detectAllProviderOptions } from "../chat/custom-providers/options.js";
import { argsWithNamedProvider, lineModelTarget } from "../chat/line-model-target.js";
import { createModelSlashCommands } from "../chat/model-surface.js";
import { resolveTypedModelTarget } from "../chat/tui/model-query.js";
import type { TuiModelOption } from "../chat/tui/types.js";
import { CONNECT_VENDORS } from "../connect/backend.js";
import type { ConnectVendor } from "../connect/store.js";
import { VENDOR_PROFILES } from "../connect/vendor-metadata.js";
import { modelIdAfterProvider } from "./typed-model-id.js";

const HOME = mkdtempSync(path.join(tmpdir(), "omega-model-after-provider-"));
beforeAll(() => {
  vi.stubEnv("OMEGA_HOME", HOME);
  for (const name of ["OPENAI_BASE_URL", "ANTHROPIC_BASE_URL"]) vi.stubEnv(name, "");
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(HOME, { recursive: true, force: true });
});

const row = (vendor: string, defaultModel: string): TuiModelOption => ({
  vendor,
  label: vendor,
  defaultModel,
  configured: true,
  via: "env",
});
const PROVIDERS = CONNECT_VENDORS.map((vendor) =>
  row(vendor, VENDOR_PROFILES[vendor].defaultModel),
);
const OWN = [row("mine", "small"), row("theirs", "theirs/small")];
const options = [...PROVIDERS, ...OWN];
const listed = (option: TuiModelOption): readonly string[] => [option.defaultModel];

/** The provider and model of the next question after `/model <typed>` in a line chat on `active`. */
async function inLineChat(typed: string, active: string, env: NodeJS.ProcessEnv = {}) {
  const otherRoute = (name: string) =>
    lineModelTarget(name, active, { env, options, vendorModels: listed });
  let asked = "nobody";
  const command = createModelSlashCommands({
    io: { stdout: { write: () => true }, env: { OMEGA_HOME: HOME, ...env } },
    json: false,
    getModel: () => "m",
    getProviderId: () => active,
    getBackend: () => active,
    isSwitchable: () => true,
    otherRoute,
    switchModel: async (target) => {
      const other = otherRoute(target);
      asked = `${other?.vendor ?? active} ${other?.model ?? target}`;
      return { ok: true, model: target, providerId: active };
    },
  }).model;
  await command.run(`/model ${typed}`, {} as never);
  return asked;
}
/** The same in the full-screen chat. */
function inFullScreen(typed: string, active: string): string {
  const target = resolveTypedModelTarget(typed, options, listed, active);
  return target.kind === "switch" ? `${target.vendor} ${target.modelId}` : target.kind;
}

describe("/model <provider>/<model> asks the provider for its own id of the model", () => {
  it.each(CONNECT_VENDORS.map((vendor) => [vendor, VENDOR_PROFILES[vendor].defaultModel]))(
    "%s: %s, in both chats, from the same provider and from another one",
    async (vendor, model) => {
      const elsewhere = vendor === "groq" ? "xai" : "groq";
      for (const typed of [`${vendor}/${model}`, `${vendor}:${model}`])
        for (const active of [vendor, elsewhere]) {
          expect(await inLineChat(typed, active), `${typed} on ${active}`).toBe(
            `${vendor} ${model}`,
          );
          expect(inFullScreen(typed, active), `${typed} on ${active}`).toBe(`${vendor} ${model}`);
        }
    },
  );

  it.each([
    ["openrouter", "openrouter/free", "openrouter/free"],
    ["openrouter", "openrouter/openai/gpt-6-luna", "openai/gpt-6-luna"],
    ["groq", "groq/openai/gpt-oss-120b", "openai/gpt-oss-120b"],
    ["huggingface", "huggingface/some-org/a-new-model", "some-org/a-new-model"],
    ["together", "together/openai/gpt-oss-20b", "openai/gpt-oss-20b"],
    ["nvidia", "nvidia/nemotron-3-ultra-550b-a55b", "nvidia/nemotron-3-ultra-550b-a55b"],
    ["nvidia", "nvidia/nvidia/nemotron-3-ultra-550b-a55b", "nvidia/nemotron-3-ultra-550b-a55b"],
    ["nvidia", "nvidia/meta/a-new-model", "meta/a-new-model"],
    ["nvidia", "nvidia/a-new-model", "nvidia/a-new-model"],
    ["poe", "poe/a-new-model", "a-new-model"],
    ["qwen", "qwen/a-new-model", "a-new-model"],
    // Two that the person added: one with plain ids, one whose ids begin with its own name.
    ["mine", "mine/small", "small"],
    ["mine", "mine/a-new-model", "a-new-model"],
    ["theirs", "theirs/small", "theirs/small"],
    ["theirs", "theirs/a-new-model", "theirs/a-new-model"],
  ])("%s: %s is %s", async (vendor, typed, id) => {
    for (const active of [vendor, "anthropic"]) {
      expect(await inLineChat(typed, active), active).toBe(`${vendor} ${id}`);
      expect(inFullScreen(typed, active), active).toBe(`${vendor} ${id}`);
    }
  });

  it("the name of the provider in use, alone, is its default model", async () => {
    for (const vendor of ["anthropic", "openai", "groq", "openrouter", "poe", "nvidia"] as const)
      expect(await inLineChat(vendor, vendor)).toBe(
        `${vendor} ${VENDOR_PROFILES[vendor].defaultModel}`,
      );
    expect(await inLineChat("claude", "anthropic")).toBe(
      `anthropic ${VENDOR_PROFILES.anthropic.defaultModel}`,
    );
    // Short for a model, a deployment and a local model that may be called that, and a server that a variable names.
    expect(await inLineChat("gemini", "google")).toBe("google gemini");
    expect(await inLineChat("azure", "azure")).toBe("azure azure");
    expect(await inLineChat("ollama", "ollama")).toBe("ollama ollama");
    const env = { OPENAI_API_KEY: "fixture", OPENAI_BASE_URL: "http://127.0.0.1:9/v1" };
    expect(await inLineChat("openai", "openai", env)).toBe("openai openai");
  });

  it("a server that a variable names gets the name as typed", async () => {
    const env = { OPENAI_API_KEY: "fixture", OPENAI_BASE_URL: "http://127.0.0.1:9/v1" };
    expect(await inLineChat("openai/gpt-4o", "openai", env)).toBe("openai openai/gpt-4o");
    expect(await inLineChat("openai/gpt-4o", "openai")).toBe("openai gpt-4o");
  });

  it("a name on a provider that takes every maker's ids stays there", async () => {
    for (const active of ["openrouter", "huggingface", "poe"] satisfies ConnectVendor[])
      expect(await inLineChat("openai/gpt-4o", active)).toBe(`${active} openai/gpt-4o`);
  });

  it("the ids in a person's own providers.json count, not its default model alone", () => {
    const provider = { id: "router", label: "Router", kind: "openai-compatible" };
    const lists = { defaultModel: "big", models: ["big", "router/small", "fast", "router/fast"] };
    const place = { baseUrl: "http://127.0.0.1:9/v1", apiKeyEnv: "ROUTER_TEST_KEY" };
    const file = path.join(HOME, "providers.json");
    writeFileSync(file, JSON.stringify({ providers: [{ ...provider, ...place, ...lists }] }));
    vi.stubEnv("ROUTER_TEST_KEY", "fixture");
    try {
      const env = { OMEGA_HOME: HOME, ROUTER_TEST_KEY: "fixture" };
      const rows = detectAllProviderOptions(env);
      for (const [typed, id] of [
        ["router/small", "router/small"],
        ["router:router/small", "router/small"],
        ["router/fast", "router/fast"],
        ["router/big", "big"],
        ["router/new", "router/new"],
      ] as const) {
        const there = { vendor: "router", model: id };
        expect(lineModelTarget(typed, "groq", { env }), typed).toEqual(there);
        expect(
          lineModelTarget(typed, "router", { env }) ?? { vendor: "router", model: typed },
        ).toEqual(there);
        for (const active of ["groq", "router"])
          expect(resolveTypedModelTarget(typed, rows, undefined, active), typed).toEqual({
            kind: "switch",
            vendor: "router",
            modelId: id,
          });
        expect(argsWithNamedProvider(["--model", typed], undefined, { env }), typed).toEqual([
          "--model",
          id,
          "--backend",
          "router",
        ]);
      }
    } finally {
      rmSync(file);
      vi.stubEnv("ROUTER_TEST_KEY", undefined);
    }
  });

  it("the name stays where the provider has other ids that begin with it", () => {
    const list = (...ids: string[]) => ({ listModelIds: () => ids });
    expect(modelIdAfterProvider("acme", "new", list("acme/fast"))).toBe("acme/new");
    expect(modelIdAfterProvider("acme", "org/new", list("acme/fast"))).toBe("org/new");
    expect(modelIdAfterProvider("acme", "slow", list("acme/fast", "slow"))).toBe("slow");
    expect(modelIdAfterProvider("acme", "new", list("fast"))).toBe("new");
    expect(modelIdAfterProvider("acme", "acme/fast", list("fast"))).toBe("acme/fast");
  });
});
