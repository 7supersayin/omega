// @vitest-environment jsdom
// The model, the preset and its version that a person chose for an agent are theirs: the next person who signs in on the same browser starts
// without them, because they can cost money. Where the server names nobody (omega dev) they stand under the names they always had. Each
// "page" is these modules read anew, over what the browser keeps.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioInfo, StudioPresetCatalog } from "@omega/studio-protocol/client";

const OWN = "openai:gpt-6",
  MODEL = "openai:gpt-6-luna",
  AGENT = "agent",
  LOCATION = "/data/studio.sqlite";
const SCOPE = encodeURIComponent(JSON.stringify(["shop", LOCATION]));
const info = (caller: object | null): StudioInfo =>
  ({
    project: { name: "shop" },
    store: { kind: "sqlite", location: LOCATION },
    caller,
  }) as unknown as StudioInfo;
const ADA = info({ name: "Ada", kind: "user", id: "ada" }),
  BEN = info({ name: "Ben", kind: "user", id: "ben" }),
  NOBODY = info(null);
const preset = (id: string, versions = [1], config = {}) => ({
  id,
  entryId: AGENT,
  name: id,
  activeVersion: versions.at(-1),
  latestVersion: versions.at(-1),
  default: false,
  versions: versions.map((version) => ({ version, config, name: id, entryId: AGENT })),
});
const catalog = {
  entryId: AGENT,
  defaultPresetId: "day",
  presets: [preset("day", [1, 2]), preset("night", [1, 2]), preset("luna", [1], { model: MODEL })],
  options: {
    agents: [{ agentId: AGENT, nodeId: AGENT, inline: false, model: OWN }],
    contextSchema: null,
    bridgeConfigurable: false,
    nodes: [],
    problems: [],
  },
} as unknown as StudioPresetCatalog;
let away = true;
const api = {
  presets: async () => catalog,
  send: async (_method: string, path: string): Promise<unknown> =>
    path.startsWith("/studio/v1/models")
      ? {
          models: ["echo", OWN, MODEL, ...(away ? [] : ["openai:away"])].map((id) => ({
            id,
            provider: "openai",
            displayName: id,
            available: true,
          })),
        }
      : { providers: [] },
};
const connection = { call: async <T>(ask: (client: typeof api) => Promise<T>) => ask(api) };
vi.mock("../connection/ConnectionProvider.js", () => ({
  useConnection: () => ({ connection, epoch: 1, gate: { kind: "ready" } }),
}));

/** The page opened, or read again, by the person `answer` names. */
async function page(answer: StudioInfo) {
  vi.resetModules();
  const account = await import("../connection/account.js"),
    scope = await import("../connection/project-scope.js");
  const models = await import("./useModelChoice.js"),
    presets = await import("./usePresets.js"),
    again = await import("./choose-again.js");
  const { act, createElement } = await import("react"),
    { createRoot } = await import("react-dom/client");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const signIn = (next: StudioInfo) => {
    const person = account.accountOf("https://studio.example", next);
    account.setPerson(person);
    scope.setActiveProject(next, true);
    account.setActiveAccount(person);
  };
  signIn(answer);
  let model!: ReturnType<typeof models.useModelChoice>,
    preset_!: ReturnType<typeof presets.usePresets>;
  const Probe = () => {
    model = models.useModelChoice(AGENT);
    preset_ = presets.usePresets(AGENT);
    return null;
  };
  const root = createRoot(document.createElement("div"));
  const settle = () =>
    act(async () => {
      await models.readModels(connection as never, AGENT);
      await preset_.write(async () => undefined);
    });
  await act(async () => root.render(createElement(Probe)));
  await settle();
  return {
    signIn: async (next: StudioInfo) => {
      await act(async () => signIn(next));
      await settle();
    },
    choose: async (id: string | undefined, chosenPreset?: string | null, version?: number) => {
      await act(async () => model.choose(id));
      if (chosenPreset !== undefined) await act(async () => preset_.choose(chosenPreset));
      if (version !== undefined) await act(async () => preset_.chooseVersion(version));
    },
    /** What the next message goes out with. */
    sends: () => ({ model: model.chosen, preset: preset_.ref }),
    preset: (id: string) => act(async () => preset_.choose(id)),
    asks: () => again.hasToChoose(AGENT, "Support"),
    keep: () => act(async () => again.keepShown(AGENT)),
  };
}
const kept = () =>
  Object.fromEntries(
    Object.keys(window.localStorage)
      .sort()
      .map((key) => [key, window.localStorage.getItem(key)]),
  );
const NAMELESS = {
  [`omega-studio-model:${SCOPE}:${AGENT}`]: MODEL,
  [`omega-studio-preset:${AGENT}`]: "night",
  [`omega-studio-preset-version:${AGENT}`]: "night@1",
};
const nameless = (names: Record<string, string> = NAMELESS) => {
  for (const [key, value] of Object.entries(names)) window.localStorage.setItem(key, value);
};
const NOTHING = { model: undefined, preset: { id: "day" } };
beforeEach(() => {
  window.localStorage.clear();
  away = true;
});

