import { describe, expect, it, vi } from "vitest";
import {
  createMockDecompositionProvider,
  markModelTransportFinal,
  ModelStreamStalledError,
  runSocietyTree,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  type AgentSpec,
  type Message,
  type ModelProvider,
  type RunInput,
  type RunOutput,
  type ToolDefinition,
} from "@omega/core";
import {
  createToolCapableElasticMemberRunner,
  createToolCapableSocietyMemberRunner,
  type ToolCapableMemberRuntime,
} from "./tool-member-runner.js";
import { SocietySpendBudgetError } from "./society-usage-ledger.js";
import { createTurnToolCallBudget } from "../chat/turn-tool-call-budget.js";
import { doingOf, TeamBoardModel } from "../chat/tui/team-rows.js";
import type { TeamWatchEvent } from "./member-watch.js";
import { runElasticSocietyChatTurn } from "./elastic-turn.js";

const CODE = { kind: "local", source: "member-second-try.test" } as const;

const baseAgent: AgentSpec = {
  id: "omega-chat",
  name: "Omega Chat",
  instructions: "Complete your part.",
  model: "fixture",
  tools: ["read_file"],
};

function makeReadTool(): ToolDefinition {
  return {
    name: "read_file",
    description: "Read a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
    annotations: { readOnly: true, risk: "low", provenance: CODE },
    execute: async (args) => ({
      content: `contents of ${String((args as { path?: unknown }).path ?? "")}`,
    }),
  };
}

function fixedInput(signal?: AbortSignal) {
  return {
    societyId: "soc-1",
    subtaskId: "part-1",
    assignee: "agent-1",
    objective: "Audit physics.js",
    meshInbox: "",
    context: {
      societyId: "soc-1",
      subtaskId: "part-1",
      memberId: "agent-1",
      subtask: {
        id: "part-1",
        role: "engineer",
        objective: "Audit physics.js",
        successCriterion: "Audit completed",
        dependsOn: [],
      },
      dependencyContext: "",
      recalledMemory: "",
      adoptedCapabilities: "",
      peers: [],
      askPeer: async () => {
        throw new Error("no peers");
      },
    },
    ...(signal !== undefined ? { signal } : {}),
  };
}

function elasticInput(signal?: AbortSignal) {
  return {
    question: "Build game",
    unit: { id: "u1", subtask: "Build physics.js" },
    memberId: "elastic-1-0",
    ...(signal !== undefined ? { signal } : {}),
  };
}

