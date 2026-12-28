import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@omega/core";
import {
  callTool, createLaneFixture, fail, readFixtureTool, reply, ScriptedProvider, settle,
} from "./lane-runtime-fixture.test-helper.js";

const parentHistory = [
  { role: "user" as const, content: "synthetic parent question" },
  { role: "assistant" as const, content: "synthetic parent answer" },
];

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let round = 0; round < 400; round += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition never held");
}

describe("background lane transcript capture", () => {
  it("a settled lane persists its own transcript (prompt, assistant turns, tool calls, tool results) on the task record", async () => {
    const provider = new ScriptedProvider([callTool("call-1", "read_fixture"), reply("lane artifact")]);
    const fixture = await createLaneFixture({ provider, tools: [readFixtureTool()] });
    await expect(fixture.runtime.startBackgroundTaskFromTool({ agentId: "researcher", task: "inspect the fixture" }))
      .resolves.toMatchObject({ ok: true, id: "bg-1" });
    await settle(fixture.runtime);
    const task = fixture.runtime.tasks[0];
    expect(task?.status).toBe("done");
    const messages = task?.transcript?.messages ?? [];
    expect(messages[0]?.role).toBe("user");
    expect(messages[0]?.content).toContain("Task: inspect the fixture");
    expect(messages[1]).toMatchObject({ role: "assistant", toolCalls: [{ id: "call-1", name: "read_fixture" }] });
    expect(messages[2]).toMatchObject({ role: "tool", toolCallId: "call-1" });
    expect(messages[2]?.content).toContain("fixture body");
    expect(messages.at(-1)).toEqual({ role: "assistant", content: "lane artifact" });
    expect(task?.transcript?.attempts).toBe(1);
    const [durable] = await fixture.durableTasks();
    expect(durable?.transcript?.messages).toEqual(messages);
  });

  it("the persisted transcript excludes the parent chat history the lane was launched with", async () => {
    const provider = new ScriptedProvider([reply("lane artifact")]);
    const fixture = await createLaneFixture({ provider, history: parentHistory });
    await fixture.runtime.startBackgroundTaskFromTool({ agentId: "researcher", task: "inspect the fixture" });
    await settle(fixture.runtime);
    // The lane itself saw the parent history ...
    expect(JSON.stringify(provider.requests[0])).toContain("synthetic parent question");
    // ... but its persisted transcript holds only its own conversation.
    const [durable] = await fixture.durableTasks();
    expect(JSON.stringify(durable?.transcript)).not.toContain("synthetic parent");
    expect(durable?.transcript?.messages).toHaveLength(2);
    expect(fixture.runtime.tasks[0]?.carriedTurns).toBe(1);
  });

  it("the transcript round-trips through the durable session record and restore", async () => {
    const provider = new ScriptedProvider([callTool("call-1", "read_fixture"), reply("lane artifact")]);
    const fixture = await createLaneFixture({ provider, tools: [readFixtureTool()] });
    await fixture.runtime.startBackgroundTaskFromTool({ agentId: "researcher", task: "inspect the fixture" });
    await settle(fixture.runtime);
    const original = fixture.runtime.tasks[0]?.transcript;
    expect(original).toBeDefined();
    const restored = await createLaneFixture({
      provider: new ScriptedProvider([]),
      tools: [readFixtureTool()],
      sessionStore: fixture.sessionStore,
      sessionRecord: await fixture.durable(),
    });
    expect(restored.runtime.tasks[0]?.transcript).toEqual(original);
  });

  it("a failed lane keeps the transcript of its last committed turn", async () => {
    const provider = new ScriptedProvider([callTool("call-1", "read_fixture"), fail("synthetic provider outage")]);
    const fixture = await createLaneFixture({ provider, tools: [readFixtureTool()] });
    await fixture.runtime.startBackgroundTaskFromTool({ agentId: "researcher", task: "inspect the fixture" });
    await settle(fixture.runtime);
    const task = fixture.runtime.tasks[0];
    expect(task?.status).toBe("failed");
    const messages = task?.transcript?.messages ?? [];
    expect(messages[0]?.content).toContain("Task: inspect the fixture");
    expect(messages.some((message) => message.role === "tool" && message.toolCallId === "call-1")).toBe(true);
    const [durable] = await fixture.durableTasks();
    expect(durable?.transcript?.messages).toEqual(messages);
  });

  it("a lane that is cut off has saved its finished steps, each call with its result", async () => {
    let stuck: () => void = () => {};
    const reached = new Promise<void>((resolve) => { stuck = resolve; });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const provider = new ScriptedProvider([
      () => ({ content: "", toolCalls: [
        { id: "call-1", name: "read_fixture", arguments: { part: "a" } }, { id: "call-2", name: "read_fixture", arguments: { part: "b" } },
      ] }),
      async () => { stuck(); await held; return { content: "late" }; },
    ]);
    const fixture = await createLaneFixture({ provider, tools: [readFixtureTool()], history: parentHistory });
    await fixture.runtime.startBackgroundTaskFromTool({ agentId: "researcher", task: "inspect the fixture" });
    await reached;
    await until(async () => ((await fixture.durableTasks())[0]?.transcript?.messages.length ?? 0) === 4);
    const [saved] = await fixture.durableTasks();
    expect(saved?.status).toBe("running");
    expect(saved?.transcript?.messages.map(({ role, toolCallId }) => toolCallId ?? role)).toEqual(["user", "assistant", "call-1", "call-2"]);
    expect(JSON.stringify(saved?.transcript)).not.toContain("synthetic parent");
    release();
    await settle(fixture.runtime);
  });

  it("a slow store never ends with an earlier step over a later one, and is not asked for each step", async () => {
    const steps = 6;
    let page = 0;
    const read = { ...readFixtureTool(), execute: async () => ({ ok: true, content: `page ${page += 1} of the fixture` }) } as ToolDefinition;
    const provider = new ScriptedProvider([
      ...Array.from({ length: steps }, (_, at) => callTool(`call-${at}`, "read_fixture", { part: String(at) })), reply("lane artifact"),
    ]);
    const fixture = await createLaneFixture({ provider, tools: [read] });
    const { sessionStore } = fixture;
    const update = sessionStore.update.bind(sessionStore);
    let writes = 0;
    // The first writes take longest: without an order they would land last.
    sessionStore.update = async (...args) => {
      writes += 1;
      await new Promise((resolve) => setTimeout(resolve, Math.max(5, 60 - writes * 10)));
      return update(...args);
    };
    await fixture.runtime.startBackgroundTaskFromTool({ agentId: "researcher", task: "inspect the fixture" });
    await settle(fixture.runtime);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const [saved] = await fixture.durableTasks();
    expect(saved).toMatchObject({ status: "done", result: "lane artifact" });
    expect(saved?.transcript?.messages).toHaveLength(steps * 2 + 2);
    expect(writes).toBeLessThan(steps + 2); // three of them are its begin and its end
  });
});
