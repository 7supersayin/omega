import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOmega,
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type AgentSpec,
  type ModelResponse,
  type ToolDefinition,
} from "@omega/core";
import { createChatBackgroundRuntime } from "./background-runtime.js";
import { browserOriginPolicyFromConfig } from "./browser-origin-policy.js";
import {
  CHILD_REASONS,
  childReasonOf,
  childStatusWords,
  endReasonOf,
  endReasonOfWords,
} from "./child-status.js";
import { backgroundTaskAttention, formatBackgroundTasks } from "./background-tasks.js";
import { LANE_STALLED_MS } from "./lane-attention.js";
import {
  callTool,
  createLaneFixture,
  fail,
  readFixtureTool,
  reply,
  RESEARCHER,
  ScriptedProvider,
  settle,
} from "./lane-runtime-fixture.test-helper.js";
import { QUIET_AFTER_MS } from "./tui/team-rows.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const timeout = (): Error =>
  Object.assign(new Error("The model call took longer than 30000 ms."), { name: "TimeoutError" });
const never = (): Promise<ModelResponse> => new Promise(() => {});
async function until(check: () => boolean): Promise<void> {
  for (let round = 0; round < 400 && !check(); round += 1)
    await new Promise((resolve) => setImmediate(resolve));
  if (!check()) throw new Error("condition never held");
}
/** A chat that is told when a lane needs a look. */
async function watched(provider: ScriptedProvider, said: unknown[], tools: ToolDefinition[] = []) {
  const memory = new InMemoryMemoryStore(),
    sessionStore = new InMemoryDurableRunStore();
  const agent: AgentSpec = {
    id: "omega-chat",
    name: "Omega Chat",
    instructions: "fixture",
    model: provider.id,
    tools: tools.map(({ name }) => name),
  };
  const sessionRecord = await sessionStore.create({
    agent,
    input: { input: "", sessionId: "s", workspaceId: "p" },
    metadata: { chatSessionId: "s", projectId: "p" },
  });
  return createChatBackgroundRuntime({
    browserOriginPolicy: browserOriginPolicyFromConfig({}),
    app: createOmega({ providers: [provider], memory, tools }),
    provider,
    memory,
    tools,
    io: { stdout: { write: () => true } },
    isTty: false,
    json: false,
    sessionStore,
    sessionRecord,
    sessionId: "s",
    projectId: "p",
    workspaceRoot: process.cwd(),
    getAgentSpec: () => agent,
    getHistory: () => [],
    approvedCommandPrefixes: () => [],
    maxRetries: 0,
    sleep: async () => {},
    subagents: [RESEARCHER],
    onLaneNotice: (event) => {
      said.push(event);
    },
  });
}
const start = { agentId: "researcher", task: "inspect the fixture" };

describe("why a child ended", () => {
  it("knows a time limit by the error and its causes, not by its words", () => {
    expect(endReasonOf(timeout(), true)).toBe("timed_out");
    expect(endReasonOf(new Error("model failed", { cause: timeout() }), true)).toBe("timed_out");
    expect(endReasonOf(new Error("the user asked why it timed out"), true)).toBeUndefined();
    const circle = new Error("circle");
    circle.cause = circle;
    expect(endReasonOf(circle, true)).toBeUndefined();
  });

  it("knows a child that never asked its model", () => {
    expect(endReasonOf(new Error("no key"), false)).toBe("not_started");
    expect(endReasonOf(timeout(), false)).toBe("timed_out");
  });

  it("knows the words core stores for a time limit, and no others", () => {
    for (const words of [
      "Workflow node draft timed out after 500 ms.",
      "Workflow node a b made no progress for 20 ms.",
      "Member execution timed out after 1200000ms.",
    ])
      expect.soft(endReasonOfWords(words), words).toBe("timed_out");
    for (const words of [
      undefined,
      "",
      "the page says: Workflow node x timed out after 5 ms.",
      "it timed out",
    ])
      expect.soft(endReasonOfWords(words), String(words)).toBeUndefined();
  });

  it("reads only the codes it knows", () => {
    expect(CHILD_REASONS.map(childReasonOf)).toEqual([...CHILD_REASONS]);
    expect(childReasonOf("429 rate limit")).toBeUndefined();
    expect(childReasonOf(undefined)).toBeUndefined();
    expect(childStatusWords({ state: "failed", reason: "not_started" })).toBe(
      "failed before it began",
    );
    expect(childStatusWords({ state: "working" })).toBe("working");
  });
});