describe("what a person chose for an agent", () => {
  it("is not the next person's, on the same page and on one opened again, and comes back with the person", async () => {
    const open = await page(ADA);
    await open.choose(MODEL, "night", 1);
    const adas = { model: MODEL, preset: { id: "night", version: 1 } };
    expect(open.sends()).toEqual(adas);
    await open.signIn(BEN);
    expect(open.sends()).toEqual(NOTHING);
    expect(open.asks()).toBeUndefined();
    await open.choose(undefined, null);
    expect(open.sends()).toEqual({ model: undefined, preset: null });
    await open.signIn(ADA);
    expect(open.sends()).toEqual(adas);
    expect((await page(ADA)).sends()).toEqual(adas);
    expect((await page(BEN)).sends()).toEqual({ model: undefined, preset: null });
    expect((await page(info({ name: "Cy", kind: "user", id: "cy" }))).sends()).toEqual(NOTHING);
  });

  it("stands under the names it always had where the server names nobody, and is taken from there", async () => {
    const open = await page(NOBODY);
    await open.choose(MODEL, "night", 1);
    expect(kept()).toEqual({ ...NAMELESS, [`omega-studio-switched:${SCOPE}:${AGENT}`]: "" });
    window.localStorage.clear();
    nameless();
    const again = await page(NOBODY);
    expect(again.sends()).toEqual({ model: MODEL, preset: { id: "night", version: 1 } });
    expect(await again.asks()).toBeUndefined();
  });
});

describe("a choice that names nobody, where people sign in", () => {
  it("is given to nobody and stays untouched; each person is asked once", async () => {
    nameless();
    const open = await page(ADA);
    expect(open.sends()).toEqual(NOTHING);
    expect(open.asks()?.model?.id).toBe(MODEL);
    await open.keep();
    expect(open.asks()).toBeUndefined();
    expect(open.sends()).toEqual(NOTHING);
    await open.signIn(BEN);
    expect(open.asks()).toBeDefined();
    await open.choose(MODEL, "night");
    expect(open.asks()).toBeUndefined();
    expect((await page(ADA)).asks()).toBeUndefined();
    expect((await page(BEN)).asks()).toBeUndefined();
    expect(kept()).toMatchObject(NAMELESS);
  });

  it("is asked about for what is not chosen yet", async () => {
    nameless();
    const open = await page(ADA);
    await open.choose(MODEL);
    expect(open.asks()).toBeDefined();
    await open.choose(MODEL, "day");
    expect(open.asks()).toBeUndefined();
  });

  it.each([
    [
      "the offline model, which costs nothing, before the agent's own would answer",
      { [`omega-studio-model:${AGENT}`]: "echo" },
      true,
    ],
    [
      "the agent as written, before the default preset would answer",
      { [`omega-studio-preset:${AGENT}`]: "" },
      true,
    ],
    [
      "another version of the default preset",
      { [`omega-studio-preset-version:${AGENT}`]: "day@1" },
      true,
    ],
    ["the agent's own model", { [`omega-studio-model:${SCOPE}:${AGENT}`]: OWN }, false],
    [
      "a model that cannot run here any more",
      { [`omega-studio-model:${SCOPE}:${AGENT}`]: "openai:gone" },
      false,
    ],
    ["the default preset", { [`omega-studio-preset:${AGENT}`]: "day" }, false],
    ["a preset that is gone", { [`omega-studio-preset:${AGENT}`]: "gone" }, false],
    ["a version that is gone", { [`omega-studio-preset-version:${AGENT}`]: "day@7" }, false],
    ["no choice", { [`omega-studio-model:${SCOPE}:${AGENT}`]: "" }, false],
    ["another project's model", { [`omega-studio-model:other:${AGENT}`]: MODEL }, false],
  ])("asks only when it would be noticed: %s", async (_what, names, asked) => {
    nameless(names);
    expect((await page(ADA)).asks() !== undefined).toBe(asked);
  });

  it("is not asked about when the preset that the person chose names the model", async () => {
    nameless({ [`omega-studio-model:${SCOPE}:${AGENT}`]: MODEL });
    const open = await page(ADA);
    await open.preset("luna");
    expect(open.asks()).toBeUndefined();
    await open.preset("night");
    expect(open.asks()?.model?.id).toBe(MODEL);
  });

  it("is asked about when a model that could not run can run again", async () => {
    nameless({ [`omega-studio-model:${SCOPE}:${AGENT}`]: "openai:away" });
    const open = await page(ADA);
    expect(open.asks()).toBeUndefined();
    away = false;
    await open.signIn(BEN);
    expect(open.asks()).toMatchObject({ used: "openai:away", model: { id: "openai:away" } });
  });

  it.each([
    ["a model", { [`omega-studio-model:${SCOPE}:${AGENT}`]: MODEL }, MODEL],
    [
      "a version of a preset",
      {
        [`omega-studio-preset:${AGENT}`]: "night",
        [`omega-studio-preset-version:${AGENT}`]: "night@1",
      },
      "night v1",
    ],
    [
      "a preset and a model",
      {
        [`omega-studio-preset:${AGENT}`]: "night",
        [`omega-studio-model:${SCOPE}:${AGENT}`]: MODEL,
      },
      `night, on ${MODEL}`,
    ],
    [
      "a preset with a model of its own",
      { [`omega-studio-preset:${AGENT}`]: "luna" },
      `luna, on ${MODEL}`,
    ],
    ["the agent as written", { [`omega-studio-preset:${AGENT}`]: "" }, "Support's own agent"],
  ])("says what messages went out with until now: %s", async (_what, names, used) => {
    nameless(names);
    expect((await page(ADA)).asks()?.used).toBe(used);
  });

  it("goes on with the default preset after the answer, also when that becomes another one", async () => {
    nameless({ [`omega-studio-preset:${AGENT}`]: "" });
    await (await page(ADA)).keep();
    const before = catalog.defaultPresetId;
    try {
      (catalog as { defaultPresetId: string | null }).defaultPresetId = "night";
      const open = await page(ADA);
      expect(open.sends()).toEqual({ model: undefined, preset: { id: "night" } });
      expect(open.asks()).toBeUndefined();
    } finally {
      (catalog as { defaultPresetId: string | null }).defaultPresetId = before;
    }
  });
});