describe("automatic second try for a failed agent", () => {
  it("fixed runner retries ONCE on recoverable error, passes committed history, counts into budget, and updates board tries=2", async () => {
    const readTool = makeReadTool();
    const seenInputs: RunInput[] = [];
    let attempt = 0;
    const provider: ModelProvider = {
      id: "fixture",
      supports: ["text"],
      generate: async (request) => {
        const hasToolResult = request.messages.some((m) => m.role === "tool");
        if (!hasToolResult) {
          return {
            content: "",
            toolCalls: [{ id: "tc-1", name: "read_file", arguments: { path: "physics.js" } }],
            usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
          };
        }
        attempt += 1;
        if (attempt === 1) {
          throw new Error("temporary connection reset mid-run");
        }
        // Try 2 must already see the prior tool result in its conversation history without re-reading!
        const sawPrior = request.messages.some(
          (m) => m.role === "tool" && String(m.content).includes("contents of physics.js"),
        );
        return {
          content: sawPrior ? "finished with prior findings" : "lost prior findings",
          usage: { inputTokens: 150, outputTokens: 30, totalTokens: 180 },
        };
      },
    };
    const tools = new ToolRegistry();
    tools.register(readTool);
    const providers = new ProviderRegistry();
    providers.register(provider);
    const realRuntime = new OmegaRuntime({ providers, tools });
    const runtime: ToolCapableMemberRuntime = {
      tools,
      run: async (agent, input, options) => {
        seenInputs.push(input);
        return await realRuntime.run(agent, input, options);
      },
    };

    const budget = createTurnToolCallBudget(5);
    const usageCalls: number[] = [];
    const board = new TeamBoardModel("Build game", 1_000);
    const watchEvents: TeamWatchEvent[] = [];
    board.watch({ kind: "forming", at: 1_000, talk: true });
    board.apply({
      protocol: "omega-society-tree-event/v0",
      runId: "r1",
      sequence: 1,
      timestamp: new Date(1_000).toISOString(),
      kind: "agent.task.delegated",
      nodeId: "soc-1",
      metadata: { memberId: "agent-1", subtaskId: "part-1", objective: "Audit physics.js" },
    });

    const runner = createToolCapableSocietyMemberRunner({
      runtime,
      baseAgent,
      tools: [readTool],
      sessionId: "sess-retry",
      workspaceId: "ws-retry",
      toolCallBudget: budget,
      watch: (event) => {
        watchEvents.push(event);
        board.watch(event);
      },
    });

    const text = await runner({
      ...fixedInput(),
      onUsage: (u) => {
        if (u?.totalTokens !== undefined) usageCalls.push(u.totalTokens);
      },
    });

    expect(text).toBe("finished with prior findings");
    expect(seenInputs).toHaveLength(2);
    expect(seenInputs[1]?.history?.some((m) => m.role === "tool")).toBe(true);
    expect(seenInputs[1]?.history?.some((m) => m.role === "system")).toBe(false);
    // Budget shared across both tries (1 tool call spent in try 1 -> 4 remaining out of 5).
    expect(budget.claim(0).remaining).toBe(4);
    expect(usageCalls.length).toBeGreaterThanOrEqual(2);
    // Board shows tries === 2 ("second try")!
    const [helper] = [...board.current()];
    expect(helper?.tries).toBe(2);
    expect(doingOf(board, helper!, 2_000)).toContain("second try");
  });

  it("elastic runner retries ONCE on recoverable error with preserved history and increments tries on board", async () => {
    const readTool = makeReadTool();
    const seenInputs: RunInput[] = [];
    let calls = 0;
    const runtime: ToolCapableMemberRuntime = {
      run: async (_agent, input, options): Promise<RunOutput> => {
        seenInputs.push(input);
        calls += 1;
        if (calls === 1) {
          const committed: Message[] = [
            { role: "system", content: "sys" },
            { role: "user", content: String(input.input) },
            { role: "assistant", content: "found physics.js" },
          ];
          await options?.onTurnCommitted?.({ index: 0, messages: committed });
          throw Object.assign(new Error("503 Service Unavailable"), { status: 503 });
        }
        return {
          content: "recovered elastic result",
          messages: [],
          toolResults: [],
          turns: 1,
        } as unknown as RunOutput;
      },
    };

    const board = new TeamBoardModel("Build game", 1_000);
    board.watch({ kind: "forming", at: 1_000, talk: false });
    board.apply({
      protocol: "omega-society-tree-event/v0",
      runId: "er1",
      sequence: 1,
      timestamp: new Date(1_000).toISOString(),
      kind: "agent.task.delegated",
      nodeId: "elastic-root",
      metadata: { memberId: "elastic-1-0", objective: "Build physics.js" },
    });

    const runner = createToolCapableElasticMemberRunner({
      runtime,
      baseAgent,
      tools: [readTool],
      sessionId: "sess-el-retry",
      workspaceId: "ws-el-retry",
      runId: "er1",
      watch: (event) => board.watch(event),
    });

    const out = await runner(elasticInput());
    expect(typeof out === "string" ? out : out.text).toBe("recovered elastic result");
    expect(seenInputs).toHaveLength(2);
    expect(
      seenInputs[1]?.history?.some((m) => String(m.content).includes("found physics.js")),
    ).toBe(true);
    expect(seenInputs[1]?.history?.some((m) => m.role === "system")).toBe(false);
    const [helper] = [...board.current()];
    expect(helper?.tries).toBe(2);
  });

  it("never retries more than once even if try 2 also fails with a recoverable error", async () => {
    const run = vi.fn(async () => {
      throw Object.assign(new Error("503 Service Unavailable"), { status: 503 });
    });
    const runner = createToolCapableSocietyMemberRunner({
      runtime: { run },
      baseAgent,
      tools: [makeReadTool()],
      sessionId: "s",
      workspaceId: "w",
    });
    await expect(runner(fixedInput())).rejects.toThrow("503");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does NOT retry on Stop/abort, budget exhaustion, rate/plan limit, replay veto, or already-retried model stall (attempts >= 2)", async () => {
    const cases: Array<[string, () => Error, AbortController?]> = [
      [
        "Stop/AbortError",
        () => Object.assign(new Error("aborted by user"), { name: "AbortError" }),
      ],
      ["Spend budget", () => new SocietySpendBudgetError("session spend budget")],
      ["Rate limit 429", () => Object.assign(new Error("429 Too Many Requests"), { status: 429 })],
      [
        "Plan/quota limit",
        () => new Error("You have reached your plan limit / insufficient_quota"),
      ],
      ["Auth 401", () => Object.assign(new Error("401 Unauthorized"), { status: 401 })],
      [
        "Double model stall (attempts=2)",
        () =>
          markModelTransportFinal(
            new ModelStreamStalledError({
              phase: "first-byte",
              afterMs: 540_000,
              providerId: "p",
              attempts: 2,
            }),
          ),
      ],
      [
        "Replay veto (replaySafe: false)",
        () => Object.assign(new Error("connection reset"), { replaySafe: false }),
      ],
      [
        "Replay veto (transportFinal without retries spent)",
        () => markModelTransportFinal(new Error("connection reset"), false),
      ],
    ];

    for (const [label, makeError] of cases) {
      const fixedRun = vi.fn(async () => {
        throw makeError();
      });
      const fixedRunner = createToolCapableSocietyMemberRunner({
        runtime: { run: fixedRun },
        baseAgent,
        tools: [makeReadTool()],
        sessionId: "s",
        workspaceId: "w",
      });
      await expect(fixedRunner(fixedInput()), `fixed: ${label}`).rejects.toThrow();
      expect(fixedRun, `fixed: ${label}`).toHaveBeenCalledTimes(1);

      const elasticRun = vi.fn(async () => {
        throw makeError();
      });
      const elasticRunner = createToolCapableElasticMemberRunner({
        runtime: { run: elasticRun },
        baseAgent,
        tools: [makeReadTool()],
        sessionId: "s",
        workspaceId: "w",
      });
      await expect(elasticRunner(elasticInput()), `elastic: ${label}`).rejects.toThrow();
      expect(elasticRun, `elastic: ${label}`).toHaveBeenCalledTimes(1);
    }

    // Aborted signal before error
    const ac = new AbortController();
    const abortRun = vi.fn(async () => {
      ac.abort(new Error("stopped"));
      throw new Error("connection lost");
    });
    const abortRunner = createToolCapableSocietyMemberRunner({
      runtime: { run: abortRun },
      baseAgent,
      tools: [makeReadTool()],
      sessionId: "s",
      workspaceId: "w",
    });
    await expect(abortRunner(fixedInput(ac.signal))).rejects.toThrow();
    expect(abortRun).toHaveBeenCalledTimes(1);

    // Exhausted tool-call budget (0 remaining)
    const emptyBudget = createTurnToolCallBudget(1);
    emptyBudget.claim(1);
    const budgetRun = vi.fn(async () => {
      throw new Error("temporary failure");
    });
    const budgetRunner = createToolCapableSocietyMemberRunner({
      runtime: { run: budgetRun },
      baseAgent,
      tools: [makeReadTool()],
      sessionId: "s",
      workspaceId: "w",
      toolCallBudget: emptyBudget,
    });
    await expect(budgetRunner(fixedInput())).rejects.toThrow();
    expect(budgetRun).toHaveBeenCalledTimes(1);
  });

  it("N3: fixed society tree does NOT grow a helper sub-society when all subtasks fail from Model stream stalled", async () => {
    let workerCalls = 0;
    const result = await runSocietyTree(
      {
        goal: "Build game physics",
        successCriteria: ["physics ready"],
        budget: { steps: 5, depthRemaining: 2 },
        authorityScope: ["code"],
      },
      [
        { id: "m1", name: "M1", capabilities: "code" },
        { id: "m2", name: "M2", capabilities: "review" },
      ],
      { quorum: 1 },
      {
        runtimeOptions: {
          decompositionProvider: createMockDecompositionProvider([
            {
              id: "st-1",
              objective: "Build physics.js",
              role: "engineer",
              successCriterion: "physics ready",
              dependsOn: [],
            },
          ]),
          workerExecutor: async () => {
            workerCalls += 1;
            throw markModelTransportFinal(
              new ModelStreamStalledError({
                phase: "first-byte",
                afterMs: 540_000,
                providerId: "dead-service",
                attempts: 2,
              }),
            );
          },
        },
      },
    );
    expect(result.metrics.totalNodes).toBe(1);
    expect(workerCalls).toBe(1);
  });

  it("N3: elastic society turn does NOT launch extra rounds when failed units all stalled", async () => {
    let workerCalls = 0;
    const provider: ModelProvider = {
      id: "elastic-plan-provider",
      supports: ["text"],
      generate: async () => ({
        content: JSON.stringify({ units: [{ id: "u1", subtask: "Build physics.js" }] }),
        usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
      }),
    };
    const result = await runElasticSocietyChatTurn({
      text: "Build game physics",
      provider,
      memberRunner: async () => {
        workerCalls += 1;
        throw markModelTransportFinal(
          new ModelStreamStalledError({
            phase: "first-byte",
            afterMs: 540_000,
            providerId: "dead-service",
            attempts: 2,
          }),
        );
      },
    });
    expect(workerCalls).toBe(1);
    expect(result.text.length).toBeGreaterThan(0);
  });

  it("Q5: continues with finished committed steps even when error carries replaySafe: false (while still blocking without kept steps)", async () => {
    const seenInputs: RunInput[] = [];
    let calls = 0;
    const runner = createToolCapableSocietyMemberRunner({
      runtime: {
        run: async (_agent, input, options) => {
          seenInputs.push(input);
          calls += 1;
          if (calls === 1) {
            await options?.onTurnCommitted?.({
              index: 0,
              messages: [
                { role: "system", content: "sys" },
                { role: "user", content: "Audit physics.js" },
                { role: "assistant", content: "checked physics.js" },
              ],
            });
            throw Object.assign(new Error("connection dropped after committed turn"), {
              replaySafe: false,
            });
          }
          return {
            content: "continued cleanly after replaySafe:false",
            messages: [],
            toolResults: [],
            turns: 1,
            usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
          } as unknown as RunOutput;
        },
      },
      baseAgent,
      tools: [makeReadTool()],
      sessionId: "s",
      workspaceId: "w",
    });
    const out = await runner(fixedInput());
    expect(out).toBe("continued cleanly after replaySafe:false");
    expect(calls).toBe(2);
    expect(
      seenInputs[1]?.history?.some((m) => String(m.content).includes("checked physics.js")),
    ).toBe(true);
  });
});
