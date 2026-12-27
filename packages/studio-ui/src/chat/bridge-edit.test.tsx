// @vitest-environment jsdom
// "Edit" on an earlier message of a LangGraph chat: offered on a person's message only where the entry applies an edited fork
// and goes on from it (`bridgeStateEditContinue`); "Send edited" writes the message again (same id, edited content) at the
// checkpoint where it is the last message, as the node that wrote it, in one new run that answers it, and opens its chat. The
// run it came from is not touched; a refusal is in words, as an alert.
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioClientError, type StudioEntry, type StudioEntrySchemas, type StudioProjectState, type StudioRunView } from "@omega/studio-protocol/client";
import type { GraphRoute } from "../router/routes.js";
import { BridgeChatScreen } from "./BridgeChatScreen.js";
import { publishDeploymentStop } from "../deployment/stop-state.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NATIVE = { bridgeStateEdit: "native-update-only-v1", bridgeStateEditContinue: true };

const held = vi.hoisted(() => ({
  project: { runs: {}, threads: {}, interrupts: {} } as StudioProjectState,
  entry: {} as Record<string, unknown>,
  run: undefined as unknown, fork: vi.fn(), sendChatMessage: vi.fn()
}));

vi.mock("../app/hooks.js", async (original) => ({
  ...await original<typeof import("../app/hooks.js")>(),
  useLoad: (key: string) => {
    if (key.startsWith("bridge-chat-entry:")) {
      return { state: "ready", value: { id: "graph", kind: "bridge", framework: "langgraph", label: "Graph", ...held.entry } as unknown as StudioEntry };
    }
    if (key.startsWith("bridge-chat-schemas:")) {
      return { state: "ready", value: { protocol: "studio-schemas/1", entryId: "graph", output: null, state: null, tools: [],
        input: { source: "manifest", schema: { type: "object", properties: { messages: { type: "array" } } } } } as unknown as StudioEntrySchemas };
    }
    return { state: "ready", value: held.run };
  }
}));
vi.mock("../changes/ProjectProvider.js", async (original) => ({
  ...await original<typeof import("../changes/ProjectProvider.js")>(),
  useProject: () => ({ project: held.project, version: 0, live: true })
}));
vi.mock("../connection/ConnectionProvider.js", async (original) => ({
  ...await original<typeof import("../connection/ConnectionProvider.js")>(),
  useConnection: () => ({ connection: { call: <T,>(request: (api: unknown) => T): T => request({ fork: held.fork, sendChatMessage: held.sendChatMessage }) } })
}));
vi.mock("../app/EntryView.js", async (original) => ({
  ...await original<typeof import("../app/EntryView.js")>(),
  EntryView: () => <div data-testid="entry-view-stub" />
}));

const human = { type: "human", content: "hi", id: "m1" };
const ai = { type: "ai", content: "hello", id: "m2" };
const human2 = { type: "human", content: "and you?", id: "m3" };
const ai2 = { type: "ai", content: "fine", id: "m4" };
const checkpoint = (id: string, messages: unknown[], nextNodeIds: string[] = ["agent"], completedNodeIds: string[] = [], superstep = 0) => ({
  id, phase: "after_superstep", superstep, createdAt: "", completedNodeIds, scheduledNodeIds: [], matchedEdgeIds: [], nextNodeIds,
  state: { values: { messages }, bridge: { entryId: "graph", sdkCheckpoint: { threadId: "thread_1", checkpointNs: "", checkpointId: `sdk-${id}` } } }
});
const step = (nodeId: string, superstep: number, output: unknown = {}) => ({ nodeId, kind: "agent", status: "succeeded", superstep, startedAt: "", endedAt: "", input: null, output });
const runView = (checkpoints: unknown[], steps: unknown[] = []): StudioRunView => ({
  id: "run_1", workflowId: "bridge", traceId: "t", status: "succeeded", createdAt: "", updatedAt: "", startedAt: "", endedAt: null,
  output: { messages: [human, ai, human2, ai2] } as StudioRunView["output"], supersteps: 1, steps: steps as StudioRunView["steps"], checkpoints: checkpoints as StudioRunView["checkpoints"],
  threadId: "thread_1", entryId: "graph"
} as StudioRunView);

