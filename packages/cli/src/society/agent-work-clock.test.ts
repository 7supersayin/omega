import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMockDecompositionProvider,
  OmegaRuntime,
  ProviderRegistry,
  runSociety,
  ToolRegistry,
  type AgentSpec,
  type ModelProvider,
  type SocietyCandidate,
  type ToolDefinition,
} from "@omega/core";
import {
  createToolCapableElasticMemberRunner,
  createToolCapableSocietyMemberRunner,
} from "./tool-member-runner.js";
import { runElasticSocietyChatTurn } from "./elastic-turn.js";
import { doingOf, endsIn, TeamBoardModel } from "../chat/tui/team-rows.js";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const CODE = { kind: "local", source: "agent-work-clock.test" } as const;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
  vi.setSystemTime(new Date("2026-12-28T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

async function advanceUntilSettled<T>(
  promise: Promise<T>,
  maxMs: number,
  stepMs = 10 * SECOND,
): Promise<T> {
  let settled = false;
  let value!: T;
  let err: unknown;
  let rejected = false;
  promise.then(
    (v) => {
      value = v;
      settled = true;
    },
    (e) => {
      err = e;
      rejected = true;
      settled = true;
    },
  );
  for (let elapsed = 0; elapsed < maxMs && !settled; elapsed += stepMs) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  if (!settled) throw new Error(`Promise did not settle within ${maxMs}ms of fake time`);
  if (rejected) throw err;
  return value;
}

function delayedAbortable<T>(
  ms: number,
  signal: AbortSignal | undefined,
  produce: () => T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" }));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(produce());
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function makeReadTool(durationMs: number, hangMatch?: string): ToolDefinition {
  return {
    name: "read_file",
    description: "Read a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
    annotations: { readOnly: true, risk: "low", provenance: CODE },
    execute: async (args, context) => {
      const path = String((args as { path?: unknown }).path ?? "");
      if (hangMatch !== undefined && (hangMatch === "*" || path.includes(hangMatch))) {
        return new Promise((_resolve, reject) => {
          const onAbort = () =>
            reject(
              context.signal?.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" }),
            );
          if (context.signal?.aborted) onAbort();
          else context.signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
      return await delayedAbortable(durationMs, context.signal, () => ({ content: `ok:${path}` }));
    },
  };
}

function makeMultiThinkProvider(opts: {
  readonly thinkMs: number;
  readonly answersPerAgent: number;
  readonly id?: string;
}): ModelProvider {
  let seq = 0;
  return {
    id: opts.id ?? "slow-thinker",
    supports: ["text"],
    generate: async (request) => {
      const turn = request.messages.filter((m) => m.role === "assistant").length + 1;
      const callSeq = ++seq;
      return await delayedAbortable(opts.thinkMs, request.signal, () => {
        if (turn < opts.answersPerAgent) {
          return {
            content: "",
            toolCalls: [
              {
                id: `tc-${callSeq}-${turn}`,
                name: "read_file",
                arguments: { path: `f-${turn}.ts` },
              },
            ],
          };
        }
        return { content: `done after ${turn} answers` };
      });
    },
  };
}

describe("W9: agent work clock pauses while model is thinking", () => {
  it("12 fixed-society agents each needing 3x8m model thinks succeed (12 of 12 done)", async () => {
    const provider = makeMultiThinkProvider({ thinkMs: 8 * MINUTE, answersPerAgent: 3 });
    const readTool = makeReadTool(1 * SECOND);
    const tools = new ToolRegistry();
    tools.register(readTool);
    const providers = new ProviderRegistry();
    providers.register(provider);
    const runtime = new OmegaRuntime({ providers, tools });
    const baseAgent: AgentSpec = {
      id: "omega-chat",
      name: "Omega Chat",
      instructions: "Complete your part.",
      model: provider.id,
      tools: ["read_file"],
    };
    const runner = createToolCapableSocietyMemberRunner({
      runtime,
      baseAgent,
      tools: [readTool],
      sessionId: "sess-12",
      workspaceId: "ws-12",
    });

    const subtasks = Array.from({ length: 12 }, (_, i) => ({
      id: `part-${i + 1}`,
      objective: `Build module ${i + 1}`,
      role: "explore",
      dependsOn: [],
      successCriterion: "module built",
    }));
    const candidates: SocietyCandidate[] = Array.from({ length: 12 }, (_, i) => ({
      id: `agent-${i + 1}`,
      name: `Agent ${i + 1}`,
      capabilities: "explore research build module",
    }));

    const result = await advanceUntilSettled(
      runSociety(
        "Build all 12 modules",
        candidates,
        { societyId: "team-12", tenantId: "t" },
        {
          roles: [{ name: "researcher", description: "explore research build", required: true }],
          decompositionProvider: createMockDecompositionProvider(subtasks),
          decompositionAuthority: "fixed",
          maxConcurrentSubtasks: 12,
          workerExecutor: runner,
          termination: {
            maxRounds: 10,
            maxMessages: 200,
            maxStallRounds: 3,
            perSubtaskMs: 20 * MINUTE,
            maxWallClockMs: 60 * MINUTE,
          },
        },
      ),
      40 * MINUTE,
    );

    expect(result.status).toBe("completed");
    expect(result.terminatedBy).toBeUndefined();
    const done = (result.subtaskExecution ?? []).filter((s) => s.state === "done");
    expect(done).toHaveLength(12);
  });

  it("a hung tool call (NOT a model think) still times out at 20m", async () => {
    const provider = makeMultiThinkProvider({ thinkMs: 1 * SECOND, answersPerAgent: 2 });
    const hungTool = makeReadTool(0, "*");
    const tools = new ToolRegistry();
    tools.register(hungTool);
    const providers = new ProviderRegistry();
    providers.register(provider);
    const runtime = new OmegaRuntime({ providers, tools });
    const baseAgent: AgentSpec = {
      id: "omega-chat",
      name: "Omega Chat",
      instructions: "Complete your part.",
      model: provider.id,
      tools: ["read_file"],
    };
    const runner = createToolCapableSocietyMemberRunner({
      runtime,
      baseAgent,
      tools: [hungTool],
      sessionId: "sess-hung",
      workspaceId: "ws-hung",
    });

    const began = Date.now();
    const result = await advanceUntilSettled(
      runSociety(
        "Run hung tool",
        [{ id: "a1", name: "A1", capabilities: "explore research" }],
        { societyId: "team-hung", tenantId: "t" },
        {
          roles: [{ name: "researcher", description: "explore research", required: true }],
          decompositionProvider: createMockDecompositionProvider([
            {
              id: "p1",
              objective: "Read file",
              role: "explore",
              dependsOn: [],
              successCriterion: "read",
            },
          ]),
          decompositionAuthority: "fixed",
          workerExecutor: runner,
          termination: {
            maxRounds: 10,
            maxMessages: 50,
            maxStallRounds: 3,
            perSubtaskMs: 20 * MINUTE,
            maxWallClockMs: 60 * MINUTE,
          },
        },
      ),
      30 * MINUTE,
    );

    const elapsed = Date.now() - began;
    expect(result.status).not.toBe("completed");
    expect(elapsed).toBeGreaterThanOrEqual(20 * MINUTE);
    expect(elapsed).toBeLessThan(25 * MINUTE);
  });

  it("hard 2-hour wall-clock ceiling (MAX_AGENT_WALL_CLOCK_MS) still stops an endlessly thinking agent", async () => {
    const provider = makeMultiThinkProvider({ thinkMs: 8 * MINUTE, answersPerAgent: 30 });
    const readTool = makeReadTool(1 * SECOND);
    const tools = new ToolRegistry();
    tools.register(readTool);
    const providers = new ProviderRegistry();
    providers.register(provider);
    const runtime = new OmegaRuntime({ providers, tools, maxTurns: 30 });
    const baseAgent: AgentSpec = {
      id: "omega-chat",
      name: "Omega Chat",
      instructions: "Complete your part.",
      model: provider.id,
      tools: ["read_file"],
    };
    const runner = createToolCapableSocietyMemberRunner({
      runtime,
      baseAgent,
      tools: [readTool],
      sessionId: "sess-ceiling",
      workspaceId: "ws-ceiling",
    });

    const began = Date.now();
    const result = await advanceUntilSettled(
      runSociety(
        "Think forever",
        [{ id: "a1", name: "A1", capabilities: "explore research" }],
        { societyId: "team-ceiling", tenantId: "t" },
        {
          roles: [{ name: "researcher", description: "explore research", required: true }],
          decompositionProvider: createMockDecompositionProvider([
            {
              id: "p1",
              objective: "Loop forever",
              role: "explore",
              dependsOn: [],
              successCriterion: "done",
            },
          ]),
          decompositionAuthority: "fixed",
          workerExecutor: runner,
          termination: {
            maxRounds: 10,
            maxMessages: 50,
            maxStallRounds: 3,
            perSubtaskMs: 20 * MINUTE,
            maxWallClockMs: 60 * MINUTE,
          },
        },
      ),
      3 * HOUR,
      30 * SECOND,
    );

    const elapsed = Date.now() - began;
    expect(result.status).not.toBe("completed");
    // Must survive past 20m (proving model thinks paused the 20m work clock) and trigger at 2h ceiling!
    expect(elapsed).toBeGreaterThanOrEqual(2 * HOUR);
    expect(elapsed).toBeLessThan(2 * HOUR + 5 * MINUTE);
  });

  it("team continues while at least one agent keeps making progress across waves past 60m", async () => {
    const subtasks = Array.from({ length: 5 }, (_, i) => ({
      id: `step-${i + 1}`,
      objective: `Stage ${i + 1}`,
      role: "explore",
      dependsOn: i === 0 ? [] : [`step-${i}`],
      successCriterion: "done",
    }));
    const result = await advanceUntilSettled(
      runSociety(
        "Five-stage pipeline",
        [{ id: "a1", name: "A1", capabilities: "explore research" }],
        { societyId: "team-progress", tenantId: "t" },
        {
          roles: [{ name: "researcher", description: "explore research", required: true }],
          decompositionProvider: createMockDecompositionProvider(subtasks),
          decompositionAuthority: "fixed",
          workerExecutor: async ({ subtaskId, signal }) =>
            await delayedAbortable(15 * MINUTE, signal, () => `done:${subtaskId}`),
          termination: {
            maxRounds: 10,
            maxMessages: 100,
            maxStallRounds: 3,
            perSubtaskMs: 20 * MINUTE,
            maxWallClockMs: 60 * MINUTE,
          },
        },
      ),
      90 * MINUTE,
      30 * SECOND,
    );

    expect(result.status).toBe("completed");
    expect(result.terminatedBy).toBeUndefined();
    expect((result.subtaskExecution ?? []).filter((s) => s.state === "done")).toHaveLength(5);
  });

  it("elastic team members pause work clock on 3x8m thinks and time out a single hung tool at 20m without killing siblings", async () => {
    let seq = 0;
    const provider: ModelProvider = {
      id: "elastic-model",
      supports: ["text"],
      generate: async (request) => {
        if (request.agent.id === "elastic-decomposer") {
          return { content: JSON.stringify(["part alpha", "part beta"]) };
        }
        if (request.agent.id === "elastic-joiner") {
          return { content: "Combined alpha and beta." };
        }
        const turn = request.messages.filter((m) => m.role === "assistant").length + 1;
        const callSeq = ++seq;
        return await delayedAbortable(8 * MINUTE, request.signal, () =>
          turn < 3
            ? {
                content: "",
                toolCalls: [
                  { id: `e-${callSeq}-${turn}`, name: "read_file", arguments: { path: "x.ts" } },
                ],
              }
            : { content: `elastic done after ${turn} turns` },
        );
      },
    };
    const readTool = makeReadTool(1 * SECOND);
    const tools = new ToolRegistry();
    tools.register(readTool);
    const providers = new ProviderRegistry();
    providers.register(provider);
    const runtime = new OmegaRuntime({ providers, tools });
    const baseAgent: AgentSpec = {
      id: "omega-chat",
      name: "Omega Chat",
      instructions: "Complete your part.",
      model: provider.id,
      tools: ["read_file"],
    };
    const memberRunner = createToolCapableElasticMemberRunner({
      runtime,
      baseAgent,
      tools: [readTool],
      sessionId: "sess-elastic",
      workspaceId: "ws-elastic",
    });

    const result = await advanceUntilSettled(
      runElasticSocietyChatTurn({
        text: "Do alpha and beta",
        provider,
        memberRunner,
        maxConcurrent: 2,
      }),
      40 * MINUTE,
    );

    expect(result.deliverable).toBe(true);
    expect(result.unfinished).toBeUndefined();

    // Now verify a single hung elastic member times out at 20m WITHOUT killing the 60m elastic team!
    let hungSeq = 0;
    const hungProvider: ModelProvider = {
      id: "elastic-hung-model",
      supports: ["text"],
      generate: async (request) => {
        if (request.agent.id === "elastic-decomposer") {
          return { content: JSON.stringify(["good-part", "hung-part"]) };
        }
        if (request.agent.id === "elastic-joiner") {
          return { content: "Joined good-part." };
        }
        const text = JSON.stringify(request.messages);
        const isHung = text.includes("hung-part");
        const turn = request.messages.filter((m) => m.role === "assistant").length + 1;
        const callSeq = ++hungSeq;
        if (isHung && turn === 1) {
          return {
            content: "",
            toolCalls: [
              { id: `h-${callSeq}`, name: "read_file", arguments: { path: "hang-here.ts" } },
            ],
          };
        }
        return { content: "good-part finished" };
      },
    };
    const mixedTool = makeReadTool(1 * SECOND, "hang-here");
    const tools2 = new ToolRegistry();
    tools2.register(mixedTool);
    const providers2 = new ProviderRegistry();
    providers2.register(hungProvider);
    const runtime2 = new OmegaRuntime({ providers: providers2, tools: tools2 });
    const runner2 = createToolCapableElasticMemberRunner({
      runtime: runtime2,
      baseAgent: { ...baseAgent, model: hungProvider.id },
      tools: [mixedTool],
      sessionId: "sess-elastic-hung",
      workspaceId: "ws-elastic-hung",
    });

    const beganHung = Date.now();
    let firstHungEndAt: number | undefined;
    const hungResult = await advanceUntilSettled(
      runElasticSocietyChatTurn({
        text: "Do good and hung",
        provider: hungProvider,
        memberRunner: runner2,
        maxConcurrent: 2,
        deadlineMs: 60 * MINUTE,
        onEvent: (event) => {
          if (event.kind === "agent.end" && !event.ok && firstHungEndAt === undefined) {
            firstHungEndAt = Date.now() - beganHung;
          }
        },
      }),
      65 * MINUTE,
      30 * SECOND,
    );
    // The hung member must time out on its OWN 20m work clock (not the 60m team deadline!) while good-part succeeds.
    expect(firstHungEndAt).toBeDefined();
    expect(firstHungEndAt!).toBeGreaterThanOrEqual(20 * MINUTE);
    expect(firstHungEndAt!).toBeLessThan(25 * MINUTE);
    expect(hungResult.text).toContain("good-part");
  });

  it("team-rows endsIn never shows an untrue countdown while a helper waits on the model", () => {
    const start = Date.now();
    const board = new TeamBoardModel("Build game", start);
    board.watch({
      kind: "forming",
      at: start,
      talk: true,
      helperLimitMs: 20 * MINUTE,
      teamLimitMs: 60 * MINUTE,
    });
    board.apply({
      protocol: "omega-society-tree-event/v0",
      runId: "r1",
      sequence: 1,
      timestamp: new Date(start).toISOString(),
      kind: "agent.task.delegated",
      nodeId: "n1",
      metadata: { memberId: "m1", subtaskId: "s1", objective: "Build physics.js" },
    });
    const [helper] = [...board.current()];
    expect(helper).toBeDefined();
    const of = { teamId: "n1", memberId: "m1", partId: "s1", task: "Build physics.js" };

    // Model request sent at start + 5s; after 1m 52s of waiting, board must NOT show "ends in 18m 00s"!
    board.watch({ kind: "asks", at: start + 5 * SECOND, of, is: "sent" });
    expect(endsIn(helper!, start + 117 * SECOND)).toBeUndefined();
    expect(doingOf(board, helper!, start + 117 * SECOND)).not.toContain("ends in");

    // Model finishes after 8 minutes of thinking; work clock stood still for those 8 minutes.
    board.watch({ kind: "asks", at: start + 5 * SECOND + 8 * MINUTE, of, is: "over" });
    // After 11 minutes of active tool work (wall = 19m 05s), ~9m of active 20m limit remain (not 55s!).
    const checkAt = start + 5 * SECOND + 8 * MINUTE + 11 * MINUTE;
    const remaining = endsIn(helper!, checkAt);
    expect(remaining).toBeDefined();
    expect(remaining!).toBeGreaterThan(8 * MINUTE);
    expect(remaining!).toBeLessThanOrEqual(9 * MINUTE);
  });
});
