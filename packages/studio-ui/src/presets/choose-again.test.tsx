// @vitest-environment jsdom
// A model chosen in this browser before a choice named a person: under a server that people sign in to, the first message, edit or retry of
// each person asks once, and nothing goes out before the answer. Then it goes out with what the sheet shows.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  StudioChatView,
  StudioInfo,
  StudioPresetCatalog,
} from "@omega/studio-protocol/client";
import type { GraphRoute } from "../router/routes.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../changes/ProjectProvider.js", async (original) => {
  const actual = await original<typeof import("../changes/ProjectProvider.js")>();
  return { ...actual, useWaiting: () => ({ ...actual.useProject(), decisions: [], known: {} }) };
});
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
const { ModelGateContext, useModelGate } = await import("../add-model/useModelGate.js");
const { ChatView } = await import("../chat/ChatView.js");
const { RunManySheet } = await import("../runs/RunManySheet.js");
const { usePresets } = await import("./usePresets.js");

const OWN = "openai:gpt-6",
  MODEL = "openai:gpt-6-luna";
const LOCATION = "/data/studio.sqlite",
  SCOPE = encodeURIComponent(JSON.stringify(["shop", LOCATION]));
let caller: object | null;
let own: string;
let sequence = 0;
let entryId: string;
const info = (): StudioInfo =>
  ({
    protocol: "studio-protocol/1.0",
    supported: ["1.0"],
    server: { name: "omega serve", version: "test" },
    project: { name: "shop", source: "manifest", entries: 1, loadErrors: 0 },
    capabilities: ["presets", "chat"],
    caller,
    store: { kind: "sqlite", location: LOCATION, deletesRuns: true },
    tracing: { futureAgi: "off" },
    docs: { openapi: null, html: null },
    limits: { maxBodyBytes: 1048576, outputTruncationBytes: 262144 },
  }) as unknown as StudioInfo;
const night = () => ({
  id: "night",
  entryId,
  name: "Night shift",
  activeVersion: 1,
  latestVersion: 1,
  default: false,
  versions: [{ version: 1, config: {}, name: "Night shift", entryId }],
});
const catalog = (): StudioPresetCatalog =>
  ({
    protocol: "studio-presets/1",
    entryId,
    defaultPresetId: null,
    presets: [night()],
    options: {
      agents: [{ agentId: entryId, nodeId: entryId, inline: false, model: own }],
      contextSchema: null,
      bridgeConfigurable: false,
      nodes: [],
      problems: [],
    },
  }) as unknown as StudioPresetCatalog;
const view = {
  protocol: "studio-chat/1",
  threadId: "thread_1",
  leaf: "run_1",
  transcriptHash: "sha256:0",
  activeRunId: null,
  transcript: [
    { role: "user", turn: "t1", text: "Where is order 7?" },
    {
      role: "agent",
      turn: "t1",
      runId: "run_1",
      status: "succeeded",
      text: "On its way.",
      error: null,
      toolCalls: [],
    },
  ],
  navigation: [
    { choices: [], index: 0 },
    { choices: [], index: 0 },
  ],
};

