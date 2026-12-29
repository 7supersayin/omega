// @vitest-environment jsdom
// While a message is answered again (a rerun, an edit) the chat shows the conversation it goes on from: what stood above that
// message, and the message as it was sent. Neither the turns that came later nor the old words, also after Stop and after a
// fault. A page opened meanwhile takes it from the run it was made from, and says what it cannot know.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  StudioEntry,
  StudioEntrySchemas,
  StudioProjectState,
  StudioRunView,
} from "@omega/studio-protocol/client";
import type { GraphRoute } from "../router/routes.js";
import { BridgeChatScreen } from "./BridgeChatScreen.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const held = vi.hoisted(() => ({
  project: {} as StudioProjectState,
  ready: undefined as boolean | undefined,
  views: new Map<string, unknown>(),
  fork: vi.fn(),
  getRun: vi.fn(),
  getThread: vi.fn(),
  sendChatMessage: vi.fn(),
}));
vi.mock("../app/hooks.js", async (original) => ({
  ...(await original<typeof import("../app/hooks.js")>()),
  useLoad: (key: string) => {
    if (key.startsWith("bridge-chat-entry:"))
      return {
        state: "ready",
        value: {
          id: "graph",
          kind: "bridge",
          framework: "langgraph",
          label: "Graph",
          runnable: true,
          bridgeStateEditContinue: true,
        } as unknown as StudioEntry,
      };
    if (key.startsWith("bridge-chat-schemas:"))
      return {
        state: "ready",
        value: {
          protocol: "studio-schemas/1",
          entryId: "graph",
          output: null,
          state: null,
          tools: [],
          input: {
            source: "manifest",
            schema: { type: "object", properties: { messages: { type: "array" } } },
          },
        } as unknown as StudioEntrySchemas,
      };
    const id = key.split(":")[1] ?? "";
    if (id === "") return { state: "ready", value: undefined };
    return held.views.has(id)
      ? { state: "ready", value: held.views.get(id) }
      : { state: "loading" };
  },
}));
vi.mock("../changes/ProjectProvider.js", async (original) => ({
  ...(await original<typeof import("../changes/ProjectProvider.js")>()),
  useProject: () => ({ project: held.project, version: 0, live: true, ready: held.ready }),
}));
vi.mock("../connection/ConnectionProvider.js", async (original) => {
  const connected = {
    connection: {
      call: <T,>(request: (api: unknown) => T): T =>
        request({
          fork: held.fork,
          getRun: held.getRun,
          getThread: held.getThread,
          sendChatMessage: held.sendChatMessage,
        }),
    },
  };
  return {
    ...(await original<typeof import("../connection/ConnectionProvider.js")>()),
    useConnection: () => connected,
    useOptionalConnection: () => connected,
  };
});
vi.mock("./StreamedWords.js", () => ({
  StreamedWords: ({ waiting }: { waiting: unknown }) => waiting,
}));
vi.mock("../app/EntryView.js", async (original) => ({
  ...(await original<typeof import("../app/EntryView.js")>()),
  EntryView: () => <div data-testid="entry-view-stub" />,
}));

const say = (id: string, content: string) => ({ type: "human", id, content });
const reply = (id: string, content: string) => ({ type: "ai", id, content });
const ONE = [say("h1", "Claim 301"), reply("a1", "Read 301")];
const TWO = [...ONE, say("h2", "Claim 307"), reply("a2", "Read 307")];
const point = (
  id: string,
  count: number,
  newest: string,
  next = ["answer"],
  more: object = {},
) => ({
  id,
  phase: "after_superstep",
  superstep: 0,
  createdAt: "",
  completedNodeIds: [],
  scheduledNodeIds: [],
  matchedEdgeIds: [],
  nextNodeIds: next,
  state: {
    input: { messages: [say("h1", "Claim 301")] },
    bridge: {
      entryId: "graph",
      sdkCheckpoint: { threadId: "thread_1", checkpointNs: "", checkpointId: `sdk-${id}` },
      ...(count === 0 ? {} : { messages: { count, newest } }),
      ...more,
    },
  },
});
const view = (
  id: string,
  status: string,
  output: unknown,
  checkpoints: unknown[],
  more: object = {},
): StudioRunView =>
  ({
    id,
    workflowId: "bridge",
    traceId: "t",
    status,
    createdAt: "5",
    updatedAt: "5",
    startedAt: "5",
    endedAt: null,
    output,
    supersteps: 1,
    steps: [],
    checkpoints,
    threadId: "thread_1",
    entryId: "graph",
    ...more,
  }) as unknown as StudioRunView;