describe("a background lane", () => {
  it("that ran into a time limit says so, also after the chat was opened again", async () => {
    const fixture = await createLaneFixture({
      provider: new ScriptedProvider(
        Array.from({ length: 12 }, () => () => {
          throw timeout();
        }),
      ),
    });
    await fixture.runtime.startBackgroundTaskFromTool(start);
    await settle(fixture.runtime);
    expect(fixture.runtime.tasks[0]).toMatchObject({ status: "failed", endReason: "timed_out" });
    expect((await fixture.durableTasks())[0]).toMatchObject({
      status: "failed",
      endReason: "timed_out",
    });
    const again = await createLaneFixture({
      provider: new ScriptedProvider([reply("better")]),
      sessionStore: fixture.sessionStore,
      sessionRecord: await fixture.durable(),
    });
    expect(formatBackgroundTasks(again.runtime.tasks, false)).toContain(
      "failed, timed out [timed_out]",
    );
    await again.runtime.resumeBackgroundTask("bg-1", false);
    await settle(again.runtime);
    expect(again.runtime.tasks[0]).toMatchObject({ status: "done" });
    expect(again.runtime.tasks[0]).not.toHaveProperty("endReason");
  }, 30_000); // core asks some times more before it gives up

  it("that failed before it asked the model is told apart from one that failed at work", async () => {
    const before = await createLaneFixture({ provider: new ScriptedProvider([]) });
    const app = before.runtime;
    await app.startBackgroundTaskFromTool({
      ...start,
      isScriptPermissionApprovalRequired: () => true,
    });
    await settle(app);
    expect(app.tasks[0]).toMatchObject({ status: "failed", endReason: "not_started" });
    const later = await createLaneFixture({
      provider: new ScriptedProvider([
        callTool("call-1", "read_fixture"),
        fail("synthetic outage"),
      ]),
      tools: [readFixtureTool()],
    });
    await later.runtime.startBackgroundTaskFromTool(start);
    await settle(later.runtime);
    expect(later.runtime.tasks[0]?.status).toBe("failed");
    expect(later.runtime.tasks[0]).not.toHaveProperty("endReason");
  });
});

describe("a lane of which nothing is heard", () => {
  it("is stalled after the minute that the team board takes", () => {
    expect(LANE_STALLED_MS).toBe(QUIET_AFTER_MS);
  });

  it("is marked while its model does not answer, and said once", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const said: unknown[] = [];
    const provider = new ScriptedProvider([never]);
    const runtime = await watched(provider, said);
    await runtime.startBackgroundTaskFromTool(start);
    await until(() => provider.requests.length === 1);
    const lane = runtime.tasks[0]!;
    vi.advanceTimersByTime(50_000);
    expect(backgroundTaskAttention(lane).stalled).toBeUndefined();
    vi.advanceTimersByTime(30_000);
    expect(backgroundTaskAttention(lane).stalled?.words).toMatch(/^waits for the model, 1m 20s$/u);
    expect(said).toEqual([]);
    vi.advanceTimersByTime(20 * 60_000);
    expect(said).toEqual([
      { kind: "lane-settled", laneId: "bg-1", status: "stalled", task: "inspect the fixture" },
    ]);
    await runtime.cancelBackgroundTask("bg-1", false);
    expect(backgroundTaskAttention(lane).stalled).toBeUndefined();
  });

  it("is not stalled while one long step runs", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const said: unknown[] = [];
    let inTool = false;
    let end: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      end = resolve;
    });
    const runtime = await watched(
      new ScriptedProvider([callTool("call-1", "read_fixture"), reply("done")]),
      said,
      [
        readFixtureTool(() => {
          inTool = true;
          return held;
        }),
      ],
    );
    await runtime.startBackgroundTaskFromTool(start);
    await until(() => inTool);
    vi.advanceTimersByTime(20 * 60_000);
    expect(backgroundTaskAttention(runtime.tasks[0]!).stalled).toBeUndefined();
    expect(said).toEqual([]);
    end();
    await until(() => runtime.tasks[0]!.status === "done");
  });
});