let root: Root | undefined;
let host: HTMLElement;
beforeAll(async () => {
  await import("./ChooseAgainSheet.js");
});
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (): Promise<Response> => {
      throw new Error("Unexpected network request");
    }),
  );
  window.localStorage.clear();
  caller = { name: "Ada", kind: "user", id: "ada" };
  own = OWN;
  entryId = `support-${++sequence}`;
  window.localStorage.setItem(`omega-studio-model:${SCOPE}:${entryId}`, MODEL);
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
const settle = async () => {
  for (let turn = 0; turn < 6; turn++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

async function mount(shown: () => ReactElement) {
  const connection = new StudioConnection("http://127.0.0.1:4190", "local-test-key"),
    { api } = connection;
  const models = {
    models: (own === "echo" ? ["echo"] : [OWN, MODEL]).map((id) => ({
      id,
      provider: "openai",
      displayName: id,
      available: true,
    })),
  };
  const keys = {
    providers: [
      { id: "openai", name: "OpenAI", ready: true, source: "environment", variables: [] },
    ],
  };
  vi.spyOn(api, "info").mockImplementation(async () => info());
  vi.spyOn(api, "presets").mockImplementation(async () => catalog());
  vi.spyOn(api, "send").mockImplementation((async (_method: string, path: string) =>
    path.startsWith("/studio/v1/models") ? models : keys) as never);
  vi.spyOn(api, "chat").mockImplementation(
    async () => ({ ...view, entryId }) as unknown as StudioChatView,
  );
  vi.spyOn(api, "getThread").mockResolvedValue({ id: "thread_1" } as never);
  vi.spyOn(api, "getRun").mockResolvedValue({ id: "run_1", steps: [] } as never);
  vi.spyOn(api, "entries").mockResolvedValue({
    entries: [{ id: entryId, label: "Support" }],
  } as never);
  vi.spyOn(api, "streamRun").mockImplementation(
    () =>
      ({ done: new Promise<void>(() => undefined) }) as unknown as ReturnType<typeof api.streamRun>,
  );
  const calls = {
    send: vi.spyOn(api, "sendChatMessage").mockResolvedValue({ id: "run_2" } as never),
    edit: vi.spyOn(api, "editChatMessage").mockResolvedValue({ id: "run_2" } as never),
    retry: vi.spyOn(api, "retryChatReply").mockResolvedValue({ id: "run_2" } as never),
    batch: vi.spyOn(api, "runBatch").mockResolvedValue({ runs: [] } as never),
  };
  function Page(): ReactElement {
    const { gate, sheet } = useModelGate();
    return (
      <ModelGateContext.Provider value={gate}>
        {shown()}
        {sheet}
      </ModelGateContext.Provider>
    );
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <ConnectionProvider connection={connection}>
        <Page />
      </ConnectionProvider>,
    );
  });
  await settle();
  return { connection, calls };
}
const chat = () =>
  mount(() => (
    <ChatView
      route={{ kind: "thread", threadId: "thread_1", runId: "run_1", xray: 0 } as GraphRoute}
      entryId={entryId}
      navigate={() => undefined}
      theme="light"
      onThreadChange={() => undefined}
      title="Support"
      runnable
      onGraph={() => undefined}
    />
  ));

const find = <T extends HTMLElement = HTMLElement>(id: string) =>
  host.querySelector<T>(`[data-testid="${id}"]`);