const first = view("run_1", "succeeded", { messages: ONE }, [
  point("s1", 0, "", ["__start__"]),
  point("p1", 1, "h1"),
  point("e1", 2, "a1", []),
]);
const second = view("run_2", "succeeded", { messages: TWO }, [
  point("s2", 2, "a1", ["__start__"]),
  point("p2", 3, "h2"),
  point("e2", 4, "a2", []),
]);
const lineage = (parentRunId: string, parentCheckpointId: string) => ({
  lineage: {
    relation: "replay",
    parentRunId,
    parentCheckpointId,
    parentStep: 2,
    rootRunId: parentRunId,
    editedNodeIds: [],
    inheritedNodeIds: [],
    reason: null,
    createdAt: "5",
  },
});

let root: Root, host: HTMLElement, route: GraphRoute;
function draw(runId: string | null = route.runId!): void {
  route = {
    kind: "thread",
    threadId: "thread_1",
    runId: runId ?? undefined,
    xray: 0,
    view: "transcript",
  } as GraphRoute;
  act(() => {
    root.render(
      <BridgeChatScreen
        entryId="graph"
        route={route}
        navigate={(next) => {
          route = next as GraphRoute;
        }}
        theme="light"
        onThreadChange={() => undefined}
      />,
    );
  });
}
const flush = async () => {
  await act(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  });
};
const words = () =>
  [...host.querySelectorAll('[data-testid="chat-text"]')].map((item) => item.textContent!.trim());
const line = () => host.querySelector('[data-testid="bridge-chat-turn"]')?.textContent ?? "";
const listed = (...runs: [string, string, string?][]) => {
  held.project = {
    runs: Object.fromEntries(
      runs.map(([id, status], at) => [
        id,
        {
          id,
          threadId: "thread_1",
          entryId: "graph",
          status,
          attempt: 1,
          updatedAt: String(at + 1),
        },
      ]),
    ),
    threads: {
      thread_1: {
        lastRunId: runs.at(-1)![0],
        runs: runs.map(([id, status, parentRunId]) => ({
          id,
          status,
          ...(parentRunId === undefined ? {} : { parentRunId, relation: "replay" }),
        })),
      },
    },
    interrupts: {},
  } as unknown as StudioProjectState;
};
const on = (at: number, id: string) =>
  host
    .querySelectorAll('[data-testid="chat-message"]')
    [at]!.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
/** Changes the message at `at`, as a person does, and draws the page on the new run. */
async function change(at: number, text: string): Promise<void> {
  act(() => {
    on(at, "chat-edit").click();
  });
  const field = host.querySelector<HTMLTextAreaElement>('[data-testid="chat-edit-text"]')!,
    set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    set.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    host.querySelector<HTMLButtonElement>('[data-testid="chat-edit-send"]')!.click();
  });
  await flush();
}

beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  held.views = new Map([
    ["run_1", first],
    ["run_2", second],
  ]);
  held.getRun.mockReset();
  held.getRun.mockImplementation(async (id: string) => held.views.get(id));
  held.getThread.mockReset();
  held.fork.mockReset();
  held.fork.mockResolvedValue({ run: { id: "run_3", threadId: "thread_1" } });
  listed(["run_1", "succeeded"], ["run_2", "succeeded"]);
  draw("run_2");
  await flush();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a message answered again, on the page that asked", () => {
  it("an edit of an earlier message: what stood above it and the new words, before the run is read, while it works, after Stop and after a fault", async () => {
    await change(0, "Claim 301, corrected");
    expect(route.runId).toBe("run_3");
    listed(["run_1", "succeeded"], ["run_2", "succeeded"], ["run_3", "running", "run_1"]);
    draw();
    expect([words(), line()]).toEqual([["Claim 301, corrected"], "Working on it…"]);
    held.views.set("run_3", view("run_3", "running", null, [], lineage("run_1", "p1")));
    draw();
    await flush();
    expect([words(), line()]).toEqual([["Claim 301, corrected"], "Working on it…"]);
    const ended = [
      point("p1", 1, "h1", ["answer"], { studioFork: "state-edit-continue" }),
      point("n1", 1, "h1"),
    ];
    listed(["run_1", "succeeded"], ["run_2", "succeeded"], ["run_3", "cancelled", "run_1"]);
    held.views.set("run_3", view("run_3", "cancelled", null, ended, lineage("run_1", "p1")));
    draw();
    await flush();
    expect(words()).toEqual(["Claim 301, corrected"]);
    expect(line()).toContain("Stopped before it answered.");
    listed(["run_1", "succeeded"], ["run_2", "succeeded"], ["run_3", "failed", "run_1"]);
    held.views.set(
      "run_3",
      view("run_3", "failed", { error: "no such claim" }, ended, lineage("run_1", "p1")),
    );
    draw();
    await flush();
    expect(words()).toEqual(["Claim 301, corrected"]);
    expect(line()).toContain("This message got no answer: no such claim");
  });

  it("an edit and a rerun of the last message keep the turns above it", async () => {
    await change(2, "Claim 308");
    listed(["run_1", "succeeded"], ["run_2", "succeeded"], ["run_3", "running", "run_2"]);
    held.views.set("run_3", view("run_3", "running", null, [], lineage("run_2", "p2")));
    draw();
    await flush();
    expect(words()).toEqual(["Claim 301", "Read 301", "Claim 308"]);
    listed(["run_1", "succeeded"], ["run_2", "succeeded"]);
    draw("run_2");
    await flush();
    act(() => {
      on(2, "chat-rerun").click();
    });
    await flush();
    listed(["run_1", "succeeded"], ["run_2", "succeeded"], ["run_3", "running", "run_2"]);
    draw();
    await flush();
    expect(words()).toEqual(["Claim 301", "Read 301", "Claim 307"]);
  });
});

it("a message sent under one that was asked again and stopped follows what is on the screen: the agent goes on from there", async () => {
  await change(0, "Claim 301, corrected");
  listed(["run_1", "succeeded"], ["run_2", "succeeded"], ["run_3", "cancelled", "run_1"]);
  held.views.set(
    "run_3",
    view(
      "run_3",
      "cancelled",
      null,
      [point("p1", 1, "h1", ["answer"], { studioFork: "state-edit-continue" })],
      lineage("run_1", "p1"),
    ),
  );
  draw();
  await flush();
  held.sendChatMessage.mockResolvedValue({ id: "run_4" });
  const box = host.querySelector<HTMLTextAreaElement>("textarea")!,
    set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    set.call(box, "And now?");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    [...host.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === "Send")!
      .click();
  });
  await flush();
  expect(route.runId).toBe("run_4");
  listed(
    ["run_1", "succeeded"],
    ["run_2", "succeeded"],
    ["run_3", "cancelled", "run_1"],
    ["run_4", "running"],
  );
  held.views.set("run_4", view("run_4", "running", null, []));
  draw();
  await flush();
  expect([words(), line()]).toEqual([["Claim 301, corrected", "And now?"], "Working on it…"]);
});