let root: Root;
let host: HTMLElement;
const navigate = vi.fn();

function mount(): void {
  const route = { kind: "thread", threadId: "thread_1", runId: "run_1", xray: 0, view: "transcript" } as GraphRoute;
  act(() => { root.render(<BridgeChatScreen entryId="graph" route={route} navigate={navigate} theme="light" onThreadChange={() => undefined} />); });
}
const messages = () => [...host.querySelectorAll<HTMLElement>('[data-testid="chat-message"]')];
const edits = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="chat-edit"]')];
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
function type(field: HTMLTextAreaElement, text: string): void {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => { set.call(field, text); field.dispatchEvent(new Event("input", { bubbles: true })); });
}
function editSecondQuestion(text: string): void {
  const button = messages()[2]!.querySelector<HTMLButtonElement>('[data-testid="chat-edit"]')!;
  act(() => { button.click(); });
  type(host.querySelector<HTMLTextAreaElement>('[data-testid="chat-edit-text"]')!, text);
  act(() => { host.querySelector<HTMLButtonElement>('[data-testid="chat-edit-send"]')!.click(); });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  held.project = { runs: { run_1: { status: "succeeded", attempt: 1 } }, threads: { thread_1: { lastRunId: "run_1" } }, interrupts: {} } as unknown as StudioProjectState;
  held.entry = { ...NATIVE };
  held.run = runView([checkpoint("c0", [], ["__start__"]), checkpoint("c1", [human]), checkpoint("c2", [human, ai], ["router"]), checkpoint("c3", [human, ai, human2]),
    checkpoint("c4", [human, ai, human2, ai2], [])]);
  held.fork.mockReset(); held.sendChatMessage.mockReset();
  publishDeploymentStop({ mode: null, served: false });
  navigate.mockReset();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const STARTED = { run: { id: "run_2", threadId: "thread_2" } };
const request = (messages: unknown[], checkpointId: string, asNode?: string) => ({ checkpointId, patch: { state: [{ channel: "messages", update: messages }] }, ...(asNode === undefined ? {} : { asNode }) });

describe("Edit on an earlier message of a LangGraph chat", () => {
  it("offers Edit on each person's message only when the entry goes on from an edit", () => {
    mount();
    expect(messages().map((item) => item.querySelector('[data-testid="chat-edit"]') !== null)).toEqual([true, false, true, false]);
    expect(edits().every((button) => button.textContent === "Edit" && !button.disabled && button.type === "button")).toBe(true);
  });

  it("offers it where the checkpoints only say where their messages end, as a run's own do, and writes the message at that point", async () => {
    const saved = (id: string, count: number, newest: string, next: string[]) => {
      const made = checkpoint(id, [], next) as { state: { bridge: object } };
      return { ...made, state: { input: "hi", bridge: { ...made.state.bridge, messages: { count, newest } } } };
    };
    held.run = runView([saved("c0", 2, "m2", ["__start__"]), saved("c3", 3, "m3", ["agent"]), saved("c4", 4, "m4", [])]);
    held.fork.mockResolvedValue(STARTED);
    mount();
    expect(messages().map((item) => item.querySelector('[data-testid="chat-edit"]') !== null)).toEqual([false, false, true, false]);
    editSecondQuestion("and how are you?");
    await flush();
    expect(held.fork).toHaveBeenCalledWith("run_1", request([{ ...human2, content: "and how are you?" }], "c3"), { background: true });
  });

  it("offers no Edit where the bridge refuses one: a step after the message is a graph of its own, or it asked a question there", () => {
    const saved = (id: string, count: number, newest: string, next: string[], more: object = {}) => {
      const made = checkpoint(id, [], next) as { state: { bridge: object } };
      return { ...made, state: { input: "hi", bridge: { ...made.state.bridge, messages: { count, newest, ...more } } } };
    };
    const waits = (pause: object | undefined) => ({ ...checkpoint("w", [], ["agent"]) as object, phase: "waiting", state: { input: "hi", bridge: { entryId: "graph", ...(pause === undefined ? {} : { pause }) } } });
    const offered = (...checkpoints: unknown[]) => { held.run = runView(checkpoints); mount(); return edits().length; };
    const point = saved("c3", 3, "m3", ["agent"]), rest = saved("c4", 4, "m4", []);
    expect(offered(point, rest)).toBe(1);
    expect(offered(saved("c3", 3, "m3", ["agent"], { edit: false }), rest)).toBe(0);
    expect(offered(point, waits({ kind: "interrupt", interrupts: [] }), rest)).toBe(0);
    expect(offered(point, waits(undefined), rest)).toBe(0);
    // Answered since: the same point of LangGraph's stands in the run once more.
    expect(offered(point, waits({ kind: "interrupt", interrupts: [] }), { ...point, id: "c3b" }, rest)).toBe(0);
    expect(offered(saved("c2", 2, "m2", ["router"]), waits({ kind: "interrupt", interrupts: [] }), point, rest)).toBe(1);
    // A pause at a breakpoint asked nothing: the edit goes on from there.
    expect(offered(point, waits({ kind: "breakpoint", breakpoint: "before", node: "agent" }), rest)).toBe(1);
    // A rerun from the same point works in all of them.
    expect(host.querySelectorAll('[data-testid="chat-rerun"]')).toHaveLength(1);
  });

  it("offers no Edit where an edit would stand unanswered: no flag, one that is off, or only the flags of an edit without going on and of a replay", () => {
    for (const entry of [{}, { bridgeStateEditContinue: false }, { bridgeStateEdit: "native-update-only-v1" }, { bridgeCheckpointReplay: "idle-root-sdk-v1" }]) {
      held.entry = entry;
      mount();
      expect(messages()).toHaveLength(4);
      expect(edits(), JSON.stringify(entry)).toHaveLength(0);
    }
    expect(host.textContent).not.toContain("Edit");
  });

  it("a message written again is changed from the edited point, as the node that wrote it first: never from the words before the edit", async () => {
    const before = checkpoint("c1", [human]) as { state: { bridge: object } };
    held.run = runView([checkpoint("c0", [], ["__start__"]), { ...before, state: { ...before.state, bridge: { ...before.state.bridge, studioFork: "state-edit-continue" } } },
      checkpoint("e1", [human]), checkpoint("e2", [human, ai], [])]);
    held.fork.mockResolvedValue(STARTED);
    mount();
    act(() => { messages()[0]!.querySelector<HTMLButtonElement>('[data-testid="chat-edit"]')!.click(); });
    type(host.querySelector<HTMLTextAreaElement>('[data-testid="chat-edit-text"]')!, "changed again");
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="chat-edit-send"]')!.click(); });
    await flush();
    expect(held.fork).toHaveBeenCalledWith("run_1", request([{ ...human, content: "changed again" }], "e1"), { background: true });
  });

  it("Send edited writes the message again at the checkpoint where it is last, keeping its id, in one new run, and opens its chat", async () => {
    held.fork.mockResolvedValue(STARTED);
    mount();
    editSecondQuestion("and how are you?");
    await flush();
    expect(held.fork).toHaveBeenCalledTimes(1);
    expect(held.fork).toHaveBeenCalledWith("run_1", request([{ ...human2, content: "and how are you?" }], "c3", "router"), { background: true });
    expect(navigate).toHaveBeenCalledWith({ kind: "thread", threadId: "thread_2", runId: "run_2", xray: 0, view: "transcript" });
  });

  it("asNode is the node that wrote the checkpoint, not a completed earlier node", async () => {
    // c3 is the checkpoint of superstep 2: router wrote it; gate finished earlier (it is still in completedNodeIds).
    held.run = runView([checkpoint("c1", [human], ["agent"], [], 0), checkpoint("c2", [human, ai], ["router"], ["gate"], 1), checkpoint("c3", [human, ai, human2], ["agent"], ["gate", "router"], 2),
      checkpoint("c4", [human, ai, human2, ai2], [], ["gate", "router", "agent"], 3)], [step("gate", 1), step("router", 2), step("agent", 3)]);
    held.fork.mockResolvedValue(STARTED);
    mount();
    editSecondQuestion("changed");
    await flush();
    expect(held.fork).toHaveBeenCalledWith("run_1", request([{ ...human2, content: "changed" }], "c3", "router"), { background: true });
  });

  it("two writers in that superstep offer no Edit, with the plain line", () => {
    held.run = runView([checkpoint("c1", [human], ["agent"], [], 0), checkpoint("c2", [human, ai], ["a", "b"], ["a"], 1), checkpoint("c3", [human, ai, human2], ["agent"], ["a", "b"], 2)],
      [step("a", 2), step("b", 2)]);
    mount();
    const third = messages()[2]!;
    expect(third.querySelector('[data-testid="chat-edit"]')).toBeNull();
    expect(third.querySelector('[data-testid="chat-edit-unknown"]')!.textContent).toBe("Studio can't tell which step wrote this message, so it can't edit it here.");
    expect(messages()[0]!.querySelector('[data-testid="chat-edit"]')).not.toBeNull();
  });

  it("two writers where only one wrote messages: that one is the writer", async () => {
    held.run = runView([checkpoint("c1", [human], ["agent"], [], 0), checkpoint("c2", [human, ai], ["a", "b"], ["a"], 1), checkpoint("c3", [human, ai, human2], ["agent"], ["a", "b"], 2)],
      [step("a", 2, { count: 1 }), step("b", 2, { messages: [human2] })]);
    held.fork.mockResolvedValue(STARTED);
    mount();
    editSecondQuestion("changed");
    await flush();
    expect(held.fork.mock.calls[0]![1]).toMatchObject({ asNode: "b", checkpointId: "c3" });
  });

  it("a real bridge run (one superstep for every step) picks the writer from the parent's next", async () => {
    // The adapter keeps ONE superstep for the whole run, so every step and checkpoint shares it: the writer of c3 is what c2 scheduled.
    held.run = runView([checkpoint("c1", [human], ["agent"], [], 0), checkpoint("c2", [human, ai], ["router"], ["agent"], 0), checkpoint("c3", [human, ai, human2], ["agent"], ["agent", "router"], 0)],
      [step("agent", 0), step("router", 0), step("other", 0)]);
    held.fork.mockResolvedValue(STARTED);
    mount();
    editSecondQuestion("changed");
    await flush();
    expect(held.fork).toHaveBeenCalledWith("run_1", request([{ ...human2, content: "changed" }], "c3", "router"), { background: true });
  });

  it("at a turn's input no node is named: the bridge refuses __start__, and LangGraph knows the input wrote it", async () => {
    held.run = runView([checkpoint("c1", [human], ["agent"], [], 0), checkpoint("c2", [human, ai], ["router"], ["agent"], 0), checkpoint("c3", [human, ai, human2], ["agent"], ["agent", "router"], 0)],
      [step("agent", 0), step("router", 0)]);
    held.fork.mockResolvedValue(STARTED);
    mount();
    act(() => { messages()[0]!.querySelector<HTMLButtonElement>('[data-testid="chat-edit"]')!.click(); });
    type(host.querySelector<HTMLTextAreaElement>('[data-testid="chat-edit-text"]')!, "changed");
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="chat-edit-send"]')!.click(); });
    await flush();
    expect(held.fork).toHaveBeenCalledWith("run_1", request([{ ...human, content: "changed" }], "c1"), { background: true });
    expect(held.fork.mock.calls[0]![1]).not.toHaveProperty("asNode");
  });

  it("two nodes in the parent's next with only one writing messages picks that one", async () => {
    held.run = runView([checkpoint("c1", [human], ["agent"], [], 0), checkpoint("c2", [human, ai], ["a", "b"], ["agent"], 0), checkpoint("c3", [human, ai, human2], ["agent"], ["a", "b"], 0)],
      [step("agent", 0), step("a", 0, { count: 1 }), step("b", 0, { messages: [human2] })]);
    held.fork.mockResolvedValue(STARTED);
    mount();
    editSecondQuestion("changed");
    await flush();
    expect(held.fork.mock.calls[0]![1]).toMatchObject({ asNode: "b", checkpointId: "c3" });
  });

  it("a message without an id offers no Edit", () => {
    const anonymous = { type: "human", content: "and you?" };
    held.run = { ...runView([checkpoint("c1", [human], ["agent"], [], 0), checkpoint("c3", [human, ai, anonymous], ["agent"], [], 1)]), output: { messages: [human, ai, anonymous, ai2] } };
    mount();
    expect(messages().map((item) => item.querySelector('[data-testid="chat-edit"]') !== null)).toEqual([true, false, false, false]);
    expect(host.querySelector('[data-testid="chat-edit-unknown"]')).toBeNull();
  });

  it("has one of each action on a message, also after the chat went on to the run that the edit made", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mount();
    const counts = () => messages().map((item) => [item.querySelectorAll('[data-testid="chat-rerun"]').length, item.querySelectorAll('[data-testid="chat-edit"]').length]);
    expect(counts()).toEqual([[1, 1], [1, 0], [1, 1], [0, 0]]);
    held.run = { ...runView([checkpoint("e1", [{ ...human, content: "hi again" }])]), id: "run_2", output: { messages: [{ ...human, content: "hi again" }, ai] } };
    held.project = { runs: { run_2: { status: "succeeded", attempt: 1 } }, threads: { thread_1: { lastRunId: "run_2" } }, interrupts: {} } as unknown as StudioProjectState;
    act(() => { root.render(<BridgeChatScreen entryId="graph" route={{ kind: "thread", threadId: "thread_1", runId: "run_2", xray: 0, view: "transcript" } as GraphRoute} navigate={navigate} theme="light" onThreadChange={() => undefined} />); });
    await flush();
    expect(counts()).toEqual([[1, 1], [0, 0]]);
    expect(said.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("same key"))).toEqual([]);
    said.mockRestore();
  });

  it("says what happens to the later messages when Edit opens", () => {
    mount();
    act(() => { messages()[2]!.querySelector<HTMLButtonElement>('[data-testid="chat-edit"]')!.click(); });
    expect(host.querySelector('[data-testid="chat-edit-note"]')!.textContent).toBe("Editing starts a new run from here; the later messages stay in the earlier run.");
  });

  it("says the agent is busy for a 409 thread_busy", async () => {
    held.fork.mockRejectedValue(new StudioClientError(409, "thread_busy", "Thread thread_1 has a run executing or waiting to start (run_9)"));
    mount();
    editSecondQuestion("and how are you?");
    await flush();
    const alert = host.querySelector('[data-testid="chat-edit-refusal"]')!;
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe("The agent is busy; edit when it finishes.");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("clears a stopped edit refusal when deployment resumes", async () => {
    held.fork.mockRejectedValue(new StudioClientError(503, "deployment_stopped", "This deployment is stopped"));
    publishDeploymentStop({ mode: "plain", served: true });
    mount();
    editSecondQuestion("and how are you?");
    await flush();
    expect(host.querySelector('[data-testid="chat-edit-refusal"]')?.textContent).toContain("deployment is stopped");
    act(() => publishDeploymentStop({ mode: "running" }));
    expect(host.querySelector('[data-testid="chat-edit-refusal"]')).toBeNull();
  });

  it("says that point is gone for a 422 checkpoint_not_found", async () => {
    held.fork.mockRejectedValue(new StudioClientError(422, "checkpoint_not_found", "No mapped native root checkpoint exists on this thread"));
    mount();
    editSecondQuestion("and how are you?");
    await flush();
    expect(host.querySelector('[data-testid="chat-edit-refusal"]')!.textContent).toBe("That point is no longer on this thread.");
  });

  it("shows any other refusal in the server's words", async () => {
    held.fork.mockRejectedValue(new StudioClientError(422, "invalid_request", "state update values must be an object of 1 to 100 keys"));
    mount();
    editSecondQuestion("and how are you?");
    await flush();
    expect(host.querySelector('[data-testid="chat-edit-refusal"]')!.textContent).toBe("state update values must be an object of 1 to 100 keys");
  });

  it("opens the new run under React StrictMode's double mount", async () => {
    held.fork.mockResolvedValue(STARTED);
    const route = { kind: "thread", threadId: "thread_1", runId: "run_1", xray: 0, view: "transcript" } as GraphRoute;
    act(() => { root.render(<StrictMode><BridgeChatScreen entryId="graph" route={route} navigate={navigate} theme="light" onThreadChange={() => undefined} /></StrictMode>); });
    editSecondQuestion("and how are you?");
    await flush();
    expect(navigate).toHaveBeenCalledWith({ kind: "thread", threadId: "thread_2", runId: "run_2", xray: 0, view: "transcript" });
  });

  it("moves focus into the text when Edit opens and back to Edit when Cancel closes it", () => {
    mount();
    act(() => { messages()[2]!.querySelector<HTMLButtonElement>('[data-testid="chat-edit"]')!.click(); });
    expect(document.activeElement).toBe(host.querySelector('[data-testid="chat-edit-text"]'));
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="chat-edit-cancel"]')!.click(); });
    expect(document.activeElement).toBe(messages()[2]!.querySelector('[data-testid="chat-edit"]'));
  });
});

