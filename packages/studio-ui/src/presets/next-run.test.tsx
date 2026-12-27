// @vitest-environment jsdom
// The model and the saved agent chosen on the page go along from the places that show no picker: "Run several inputs" and Home. When the model
// cannot be used just now, the page says which one runs before anything starts. Where nobody has chosen, what goes out is what always did.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioEntry, StudioInfo, StudioPresetCatalog } from "@omega/studio-protocol/client";
import type { GraphRoute } from "../router/routes.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let entry: StudioEntry;
vi.mock("../home/useHome.js", () => ({
  useHome: () => ({
    entries: { state: "ready", value: [entry] },
    lists: { agents: [entry], attention: [] },
    schemas: new Map([[entry.id, { input: { schema: { type: "string" } } }]]),
    schemaStates: new Map([[entry.id, { state: "ready" }]]),
    last: new Map(),
    titles: new Map(),
    recent: [],
    known: true,
    now: 0,
  }),
}));
vi.mock("../home/HomeHistory.js", () => ({ HomeHistory: () => null }));
vi.mock("../app/hooks.js", async (original) => ({
  ...(await original<typeof import("../app/hooks.js")>()),
  useMediaQuery: () => false,
}));
vi.mock("../threads/ThreadsRail.js", async (original) => ({
  ...(await original<typeof import("../threads/ThreadsRail.js")>()),
  ThreadsRail: () => null,
}));

const { ConnectionProvider } = await import("../connection/ConnectionProvider.js");
const { StudioConnection } = await import("../connection/connection.js");
const { HomeScreen } = await import("../home/HomeScreen.js");
const { RunManySheet } = await import("../runs/RunManySheet.js");
const { ChatView } = await import("../chat/ChatView.js");
const { NOT_SENT_YET, nextRunOf, useNextRun } = await import("./next-run.js");
const { READ_LIMIT_MS } = await import("./in-time.js");
const { useModelChoice } = await import("./useModelChoice.js");
const { usePresets } = await import("./usePresets.js");

const OWN = "house:dear",
  MODEL = "house:cheap",
  LOCATION = "/data/studio.sqlite";
const SCOPE = encodeURIComponent(JSON.stringify(["shop", LOCATION]));
const info = {
  protocol: "studio-protocol/1.0",
  supported: ["1.0"],
  server: { name: "omega dev", version: "test" },
  project: { name: "shop", source: "manifest", entries: 1, loadErrors: 0 },
  capabilities: ["presets"],
  store: { kind: "sqlite", location: LOCATION, deletesRuns: true },
  tracing: { futureAgi: "off" },
  docs: { openapi: null, html: null },
  limits: { maxBodyBytes: 1048576, outputTruncationBytes: 262144 },
} as unknown as StudioInfo;
const saved = (id: string, name: string, config: object) => ({
  id,
  entryId: entry.id,
  name,
  activeVersion: 2,
  latestVersion: 2,
  default: false,
  versions: [1, 2].map((version) => ({ version, config, name, entryId: entry.id })),
});
const catalog = () =>
  ({
    protocol: "studio-presets/1",
    entryId: entry.id,
    defaultPresetId: null,
    presets: [saved("night", "Night shift", {}), saved("own", "Fixed", { model: OWN })],
    options: {
      agents: [{ agentId: entry.id, nodeId: entry.id, inline: false, model: OWN }],
      contextSchema: null,
      bridgeConfigurable: false,
      nodes: [],
      problems: [],
    },
  }) as unknown as StudioPresetCatalog;

