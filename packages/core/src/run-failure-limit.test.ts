/** A run that ends at a limit says which one in `failureLimit`. A set-up that cannot be budgeted has the same code and names none. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyHandoffRouteLimits } from "./handoff-route-budget.js";
import { createAgentLoopExecutor } from "./harness-os/managed/agent-loop/executor.js";
import type { ManagedRuntimeObservation } from "./harness-os/managed/agent-loop/observations.js";
import { ManagedAgentError } from "./harness-os/managed/errors.js";
import { createCommandPlanExecutor } from "./harness-os/managed/executor.js";
import { createManagedAgentSpec } from "./harness-os/managed/spec.js";
import type {
  ManagedBudgetLimit,
  ManagedTaskExecutionContext,
} from "./harness-os/managed/types.js";
import { runFailureLimit } from "./index.js";
import { ProviderRegistry } from "./models.js";
import { failureLimitField } from "./run-failure-limit.js";
import { OmegaRunLimitExceededError } from "./runtime-middleware.js";
import { OmegaRuntime, type OmegaRuntimeOptions, type OmegaRuntimeRunOptions } from "./runtime.js";
import { OmegaSpendBudgetExceededError } from "./spend-budget.js";
import { defineTool, ToolRegistry } from "./tools.js";
import { InMemoryTraceSink } from "./tracing.js";
import type { ModelProvider, ModelResponse } from "./types.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const usage = { inputTokens: 40, outputTokens: 10, totalTokens: 50 };
const PRICE = { inputPerMillionUsd: 1, outputPerMillionUsd: 4 };
const look = defineTool({
  name: "look",
  description: "Looks.",
  inputSchema: { type: "object", properties: { at: { type: "string" } } },
  execute: async () => ({ seen: "nothing" }),
});
const calls: ModelResponse = {
  content: "",
  toolCalls: [{ id: "c", name: "look", arguments: { at: "x" } }],
  usage,
};
const cut: ModelResponse = { ...calls, raw: { finishReason: "length" } };

/** A paid provider that can be held to a budget and always gives the same reply. */
const provider = (reply: ModelResponse, over: Partial<ModelProvider> = {}): ModelProvider => ({
  id: "scripted",
  supports: ["text"],
  honorsMaxOutputTokens: true,
  billing: "paid",
  hardBudget: { estimateInputTokens: () => 40 },
  generate: async () => reply,
  ...over,
});

function context(budget?: ManagedBudgetLimit, input?: object): ManagedTaskExecutionContext {
  const rootDir = mkdtempSync(path.join(tmpdir(), "omega-failure-limit-"));
  roots.push(rootDir);
  const now = new Date().toISOString();
  const spec = createManagedAgentSpec({
    id: "worker",
    name: "Worker",
    purpose: "Fixture.",
    accountId: "account",
    memoryScope: {
      protocol: "omega-memory-scope-ref/v0",
      id: "scope",
      scope: "process",
      agentId: "worker",
    },
    sandboxPolicy: { kind: "local" },
    approvalPolicy: { riskyActions: "deny" },
    ...(budget !== undefined ? { budget: { perTask: budget } } : {}),
  });
  let memory = 0;
  return {
    task: {
      protocol: "omega-agent-task/v0",
      id: "task",
      agentId: "worker",
      ownerAccountId: "account",
      title: "Task",
      status: "running",
      input: input ?? { kind: "agent-goal", goal: "Do the thing." },
      lineage: {
        protocol: "omega-managed-task-lineage/v0",
        treeId: "tree",
        rootTaskId: "task",
        nodeId: "root",
        kind: "root",
        depth: 0,
        childOrdinal: 0,
        path: ["root"],
      },
      cursor: 0,
      createdAt: now,
      updatedAt: now,
      stepResults: [],
      spend: { costUsd: 0, tokens: 0 },
    },
    spec,
    deployment: { processId: "process", version: spec.version },
    workspace: { id: "workspace", rootDir, providerId: "local-fixture", createdAt: now },
    sandbox: {
      kind: "local",
      supportsHostWorkspaceFilesystem: true,
      collectArtifacts: async () => [],
    },
    appendMemory: () => ({ id: `memory-${++memory}` }),
    recallMemory: async () => ({
      protocol: "omega-memory-pack/v0",
      packedAt: now,
      tokenBudget: 1024,
      tokensUsed: 0,
      items: [],
      dropped: [],
    }),
    commitStep: async () => undefined,
    recordModelAttempt: async () => "created",
    recordModelUsage: async () => "created",
    reserveModelSpend: async () => "created",
    settleModelSpend: async () => "created",
  } as unknown as ManagedTaskExecutionContext;
}