describe("Edit, more exactly", () => {
  it("is not offered on a message with an image, as an edit sends text only", () => {
    const picture = { type: "human", content: [{ type: "image_url", image_url: { url: "data:," } }, { type: "text", text: "and you?" }], id: "m3" };
    held.run = { ...runView([checkpoint("c1", [human]), checkpoint("c2", [human, ai], []), checkpoint("c3", [human, ai, picture])]), output: { messages: [human, ai, picture, ai2] } };
    mount();
    expect(messages().map((item) => item.querySelector('[data-testid="chat-edit"]') !== null)).toEqual([true, false, false, false]);
  });
  it("is offered on a person's message in the role form, as the transcript shows it", () => {
    const asked = { role: "user", content: "and you?", id: "m3" };
    const plain = [{ role: "user", content: "hi", id: "m1" }, { role: "assistant", content: "hello", id: "m2" }];
    held.run = { ...runView([checkpoint("c1", [plain[0]]), checkpoint("c3", [...plain, asked])]), output: { messages: [...plain, asked] } };
    mount();
    expect(messages().map((item) => item.querySelector('[data-testid="chat-edit"]') !== null)).toEqual([true, false, true]);
  });
  it("opens the new run when its own run shows the thread answering before the fork answers", async () => {
    let settle!: (value: unknown) => void;
    held.fork.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
    mount();
    editSecondQuestion("and how are you?");
    held.project = { runs: { run_1: { status: "succeeded", attempt: 1 }, run_2: { status: "running", attempt: 1 } }, threads: { thread_1: { lastRunId: "run_2" } },
      interrupts: {} } as unknown as StudioProjectState;
    mount();
    settle({ run: { id: "run_2", threadId: "thread_1" } }); await flush();
    expect(navigate).toHaveBeenCalledWith({ kind: "thread", threadId: "thread_1", runId: "run_2", xray: 0, view: "transcript" });
  });
  it("hides Send edited while another rerun on the screen is starting", () => {
    held.fork.mockReturnValue(new Promise(() => undefined));
    mount();
    act(() => { messages()[2]!.querySelector<HTMLButtonElement>('[data-testid="chat-edit"]')!.click(); });
    expect(host.querySelector('[data-testid="chat-edit-send"]')!.getAttribute("aria-label")).toBe("Send edited: message 3 of 4, your message, and you?");
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="chat-rerun"]')!.click(); });
    expect(host.querySelector('[data-testid="chat-edit-send"]')).toBeNull();
  });
});