const click = async (id: string) => {
  await act(async () => {
    find(id)!.click();
  });
  await settle();
};
const press = async (words: string) => {
  await act(async () => {
    [...find("choose-again")!.querySelectorAll("button")]
      .find((button) => button.textContent === words)!
      .click();
  });
  await settle();
};
async function set(id: string, value: string) {
  const field = find<HTMLTextAreaElement | HTMLSelectElement>(id)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(
      new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
  await settle();
}
const write = async (words: string) => {
  await set("chat-input", words);
  await click("chat-send");
};

describe("the first message of a person who signs in", () => {
  it("asks, sends nothing meanwhile, and keeps the message when the person cancels", async () => {
    const { calls } = await chat();
    await write("And order 8?");
    expect(find("choose-again")?.textContent).toContain("Choose once more for Support");
    expect(find("choose-again-why")?.textContent).toBe(
      "Everyone who signs in has their own choice now, so what was chosen in this browser before is no longer used.",
    );
    expect(find<HTMLSelectElement>("choose-again-model")!.selectedOptions[0]!.textContent).toBe(
      `Default (${OWN})`,
    );
    await press("Cancel");
    expect(find("choose-again")).toBeNull();
    expect(calls.send).not.toHaveBeenCalled();
    expect(find<HTMLTextAreaElement>("chat-input")!.value).toBe("And order 8?");
    await click("chat-send");
    expect(find("choose-again")).not.toBeNull();
  });

  it("speaks of the access token to somebody who works with one", async () => {
    caller = { name: "Deployment token", kind: "key" };
    await chat();
    await write("And order 8?");
    expect(find("choose-again-why")?.textContent).toBe(
      "Studio now keeps the choice for each access token, so what was chosen in this browser before is no longer used.",
    );
  });

  it("goes out with the model chosen there, and the next ones go out without a question", async () => {
    const { calls } = await chat();
    await write("And order 8?");
    await set("choose-again-model", MODEL);
    await press("Go on with these");
    expect(calls.send).toHaveBeenCalledTimes(1);
    expect(calls.send.mock.calls[0]![1]).toMatchObject({ message: "And order 8?", model: MODEL });
  });

  it("goes out with the agent's own model when the person leaves it at that", async () => {
    const { calls } = await chat();
    await write("And order 8?");
    await press("Go on with these");
    expect(calls.send.mock.calls[0]![1]).toMatchObject({ message: "And order 8?" });
    expect(calls.send.mock.calls[0]![1]).not.toHaveProperty("model");
    await click("chat-retry");
    expect(find("choose-again")).toBeNull();
    expect(calls.retry).toHaveBeenCalledTimes(1);
  });

  it("offers the real model that an agent on the offline model had been switched to", async () => {
    own = "echo";
    const { calls } = await chat();
    await write("And order 8?");
    expect(find<HTMLSelectElement>("choose-again-model")!.selectedOptions[0]!.textContent).toBe(
      "Default (echo — offline stub)",
    );
    await set("choose-again-model", MODEL);
    await press("Go on with these");
    expect(calls.send.mock.calls[0]![1]).toMatchObject({ model: MODEL });
  });

  it("does not go out, and the question goes too, when somebody else has signed in meanwhile", async () => {
    const { calls, connection } = await chat();
    await write("And order 8?");
    caller = { name: "Ben", kind: "user", id: "ben" };
    await act(async () => {
      await connection.probe();
    });
    await settle();
    expect(find("choose-again")).toBeNull();
    expect(calls.send).not.toHaveBeenCalled();
    expect(
      Object.keys(window.localStorage).filter((key) => key.startsWith("omega-studio-model@")),
    ).toEqual([]);
  });
});

it("asks before an edit and before a retry; an edit that the person stops stands in its box again", async () => {
  const { calls } = await chat();
  await click("chat-retry");
  expect(find("choose-again")).not.toBeNull();
  await press("Cancel");
  await click("chat-edit");
  await set("chat-edit-field", "Where is order 9?");
  await click("chat-edit-send");
  await press("Cancel");
  expect(calls.retry).not.toHaveBeenCalled();
  expect(calls.edit).not.toHaveBeenCalled();
  expect(find<HTMLTextAreaElement>("chat-edit-field")!.value).toBe("Where is order 9?");
  await click("chat-edit-send");
  await set("choose-again-model", MODEL);
  await press("Go on with these");
  expect(calls.edit).toHaveBeenCalledTimes(1);
  expect(calls.edit.mock.calls[0]![2]).toMatchObject({
    message: "Where is order 9?",
    model: MODEL,
  });
  expect(find("chat-edit-field")).toBeNull();
});

it("asks before several inputs are run, and runs them with the saved agent chosen then", async () => {
  window.localStorage.setItem(`omega-studio-preset:${entryId}`, "night");
  const Batch = () => {
    const presets = usePresets(entryId);
    return (
      <RunManySheet
        entryId={entryId}
        agent="Support"
        schema={null}
        policy={{}}
        project={undefined}
        preset={presets.ref}
        close={() => undefined}
      />
    );
  };
  const { calls } = await mount(() => <Batch />);
  await set("run-many-inputs", '{"message":"one"}');
  await click("run-many-start");
  expect(find("choose-again-used")?.textContent).toBe(
    "Until now messages here went out with Night shift.",
  );
  expect(calls.batch).not.toHaveBeenCalled();
  await set("choose-again-preset", "night");
  await press("Go on with these");
  expect(calls.batch).toHaveBeenCalledTimes(1);
  expect(calls.batch.mock.calls[0]![0]).toMatchObject([{ preset: { id: "night" } }]);
});

it("asks at once, and sends nothing, when no read is answered at that moment", async () => {
  const { calls, connection } = await chat();
  vi.spyOn(connection.api, "presets").mockRejectedValue(new Error("Unreachable"));
  vi.spyOn(connection.api, "send").mockRejectedValue(new Error("Unreachable"));
  await write("And order 8?");
  expect(find("choose-again-used")?.textContent).toBe(
    `Until now messages here went out with ${MODEL}.`,
  );
  expect(calls.send).not.toHaveBeenCalled();
  await set("choose-again-model", MODEL);
  await press("Go on with these");
  expect(calls.send.mock.calls[0]![1]).toMatchObject({ model: MODEL });
});

it("does not go on without the model that was picked, when it cannot be used just now", async () => {
  own = "echo";
  const { calls, connection } = await chat();
  await write("And order 8?");
  vi.spyOn(connection.api, "send").mockRejectedValue(new Error("Unreachable"));
  await set("choose-again-model", MODEL);
  expect(find("choose-again-off")?.textContent).toBe(
    "That model cannot be used just now. Choose another one.",
  );
  await press("Go on with these");
  expect(calls.send).not.toHaveBeenCalled();
  await set("choose-again-model", "");
  await press("Go on with these");
  expect(calls.send).toHaveBeenCalledTimes(1);
});

it("never asks where the server names nobody: the message goes out with the model chosen before", async () => {
  caller = null;
  const { calls } = await chat();
  await write("And order 8?");
  expect(find("choose-again")).toBeNull();
  expect(calls.send.mock.calls[0]![1]).toMatchObject({ message: "And order 8?", model: MODEL });
});
