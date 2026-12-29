// Real Python LangGraph child behind a Studio server: each saved point of a run says where the messages of its state end (how
// many, and the newest one's id), which is what the chat's "Rerun from here" and "Edit" go by, and both work from the point it
// names (no model/network: the answer node is deterministic). Cloud-only integration: OMEGA_CLOUD_PROCESS_TESTS=1 and
// LANGGRAPH_STATELESS_VENV (the prepared LangGraph venv); absence is NOT_RUN, never a pass.
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { bridgeEntryKind, startBridge, type BridgeStart } from "@omega/studio-adapter-bridge";
import { StudioClient, type StudioRunView } from "@omega/studio-protocol";
import type { StudioProjectEntry } from "../project/types.js";
import { startStudioServer } from "../server.js";
import { StudioDevStore } from "../store/dev-store.js";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const LAUNCHER = path.join(ROOT, "packages/studio-adapter-bridge/dist/runtimes.js");
const GRAPH = `from typing import Annotated, TypedDict
from langchain_core.messages import AIMessage
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages

class State(TypedDict):
    messages: Annotated[list, add_messages]

def answer(state):
    return {"messages": [AIMessage(content="answer: " + state["messages"][-1].content)]}

def build():
    graph = StateGraph(State)
    graph.add_node("answer", answer)
    graph.add_edge(START, "answer")
    graph.add_edge("answer", END)
    return graph
`;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Said = { readonly id: string; readonly content: string };
const messagesOf = (run: StudioRunView) => (run.output as unknown as { messages: Said[] }).messages;
const contents = (run: StudioRunView) => messagesOf(run).map((message) => message.content);
/** The run's saved points with a next step: that step, and the message that is the newest there. */
const points = (run: StudioRunView) =>
  run.checkpoints.flatMap((item) => {
    const bridge = item.state.bridge as
      | { messages?: { count: number; newest: string }; sdkCheckpoint?: unknown }
      | undefined;
    return bridge?.sdkCheckpoint === undefined ||
      item.phase === "finished" ||
      item.nextNodeIds.length === 0
      ? []
      : [{ id: item.id, next: item.nextNodeIds, messages: bridge.messages }];
  });