type LoopOptions = Partial<Parameters<typeof createAgentLoopExecutor>[0]>;
/** Runs a managed task to its end: the result, and the event an operator sees. */
async function managed(model: ModelProvider, budget?: ManagedBudgetLimit, more: LoopOptions = {}) {
  const events: ManagedRuntimeObservation[] = [];
  const outcome = await createAgentLoopExecutor({
    provider: model,
    buildTools: () => [look],
    modelPriceTable: { scripted: PRICE },
    observations: { sink: { record: (event) => void events.push(event) } },
    ...more,
  }).executeTask(context(budget));
  if (outcome.kind !== "failed") throw new Error(`Expected a failed run, got ${outcome.kind}.`);
  const failed = events.find(
    ({ kind, data }) =>
      kind === "run.failed" && data.protocol === "omega-managed-terminal-failure/v1",
  );
  // The stored record is this result as JSON.
  const { failureCode, failureReason, failureLimit } = JSON.parse(JSON.stringify(outcome.result));
  expect(failed?.data.failureLimit).toEqual(failureLimit);
  return { failureCode, failureReason, failureLimit };
}
const ROOM = { maxTokens: 1_000_000, maxCostUsd: 100, maxWallMs: 60_000 };

describe("a managed run", () => {
  it.each<[string, ManagedBudgetLimit, object]>([
    ["tokens", { ...ROOM, maxTokens: 300 }, { dimension: "tokens", limit: 300 }],
    ["cost", { ...ROOM, maxCostUsd: 0.00035 }, { dimension: "usd", limit: 0.00035 }],
  ])("names its limit of %s", async (_what, budget, failureLimit) => {
    expect(await managed(provider(calls), budget)).toMatchObject({
      failureCode: "budget_exceeded",
      failureLimit,
    });
  });

  it("names its time in milliseconds", async () => {
    const slow = provider(calls, {
      generate: (request) =>
        new Promise((_done, stop) => {
          const end = () => stop(request.signal!.reason);
          if (request.signal?.aborted) end();
          else request.signal?.addEventListener("abort", end, { once: true });
        }),
    });
    expect(await managed(slow, { ...ROOM, maxWallMs: 150 })).toEqual({
      failureCode: "budget_exceeded",
      failureReason: "Task exceeded perTask.maxWallMs (150 ms).",
      failureLimit: { dimension: "time", limit: 150 },
    });
  });

  it("names the tokens it may use without a reservation", async () => {
    expect(
      await managed(provider(calls), undefined, { maxUnreservedTaskTokens: 60 }),
    ).toMatchObject({
      failureCode: "budget_exceeded",
      failureLimit: { dimension: "tokens", limit: 60 },
    });
  });

  it("names its turns when the last one brought no answer", async () => {
    expect(await managed(provider({ ...calls }), undefined, { maxTurns: 2 })).toMatchObject({
      failureCode: "executor_failed",
      failureLimit: { dimension: "turns", limit: 2 },
    });
  });

  it("says that its replies were cut again and again, with the code it always had", async () => {
    const { failureCode, failureReason, failureLimit } = await managed(provider(cut));
    expect(failureCode).toBe("executor_failed");
    expect(failureReason).toContain("reached its output limit 3 times in a row");
    expect(failureLimit).toEqual({ dimension: "output_limit_repeated", limit: 3 });
  });

  it.each<[string, () => ReturnType<typeof managed>, string]>([
    [
      "a provider that cannot be held to a budget",
      () => managed(provider(calls, { honorsMaxOutputTokens: false }), ROOM),
      "budget_exceeded",
    ],
    [
      "a model without a price",
      () => managed(provider(calls), ROOM, { modelPriceTable: {} }),
      "budget_exceeded",
    ],
    [
      "a reply longer than the call allowed",
      () => {
        const long = { inputTokens: 40, outputTokens: 900_000, totalTokens: 900_040 };
        return managed(provider({ content: "x", usage: long }), ROOM);
      },
      "budget_exceeded",
    ],
    [
      "any other fault",
      () =>
        managed(
          provider(calls, {
            generate: async () => {
              throw new Error("Token limit reached (5 of 5 used).");
            },
          }),
        ),
      "executor_failed",
    ],
  ])("names none for %s", async (_what, run, code) => {
    const { failureCode, failureLimit } = await run();
    expect([failureCode, failureLimit]).toEqual([code, undefined]);
  });

  it("keeps the field in an event that is too long to be kept whole", async () => {
    const events: ManagedRuntimeObservation[] = [];
    await createAgentLoopExecutor({
      provider: provider(calls),
      buildTools: () => [look],
      modelPriceTable: { scripted: PRICE },
      observations: { sink: { record: (event) => void events.push(event) }, maxDataBytes: 200 },
    }).executeTask(context({ ...ROOM, maxTokens: 300 }));
    const failed = events.find(({ kind, data }) => kind === "run.failed" && "failureKind" in data);
    expect(failed).toMatchObject({
      truncated: true,
      data: { failureLimit: { dimension: "tokens", limit: 300 } },
    });
  });

  it("of commands names the limit that the next command would pass", async () => {
    const plan = (step: object) => ({
      kind: "command-plan",
      steps: [{ command: "true", ...step }],
    });
    const run = async (step: object) => {
      const outcome = await createCommandPlanExecutor().executeTask(
        context({ maxTokens: 10, maxCostUsd: 1 }, plan(step)),
      );
      return outcome.kind === "failed" ? outcome.result : outcome;
    };
    expect(await run({ tokens: 11 })).toMatchObject({
      failureCode: "budget_exceeded",
      failureReason: "per-task budget exceeded at step 0",
      failureLimit: { dimension: "tokens", limit: 10 },
    });
    expect(await run({ costUsd: 2 })).toMatchObject({
      failureLimit: { dimension: "usd", limit: 1 },
    });
  });
});

