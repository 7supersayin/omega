/** A chat reply whose agent was stopped for going in circles says so: Studio reads it from the stored agent step. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  agent,
  createOmega,
  InMemoryTraceSink,
  RuntimeContextManager,
  tool,
  type JsonObject,
} from "@omega/core";
import { functionModel } from "@omega/core/testing";
import {
  StudioClient,
  type StudioChatAgentMessage,
  type StudioRunView,
} from "@omega/studio-protocol";
import { expect, it } from "vitest";
import type { StudioProject } from "../project/types.js";
import { startStudioServer } from "../server.js";
import { StudioDevStore } from "../store/dev-store.js";
import { loadChatAgentEntry } from "./agent-kind.js";
import { replyOf } from "./attempts.js";

const WHY =
  "The run was stopped before it finished: the model made the same look call 2 times and learned nothing new from it.";

/** Its model looks at the door for ever, or answers "hello". */
function doorProject(root: string): StudioProject {
  const model = functionModel({
    id: "chat-circle-function-deterministic",
    stream: true,
    respond: (request) =>
      JSON.stringify(
        [...request.messages].reverse().find((message) => message.role === "user"),
      ).includes("hello")
        ? "Hello."
        : {
            content: "Looking.",
            toolCalls: [{ id: `c${request.messages.length}`, name: "look", arguments: {} }],
          },
  });
  const look = tool({
    name: "look",
    description: "Look at the door.",
    inputSchema: {},
    annotations: { readOnly: true },
    execute: () => ({ door: "closed" }),
  });
  const watcher = agent({
    id: "watcher",
    name: "Watcher",
    model: model.id,
    instructions: "Watch.",
    memory: false,
    tools: [look],
  });
  const contextManager = new RuntimeContextManager({
    windowMax: 200_000,
    thresholds: {
      compactAtTokenFraction: 0.99,
      consolidateAtEpisodicPressure: 1_000_000,
      stuckRepeatCount: 2,
      stallTurns: 100,
      maxFreshStarts: 0,
    },
  });
  const trace = new InMemoryTraceSink();
  const app = createOmega({ providers: [model], agents: [watcher], trace, contextManager });
  const body = loadChatAgentEntry(watcher, { module: { app }, where: "./door.ts#watcher" });
  const source = { module: "./door.ts", export: "watcher" };
  const entry = { id: "watcher", kind: "agent" as const, label: "watcher", source, body };
  return { name: "door", root, source: "manifest", secretValues: [], entries: [entry] };
}

it("shows the reason on the stopped reply and on no other", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-studio-circle-"));
  const devStore = await StudioDevStore.open({ location: path.join(dir, "studio.sqlite") });
  const server = await startStudioServer({ project: doorProject(dir), devStore });
  try {
    const client = new StudioClient({ baseUrl: server.url, token: server.token });
    const thread = await client.createThread({ entryId: "watcher" });
    await client.sendChatMessage(thread.id, { message: "hello" });
    await client.sendChatMessage(thread.id, { message: "Watch the door." });
    const { transcript } = await client.chat(thread.id);
    const replies = transcript.filter(
      (item): item is StudioChatAgentMessage => item.role === "agent",
    );
    expect(replies.map(({ text, noProgress }) => [text, noProgress])).toEqual([
      ["Hello.", undefined],
      ["Looking.", WHY],
    ]);
    expect(Object.hasOwn(replies[0]!, "noProgress")).toBe(false);
  } finally {
    await server.close();
    devStore.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("ignores a stored value that is not a reason", () => {
  for (const noProgress of ["yes", {}, { message: "" }, { message: 3 }, null]) {
    const step = {
      nodeId: "agent",
      kind: "agent",
      status: "succeeded",
      output: { content: "done", toolResults: [], noProgress } as JsonObject,
    };
    const view = {
      id: "run-1",
      status: "succeeded",
      output: null,
      steps: [step],
    } as unknown as StudioRunView;
    expect(Object.hasOwn(replyOf(view, []), "noProgress")).toBe(false);
  }
});