/** A Studio server whose one agent is this LangGraph graph (`agent`), run by a real Python child. */
async function serve(source: string): Promise<StudioClient> {
  expect(process.env.OMEGA_CLOUD_PROCESS_TESTS, "NOT_RUN: set OMEGA_CLOUD_PROCESS_TESTS=1").toBe(
    "1",
  );
  const raw = process.env.LANGGRAPH_STATELESS_VENV;
  expect(
    Boolean(raw),
    "NOT_RUN: LANGGRAPH_STATELESS_VENV must name the prepared LangGraph venv",
  ).toBe(true);
  const venv = path.resolve(raw!);
  expect(existsSync(LAUNCHER), "installed bridge launcher exists (build first)").toBe(true);

  const scratch = path.join(ROOT, ".omega/message-points");
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(path.join(scratch, "fork-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(venv, path.join(root, ".venv"), "dir");
  writeFileSync(path.join(root, "selected.py"), source);
  writeFileSync(
    path.join(root, "langgraph.json"),
    JSON.stringify({ graphs: { chosen: "./selected.py:agent" } }),
  );

  const started: BridgeStart = await startBridge({
    source: {
      id: "bridge",
      module: "./omega.studio.json#bridge",
      argv: [process.execPath, LAUNCHER],
      cwd: root,
      env: [],
    },
    root,
    dataRoot: path.join(root, ".omega/bridge"),
    timeoutMs: 20_000,
    environment: { PATH: process.env.PATH ?? "/usr/bin" },
    output: () => undefined,
  });
  expect(started.ok).toBe(true);
  if (!started.ok) throw new Error("native child did not start");
  cleanups.push(async () => {
    started.process.stop();
    await started.process.exited;
  });
  const body = bridgeEntryKind.load(started.values[0]!);
  const entries: StudioProjectEntry[] = [
    {
      id: "chosen",
      kind: "bridge",
      label: "Chosen",
      framework: "langgraph",
      state: "native",
      presetDeclarations: {},
      source: { module: "bridge", export: null },
      body,
    } as never,
  ];
  const devStore = await StudioDevStore.open({ location: path.join(root, "studio.sqlite") });
  cleanups.push(() => devStore.close());
  const server = await startStudioServer({
    project: { name: "message-points", root, source: "manifest", secretValues: [], entries },
    devStore,
  });
  cleanups.push(() => server.close());
  const client = new StudioClient({ baseUrl: server.url, token: server.token });
  return client;
}

it("a run's saved points say where their messages end; a rerun and an edit start there, also in an earlier turn", async () => {
  const client = await serve(GRAPH + "\nagent = build().compile()\n");
  const thread = await client.createThread({ entryId: "chosen" });
  const one = await client.runOnThread(thread.id, {
    input: { messages: [{ id: "h1", type: "human", content: "hello" }] },
  });
  const two = await client.runOnThread(thread.id, {
    input: { messages: [{ id: "h2", type: "human", content: "second" }] },
  });
  expect(contents(two)).toEqual(["hello", "answer: hello", "second", "answer: second"]);
  const at = (run: StudioRunView) => points(run).filter(({ next }) => next.includes("answer"));
  expect(at(one).map(({ messages }) => messages)).toEqual([{ count: 1, newest: "h1" }]);
  expect(at(two).map(({ messages }) => messages)).toEqual([{ count: 3, newest: "h2" }]);
  // Before a turn's input the state still ends with the turn before's reply.
  expect(points(two).find(({ next }) => next.includes("__start__"))?.messages).toEqual({
    count: 2,
    newest: messagesOf(one)[1]!.id,
  });
  expect(
    JSON.stringify([...one.checkpoints, ...two.checkpoints].map((item) => item.state.bridge)),
  ).not.toContain("answer: ");

  const again = await client.fork(one.id, { checkpointId: at(one)[0]!.id });
  expect(again.run.status).toBe("succeeded");
  expect(contents(again.run)).toEqual(["hello", "answer: hello"]);
  const write = (run: StudioRunView, id: string, content: string) =>
    client.fork(run.id, {
      checkpointId: id,
      patch: { state: [{ channel: "messages", update: [{ id: "h2", type: "human", content }] }] },
    } as never);
  const written = (await write(two, at(two)[0]!.id, "second, corrected")).run;
  expect(contents(written)).toEqual([
    "hello",
    "answer: hello",
    "second, corrected",
    "answer: second, corrected",
  ]);
  // The new run keeps the point it was made at, marked, and the edited one after it: a message written again can be written again.
  const kept = at(written);
  expect(kept.map(({ messages }) => messages)).toEqual([
    { count: 3, newest: "h2" },
    { count: 3, newest: "h2" },
  ]);
  const marks = kept.map(
    ({ id }) =>
      (written.checkpoints.find((item) => item.id === id)!.state.bridge as { studioFork?: string })
        .studioFork,
  );
  expect(marks).toEqual(["state-edit-continue", undefined]);
  const third = (await write(written, kept[1]!.id, "third")).run;
  expect(contents(third)).toEqual(["hello", "answer: hello", "third", "answer: third"]);
  const rerun = (await client.fork(written.id, { checkpointId: kept[1]!.id })).run;
  expect(contents(rerun)).toEqual([
    "hello",
    "answer: hello",
    "second, corrected",
    "answer: second, corrected",
  ]);
}, 120_000);

it("a point before a step that is a graph of its own says that an edit cannot go on there: the bridge refuses it, and a rerun works", async () => {
  const client = await serve(`${GRAPH}
def outer():
    graph = StateGraph(State)
    graph.add_node("desk", build().compile())
    graph.add_node("close", lambda state: {"messages": [AIMessage(content="closed")]})
    graph.add_edge(START, "desk")
    graph.add_edge("desk", "close")
    graph.add_edge("close", END)
    return graph
agent = outer().compile()
`);
  const thread = await client.createThread({ entryId: "chosen" });
  const run = await client.runOnThread(thread.id, {
    input: { messages: [{ id: "h1", type: "human", content: "hello" }] },
  });
  expect(contents(run)).toEqual(["hello", "answer: hello", "closed"]);
  const [desk, close] = [
    points(run).find(({ next }) => next.includes("desk"))!,
    points(run).find(({ next }) => next.includes("close"))!,
  ];
  expect(desk.messages).toEqual({ count: 1, newest: "h1", edit: false });
  expect(close.messages).toEqual({ count: 2, newest: messagesOf(run)[1]!.id });
  const patch = {
    state: [{ channel: "messages", update: [{ id: "h1", type: "human", content: "changed" }] }],
  };
  await expect(
    client
      .fork(run.id, { checkpointId: desk.id, patch } as never)
      .then(({ run: made }) =>
        made.status === "failed" ? Promise.reject(new Error("failed")) : made,
      ),
  ).rejects.toThrow();
  expect(contents((await client.fork(run.id, { checkpointId: desk.id })).run)).toEqual([
    "hello",
    "answer: hello",
    "closed",
  ]);
}, 120_000);