describe("a run of one's own", () => {
  async function failed(model: ModelProvider, options: Partial<OmegaRuntimeOptions>, run = {}) {
    const trace = new InMemoryTraceSink();
    const [providers, tools] = [new ProviderRegistry(), new ToolRegistry()];
    providers.register(model);
    tools.register(look);
    const runtime = new OmegaRuntime({ providers, tools, trace, ...options });
    const agent = {
      id: "a",
      name: "A",
      instructions: "Look.",
      model: "scripted",
      tools: ["look"],
      sandbox: { mode: "none" as const },
    };
    const error = await runtime.run(agent, { input: "Look." }, run).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    const event = trace.events.find(({ kind }) => kind === "run.failed");
    expect(event?.data.failureLimit).toEqual(runFailureLimit(error));
    return runFailureLimit(error);
  }

  it("has the limit in its error and in its last event", async () => {
    const priceTable = { scripted: PRICE };
    const budget = (spendBudget: object) => failed(provider(calls), { spendBudget });
    expect(await budget({ maxRunTokens: 300, priceTable })).toEqual({
      dimension: "tokens",
      limit: 300,
    });
    expect(await budget({ maxRunUsd: 0.00035, priceTable })).toEqual({
      dimension: "usd",
      limit: 0.00035,
    });
    expect(await failed(provider(calls), { maxModelCalls: 2 })).toEqual({
      dimension: "model_calls",
      limit: 2,
    });
    expect(await failed(provider(calls), { toolCallLimits: { look: 1 } })).toEqual({
      dimension: "tool_calls",
      limit: 1,
    });
    expect(await failed(provider(cut), {})).toEqual({
      dimension: "output_limit_repeated",
      limit: 3,
    });
    // The budget cannot be checked: no limit is reached.
    expect(await budget({ maxRunUsd: 1, priceTable: {} })).toBeUndefined();
  });

  it("names the budget of a handoff", async () => {
    const { onModelResponse } = applyHandoffRouteLimits<OmegaRuntimeRunOptions>(
      {},
      { maxCostUsd: 0.00005 },
      { m: PRICE },
    );
    const error = await Promise.resolve()
      .then(() =>
        onModelResponse!({ content: "", usage } as never, { model: "m", turn: 0 } as never),
      )
      .catch((thrown: unknown) => thrown);
    expect(runFailureLimit(error)).toEqual({ dimension: "usd", limit: 0.00005 });
  });
});

describe("runFailureLimit", () => {
  it("does not take the fields of a budget's refusal for a limit that is reached", () => {
    const refusal = { status: "block", dimension: "tokens", limit: 5, projected: 6 } as const;
    expect(runFailureLimit(new OmegaSpendBudgetExceededError(refusal))).toBeUndefined();
    expect(
      runFailureLimit(new ManagedAgentError("budget_exceeded", "x", { a: 1 })),
    ).toBeUndefined();
    for (const other of [undefined, "Token limit reached", new Error("budget_exceeded"), {}])
      expect(runFailureLimit(other)).toBeUndefined();
  });

  it("names the turns of a run that may not go past them", () => {
    const error = { code: "OMEGA_TURN_LIMIT", limit: 4, attempted: 5, turn: 4 } as const;
    expect(runFailureLimit(new OmegaRunLimitExceededError(error))).toEqual({
      dimension: "turns",
      limit: 4,
    });
  });

  it("never throws where it adds the field to an event", () => {
    const hostile = new OmegaRunLimitExceededError({
      code: "OMEGA_TURN_LIMIT",
      limit: 4,
      attempted: 5,
      turn: 4,
    });
    Object.defineProperty(hostile, "limit", {
      get() {
        throw new Error("no");
      },
    });
    expect(failureLimitField(hostile)).toEqual({});
  });
});