describe("a message answered again, on a page opened meanwhile", () => {
  const open = async (run: StudioRunView, ...runs: Parameters<typeof listed>) => {
    act(() => root.unmount());
    root = createRoot(host);
    held.views.set("run_3", run);
    listed(...runs);
    draw("run_3");
    await flush();
  };
  it("takes the conversation from the run it was made from, without the old words, which may be the ones that were changed", async () => {
    await open(
      view("run_3", "running", null, [], lineage("run_2", "p2")),
      ["run_1", "succeeded"],
      ["run_2", "succeeded"],
      ["run_3", "running", "run_2"],
    );
    expect([words(), line()]).toEqual([["Claim 301", "Read 301"], "Working on it…"]);
    // The first message of the chat: nothing stands above it, and the chat is there all the same.
    await open(
      view("run_3", "running", null, [], lineage("run_1", "p1")),
      ["run_1", "succeeded"],
      ["run_2", "succeeded"],
      ["run_3", "running", "run_1"],
    );
    expect([words(), line()]).toEqual([[], "Working on it…"]);
  });
  it("goes back to that run also where the change stream names no threads, not to the one that answered last", async () => {
    await open(
      view("run_3", "running", null, [], lineage("run_1", "p1")),
      ["run_1", "succeeded"],
      ["run_2", "succeeded"],
      ["run_3", "running", "run_1"],
    );
    held.project = { ...held.project, threads: {} } as StudioProjectState;
    act(() => root.unmount());
    root = createRoot(host);
    draw("run_3");
    await flush();
    expect([words(), line()]).toEqual([[], "Working on it…"]);
  });
  it("says of a changed message that ended without an answer that it was changed", async () => {
    const ended = [point("p2", 3, "h2", ["answer"], { studioFork: "state-edit-continue" })];
    await open(
      view("run_3", "failed", { error: "no such claim" }, ended, lineage("run_2", "p2")),
      ["run_1", "succeeded"],
      ["run_2", "succeeded"],
      ["run_3", "failed", "run_2"],
    );
    expect(words()).toEqual(["Claim 301", "Read 301"]);
    expect(line()).toContain("The changed message got no answer: no such claim");
  });
  it("shows the words of a message that was run again as it was", async () => {
    await open(
      view(
        "run_3",
        "cancelled",
        null,
        [point("p2", 3, "h2", ["answer"], { studioFork: "replay" })],
        lineage("run_2", "p2"),
      ),
      ["run_1", "succeeded"],
      ["run_2", "succeeded"],
      ["run_3", "cancelled", "run_2"],
    );
    expect(words()).toEqual(["Claim 301", "Read 301", "Claim 307"]);
    expect(line()).toContain("Stopped before it answered.");
  });
  it("a turn run again from its input (Replay from here in the Graph) shows the turns before it and that input", async () => {
    const run = view(
      "run_3",
      "running",
      null,
      [
        {
          ...point("n", 0, ""),
          state: { input: { messages: [say("h2", "Claim 307")] }, bridge: { entryId: "graph" } },
        },
      ],
      lineage("run_2", "s2"),
    );
    await open(run, ["run_1", "succeeded"], ["run_2", "succeeded"], ["run_3", "running", "run_2"]);
    expect(words()).toEqual(["Claim 301", "Read 301", "Claim 307"]);
  });
  it("a message sent after a stopped rerun follows the turn that was run again, not the thread's last one", async () => {
    act(() => root.unmount());
    root = createRoot(host);
    listed(
      ["run_1", "succeeded"],
      ["run_2", "succeeded"],
      ["run_3", "cancelled", "run_1"],
      ["run_4", "running"],
    );
    held.views.set("run_4", view("run_4", "running", null, []));
    draw("run_4");
    await flush();
    expect(words()).toEqual(["Claim 301", "Read 301"]);
  });
});

it("reads the thread for the earlier turns where the change stream names no threads (a run store that several servers use)", async () => {
  held.project = { ...held.project, threads: {} } as StudioProjectState;
  held.views.set("thread_1", { id: "thread_1", runs: [{ id: "run_1" }, { id: "run_2" }] });
  act(() => root.unmount());
  root = createRoot(host);
  draw("run_2");
  await flush();
  expect([on(0, "chat-rerun") !== null, on(2, "chat-rerun") !== null]).toEqual([true, true]);
});

it("offers the chat of a thread that no change stream names, without a run in the address, and waits for the stream before it asks", async () => {
  held.views.set("thread_1", {
    id: "thread_1",
    lastRunId: "run_2",
    runs: [{ id: "run_1" }, { id: "run_2" }],
  });
  const open = async (ready: boolean) => {
    held.project = { runs: {}, threads: {}, interrupts: {} } as unknown as StudioProjectState;
    held.ready = ready;
    act(() => root.unmount());
    root = createRoot(host);
    draw(null);
    await flush();
    return words();
  };
  expect(await open(true)).toEqual(["Claim 301", "Read 301", "Claim 307", "Read 307"]);
  expect(await open(false)).toEqual([]);
  held.ready = undefined;
});