let root: Root | undefined;
let host: HTMLElement;
let sequence = 0;
let able: string[];
let slowPresets: Promise<void> | undefined;
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (): Promise<Response> => {
      throw new Error("Unexpected network request");
    }),
  );
  window.localStorage.clear();
  able = [OWN, MODEL];
  slowPresets = undefined;
  entry = {
    id: `helper-${++sequence}`,
    label: "Helper",
    kind: "workflow",
    runnable: true,
    loadError: null,
  } as unknown as StudioEntry;
});
afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  host.remove();
  root = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const choose = (model?: string, preset?: string, version?: number) => {
  if (model !== undefined)
    window.localStorage.setItem(`omega-studio-model:${SCOPE}:${entry.id}`, model);
  if (preset !== undefined) window.localStorage.setItem(`omega-studio-preset:${entry.id}`, preset);
  if (version !== undefined)
    window.localStorage.setItem(
      `omega-studio-preset-version:${entry.id}`,
      `${preset!}@${String(version)}`,
    );
};
const settle = async () => {
  for (let turn = 0; turn < 8; turn++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};
async function mount(shown: ReactElement, hold?: Promise<void>, fails = false) {
  const connection = new StudioConnection("http://127.0.0.1:4190", "local-test-key"),
    { api } = connection;
  vi.spyOn(api, "info").mockResolvedValue(info);
  vi.spyOn(api, "listThreads").mockResolvedValue({ threads: [], total: 0 } as never);
  const calls = {
    presets: vi.spyOn(api, "presets").mockImplementation(async () => {
      await slowPresets;
      return catalog();
    }),
    models: vi.spyOn(api, "send").mockImplementation((async (_method: string, path: string) => {
      await hold;
      if (fails) throw new Error("Unreachable");
      return path.startsWith("/studio/v1/models")
        ? {
            models: able.map((id) => ({ id, provider: "house", displayName: id, available: true })),
          }
        : { providers: [] };
    }) as never),
    batch: vi.spyOn(api, "runBatch").mockResolvedValue({ runs: [] } as never),
    thread: vi.spyOn(api, "createThread").mockResolvedValue({ id: "thread_1" } as never),
    run: vi.spyOn(api, "runOnThread").mockResolvedValue({ id: "run_1" } as never),
    chat: vi.spyOn(api, "sendChatMessage").mockResolvedValue({ id: "run_1" } as never),
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<ConnectionProvider connection={connection}>{shown}</ConnectionProvider>);
  });
  await settle();
  return calls;
}
const find = <T extends HTMLElement = HTMLElement>(id: string) =>
  host.querySelector<T>(`[data-testid="${id}"]`);
const words = (id: string) => find(id)?.textContent?.replace(/\s+/g, " ").trim();
const click = async (id: string) => {
  await act(async () => {
    find(id)!.click();
  });
  await settle();
};
const type = async (id: string, value: string) => {
  const field = find<HTMLInputElement>(id)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

describe("Run several inputs", () => {
  const Batch = () => {
    const presets = usePresets(entry.id);
    const next = useNextRun(entry.id, presets, useModelChoice(entry.id));
    return (
      <RunManySheet
        entryId={entry.id}
        agent="Helper"
        schema={null}
        policy={{}}
        preset={presets.ref}
        nextRun={next}
        close={() => undefined}
      />
    );
  };
  const lines = () => type("run-many-inputs", '"one"\n"two"');

  it("sends each line with the model and the version of the saved agent chosen on the page, and says both beside the button", async () => {
    choose(MODEL, "night", 1);
    const calls = await mount(<Batch />);
    await lines();
    expect(words("run-many-with")).toBe(`2 inputs with Night shift (v1), on ${MODEL}.`);
    await click("run-many-start");
    const line = { entry: entry.id, preset: { id: "night", version: 1 }, model: MODEL };
    expect(calls.batch.mock.calls[0]![0]).toEqual([
      { ...line, input: "one" },
      { ...line, input: "two" },
    ]);
  });

  it("says before the start that the chosen model cannot be used just now, and which one runs", async () => {
    able = [OWN];
    choose(MODEL);
    const calls = await mount(<Batch />);
    await lines();
    expect(words("run-many-with")).toBe(
      `2 inputs with ${OWN}. ${MODEL} was chosen here but cannot be used just now, so ${OWN} runs.`,
    );
    await click("run-many-start");
    expect(calls.batch.mock.calls[0]![0]).toEqual([
      { entry: entry.id, input: "one", preset: null },
      { entry: entry.id, input: "two", preset: null },
    ]);
  });

  it("starts nothing before it knows which model runs", async () => {
    choose(MODEL);
    let answer!: () => void;
    const calls = await mount(<Batch />, new Promise<void>((resolve) => (answer = resolve)));
    await lines();
    expect(words("run-many-with")).toBe("Checking which model runs…");
    expect(find<HTMLButtonElement>("run-many-start")!.disabled).toBe(true);
    await click("run-many-start");
    expect(calls.batch).not.toHaveBeenCalled();
    answer();
    await settle();
    expect(words("run-many-with")).toBe(`2 inputs with ${MODEL}.`);
    await click("run-many-start");
    expect(calls.batch.mock.calls[0]![0]).toMatchObject([{ model: MODEL }, { model: MODEL }]);
  });

  it("goes out as it always did where nobody has chosen, and asks for no list of models", async () => {
    const calls = await mount(<Batch />);
    await lines();
    expect(words("run-many-with")).toBe(`2 inputs with ${OWN}.`);
    await click("run-many-start");
    expect(calls.batch.mock.calls[0]![0]).toEqual([
      { entry: entry.id, input: "one", preset: null },
      { entry: entry.id, input: "two", preset: null },
    ]);
    expect(calls.models).not.toHaveBeenCalled();
  });
});

describe("a message from Home", () => {
  const home = (hold?: Promise<void>) => mount(<HomeScreen navigate={() => undefined} />, hold);
  const ask = async (text: string) => {
    await type("ask-box", text);
    await click("ask-send");
  };

  it("goes out with the model and the saved agent chosen on the page, which its card says", async () => {
    choose(MODEL, "night", 1);
    const calls = await home();
    expect(words("next-run")).toBe(`Goes out with Night shift (v1), on ${MODEL}.`);
    await ask("hello");
    expect(calls.run.mock.calls[0]![1]).toEqual({
      input: "hello",
      preset: { id: "night", version: 1 },
      model: MODEL,
    });
  });

  it("goes out as the agent is written when that was chosen", async () => {
    choose(undefined, "");
    const calls = await home();
    expect(words("next-run")).toBe(`Goes out with ${OWN}.`);
    await ask("hello");
    expect(calls.run.mock.calls[0]![1]).toEqual({ input: "hello", preset: null });
  });

  it("does not go out quicker than the page can say that another model runs; the text stays", async () => {
    able = [OWN];
    choose(MODEL);
    let answer!: () => void;
    const calls = await home(new Promise<void>((resolve) => (answer = resolve)));
    expect(find("next-run")).toBeNull();
    await ask("hello");
    answer();
    await settle();
    const why = `${MODEL} was chosen here but cannot be used just now, so ${OWN} runs.`;
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(NOT_SENT_YET);
    expect(words("next-run")).toBe(`${why} Check again Forget ${MODEL}`);
    expect(calls.thread).not.toHaveBeenCalled();
    expect(find<HTMLInputElement>("ask-box")!.value).toBe("hello");
    await click("ask-send");
    expect(calls.run.mock.calls[0]![1]).toEqual({ input: "hello" });
  });

  it("goes out with the chosen model also when it is quicker than the list", async () => {
    choose(MODEL);
    let answer!: () => void;
    const calls = await home(new Promise<void>((resolve) => (answer = resolve)));
    await ask("hello");
    expect(calls.run).not.toHaveBeenCalled();
    answer();
    await settle();
    expect(calls.run.mock.calls[0]![1]).toEqual({ input: "hello", model: MODEL });
  });

  it("goes out as it always did where nobody has chosen: no line, no read more", async () => {
    const calls = await home();
    expect(find("next-run")).toBeNull();
    await ask("hello");
    expect(calls.run.mock.calls[0]![1]).toEqual({ input: "hello" });
    expect(calls.presets).not.toHaveBeenCalled();
    expect(calls.models).not.toHaveBeenCalled();
  });
});

describe("a message in Chat", () => {
  const chat = (hold?: Promise<void>, fails?: boolean) =>
    mount(
      <ChatView
        route={{ kind: "entry", entryId: entry.id, runId: undefined, xray: 0 } as GraphRoute}
        entryId={entry.id}
        navigate={() => undefined}
        theme="light"
        onThreadChange={() => undefined}
        title="Helper"
        runnable
        onGraph={() => undefined}
      />,
      hold,
      fails,
    );
  const write = async (text: string) => {
    await type("chat-input", text);
    await click("chat-send");
  };

  it("is not sent on another model because the list of models could not be read once", async () => {
    choose(MODEL);
    let answer!: () => void;
    const calls = await chat(new Promise<void>((resolve) => (answer = resolve)), true);
    await write("hello");
    expect(calls.chat).not.toHaveBeenCalled();
    answer();
    await settle();
    expect(calls.chat).not.toHaveBeenCalled();
    expect(words("chat-note")).toBe(NOT_SENT_YET);
    expect(words("next-run")).toContain(
      `${MODEL} was chosen here but cannot be used just now, so ${OWN} runs.`,
    );
    expect(find<HTMLTextAreaElement>("chat-input")!.value).toBe("hello");
    await click("chat-send");
    expect(calls.chat.mock.calls[0]![1]).toMatchObject({ message: "hello" });
    expect(calls.chat.mock.calls[0]![1]).not.toHaveProperty("model");
  });

  it("goes out once with the chosen model when it is quicker than the list, however often Send is pressed", async () => {
    choose(MODEL);
    let answer!: () => void;
    const calls = await chat(new Promise<void>((resolve) => (answer = resolve)));
    await write("hello");
    expect(words("next-run-checking")).toBe("Checking which model runs…");
    await click("chat-send");
    await click("chat-send");
    expect(calls.chat).not.toHaveBeenCalled();
    expect(find<HTMLTextAreaElement>("chat-input")!.value).toBe("hello");
    answer();
    await settle();
    expect(find("next-run-checking")).toBeNull();
    expect(calls.chat).toHaveBeenCalledTimes(1);
    expect(calls.chat.mock.calls[0]![1]).toMatchObject({ message: "hello", model: MODEL });
    expect(find<HTMLTextAreaElement>("chat-input")!.value).toBe("");
  });

  it.each(["models", "presets"] as const)(
    "does not wait without end for the %s; an answer that comes later still counts",
    async (what) => {
      choose(MODEL);
      const real = globalThis.setTimeout;
      vi.stubGlobal("setTimeout", (run: () => void, ms?: number) =>
        real(run, ms === READ_LIMIT_MS ? 500 : ms),
      );
      const pass = () =>
        act(async () => {
          await new Promise((resolve) => real(resolve, 600));
        });
      let answer!: () => void;
      const hold = new Promise<void>((resolve) => (answer = resolve));
      slowPresets = what === "presets" ? hold : undefined;
      const calls = await chat(what === "models" ? hold : undefined);
      await write("hello");
      expect(find("next-run-checking")).not.toBeNull();
      await pass();
      await pass();
      expect(find("next-run-checking")).toBeNull();
      expect(words("chat-note")).toBe(NOT_SENT_YET);
      expect(find<HTMLTextAreaElement>("chat-input")!.value).toBe("hello");
      expect(calls.chat).not.toHaveBeenCalled();
      answer();
      await settle();
      expect(find("next-run")).toBeNull();
      await click("chat-send");
      expect(calls.chat.mock.calls.map((call) => call[1])).toMatchObject([
        { message: "hello", model: MODEL },
      ]);
    },
  );

  it("looks again on request, and uses the model once the list names it", async () => {
    able = [OWN];
    choose(MODEL);
    const calls = await chat();
    expect(words("next-run")).toContain(`so ${OWN} runs.`);
    able = [OWN, MODEL];
    await click("next-run-again");
    expect(find("next-run")).toBeNull();
    await write("hello");
    expect(calls.chat.mock.calls[0]![1]).toMatchObject({ model: MODEL });
  });

  it("says that the model is gone until the person lets it go", async () => {
    able = [OWN];
    choose(MODEL);
    await chat();
    await click("next-run-forget");
    expect(find("next-run")).toBeNull();
    expect(window.localStorage.getItem(`omega-studio-model:${SCOPE}:${entry.id}`)).toBe("");
  });
});

describe("what runs, in words", () => {
  const models = [OWN, MODEL].map((id) => ({ id })) as never;
  const none = { catalog: undefined, chosen: null, version: null, problem: undefined };
  it("names the model of a saved agent that has its own, and why the chosen one is not used", () => {
    host = document.createElement("div");
    const all = catalog();
    const next = nextRunOf(
      { ...none, catalog: all, chosen: all.presets[1]! },
      { remembered: MODEL, models },
    );
    expect(next).toMatchObject({ body: {}, words: `Fixed (v2), on ${OWN}`, away: false });
    expect(next.instead).toBe(
      `Fixed has a model of its own, ${OWN}, so ${MODEL}, which was chosen here, is not used.`,
    );
  });
  it("names the model that a chat keeps for itself, which runs when none is sent", () => {
    host = document.createElement("div");
    const all = catalog(),
      kept = "house:kept";
    const own = { ...none, catalog: all };
    expect(nextRunOf(own, { remembered: MODEL, models }, kept)).toMatchObject({
      body: { model: MODEL },
      words: MODEL,
      instead: undefined,
    });
    expect(nextRunOf(own, { remembered: MODEL, models: [] }, kept)).toMatchObject({
      body: {},
      words: kept,
      away: true,
      instead: `${MODEL} was chosen here but cannot be used just now, so ${kept} runs.`,
    });
    expect(
      nextRunOf({ ...own, chosen: all.presets[1]! }, { remembered: MODEL, models }, kept).instead,
    ).toBe(`This chat keeps ${kept}, so ${MODEL}, which was chosen here, is not used.`);
    expect(nextRunOf(own, { models: undefined }, kept)).toMatchObject({
      body: {},
      words: kept,
      instead: undefined,
    });
  });
  it("says that a choice could not be read, and waits while it is being read", () => {
    host = document.createElement("div");
    const choice = { remembered: MODEL, models: undefined };
    expect(nextRunOf(none, choice)).toMatchObject({ unread: true, away: false });
    expect(nextRunOf({ ...none, problem: "Unreachable" }, choice)).toMatchObject({
      unread: false,
      away: true,
      instead:
        "What was chosen here could not be read just now, so the agent runs with its default settings.",
    });
    expect(nextRunOf({ ...none, problem: "Unreachable" }, { models: undefined })).toMatchObject({
      unread: false,
      away: false,
      instead: undefined,
    });
  });
});
