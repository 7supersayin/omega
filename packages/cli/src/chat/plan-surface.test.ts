import { OmegaRuntime, ProviderRegistry, ToolRegistry, type Message, type RunOutput, type ToolApprovalDecision } from "@omega/core";
import { describe, expect, it } from "vitest";
import { approvalDeclineReason } from "./approval-decline-copy.js";
import { createPlanSlashCommand } from "./plan-surface.js";
import type { ChatWorkflowTurnReceipt } from "./workflow-turn-receipt.js";
import type { ChatPlanStepConfirm } from "../chat-plan.js";

function capture(): { readonly stdout: { write(value: string): boolean }; readonly text: () => string } {
  const buffer: string[] = [];
  return {
    stdout: {
      write(value: string): boolean {
        buffer.push(value);
        return true;
      }
    },
    text: () => buffer.join("")
  };
}

function createHarness(input: {
  readonly globalJson?: boolean;
  readonly workflowReceipt?: ChatWorkflowTurnReceipt;
  readonly planText?: string;
  readonly stepToolResults?: (stepTurn: number) => RunOutput["toolResults"];
  /** Why the turn of a step was stopped before it finished. */
  readonly stepStopped?: (stepTurn: number) => string | undefined;
} = {}): {
  readonly out: ReturnType<typeof capture>;
  readonly prompts: readonly string[];
  readonly confirmations: readonly ChatPlanStepConfirm[];
  readonly persisted: readonly Message[][];
  readonly run: (line: string) => Promise<void>;
} {
  const out = capture();
  const history: Message[] = [];
  const prompts: string[] = [];
  const confirmations: ChatPlanStepConfirm[] = [];
  const persisted: Message[][] = [];
  const command = createPlanSlashCommand({
    io: { stdout: out.stdout },
    json: input.globalJson ?? false,
    getHistory: () => history,
    runModel: async (modelInput) => {
      prompts.push(modelInput);
      const isStep = modelInput.includes("Execute ONLY this step");
      const stopped = isStep ? input.stepStopped?.(prompts.length - 1) : undefined;
      const output = runOutput({
        id: `run-${prompts.length}`,
        content: isStep ? `completed ${prompts.length}` : input.planText ?? planText(),
        ...(isStep && input.stepToolResults !== undefined ? { toolResults: input.stepToolResults(prompts.length - 1) } : {})
      });
      return stopped === undefined ? output : { ...output, noProgress: { message: stopped } };
    },
    confirmStep: async (request) => {
      confirmations.push(request);
      return "approved";
    },
    persistTranscript: async (nextHistory) => {
      persisted.push([...nextHistory]);
    },
    ...(input.workflowReceipt !== undefined ? { getLastWorkflowReceipt: () => input.workflowReceipt } : {})
  });
  return {
    out,
    prompts,
    confirmations,
    persisted,
    run: async (line: string) => {
      await command.run(line, {});
    }
  };
}

function runOutput(input: { readonly id: string; readonly content: string; readonly toolResults?: RunOutput["toolResults"] }): RunOutput {
  return {
    id: input.id,
    agentId: "omega-chat",
    sessionId: "session-plan",
    content: input.content,
    messages: [],
    toolResults: input.toolResults ?? [],
    learningItems: [],
    memoriesWritten: [],
    traceId: `trace-${input.id}`
  };
}

function jsonLines(output: string): unknown[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as unknown);
}

describe("plan slash surface", () => {
  it("leaves the goal once in the notes as it was typed, and no prompt made from it", async () => {
    const typed: (string | undefined)[] = [];
    const command = createPlanSlashCommand({
      io: { stdout: capture().stdout },
      json: false,
      getHistory: () => [],
      runModel: async (prompt, _history, notes) => {
        typed.push(notes?.typedInput);
        return runOutput({ id: `run-${typed.length}`, content: prompt.includes("Execute ONLY this step") ? "did it" : planText() });
      },
      confirmStep: async () => "approved",
      persistTranscript: async () => undefined
    });
    await command.run("/plan wire three lane breakdown", {});
    expect(typed).toEqual(["wire three lane breakdown", "", ""]);
    await command.run("/plan wire it again --draft", {});
    expect(typed.at(-1)).toBe("wire it again");
  });

  it("threads workflow cockpit evidence through plan prompts, JSON receipts, gated steps, and persistence", async () => {
    const h = createHarness({ workflowReceipt: planWorkflowReceipt() });

    await h.run("/plan --json wire three lane breakdown");

    expect(h.prompts[0]).toContain("GOAL: wire three lane breakdown");
    expect(h.prompts[0]).toContain("Current Omega workflow evidence:");
    expect(h.prompts[0]).toContain("needs setup: next action Inspect /plan --json before claiming plan distribution readiness.");
    expect(h.prompts.filter((prompt) => prompt.includes("Execute ONLY this step"))).toHaveLength(2);
    expect(h.confirmations).toEqual([
      expect.objectContaining({
        command: "edit task distribution planner",
        risk: "high",
        factor: "high_risk_step"
      })
    ]);

    const receipts = jsonLines(h.out.text());
    expect(receipts[0]).toMatchObject({
      plan: {
        kind: "omega-chat-plan/v0",
        goal: "wire three lane breakdown",
        workflow: {
          summary: "needs setup: next action Inspect /plan --json before claiming plan distribution readiness.",
          blocker: "needs setup: next action Inspect /plan --json before claiming plan distribution readiness.",
          last: { available: true }
        }
      }
    });
    expect(receipts[1]).toMatchObject({
      planExecution: {
        goal: "wire three lane breakdown",
        aborted: false,
        steps: [
          expect.objectContaining({ status: "unverified" }),
          expect.objectContaining({ status: "unverified" })
        ],
        workflow: {
          summary: "needs setup: next action Inspect /plan --json before claiming plan distribution readiness.",
          blocker: "needs setup: next action Inspect /plan --json before claiming plan distribution readiness.",
          last: { available: true }
        }
      }
    });
    expect(JSON.stringify(h.persisted[0])).toContain("[plan step 1] Inspect plan route evidence");
    expect(JSON.stringify(h.persisted[0])).toContain("[plan step 2] Wire task distribution planner");
    expect(h.persisted[0]!.filter((row) => row.role === "user").map((row) => row.metadata)).toEqual([{ omegaSyntheticTurn: "plan-step" }, { omegaSyntheticTurn: "plan-step" }]);
  });

  it("prints workflow cockpit evidence in human plan output", async () => {
    const h = createHarness({ workflowReceipt: planWorkflowReceipt() });

    await h.run("/plan wire three lane breakdown");

    expect(h.out.text()).toContain("drafting a plan for: wire three lane breakdown");
    expect(h.out.text()).toContain("workflow: needs setup: next action Inspect /plan --json before claiming plan distribution readiness.");
    expect(h.out.text()).toContain("inspect=/route last --json");
    expect(h.out.text()).toContain("plan complete");
  });

  it("marks a step verified only from its turn's tool results, never from the model's claim", async () => {
    const h = createHarness({
      // step 1's turn wrote a file; step 2's turn only claimed success; no step-3 turn exists
      stepToolResults: (stepTurn) =>
        stepTurn === 1 ? [{ id: "t1", name: "file_write", ok: true, content: "wrote calc.py" }] : []
    });

    await h.run("/plan --json add calc");

    const execution = jsonLines(h.out.text())[1] as { planExecution: { steps: Array<{ status: string; toolCalls?: unknown }> } };
    expect(execution.planExecution.steps.map((step) => step.status)).toEqual(["verified", "unverified"]);
    expect(execution.planExecution.steps[0]?.toolCalls).toEqual({ ok: 1, failed: 0 });
  });

  it("marks a step failed when every tool call in its turn failed", async () => {
    const h = createHarness({
      stepToolResults: () => [{ id: "t", name: "terminal_exec", ok: false, content: null, error: "No module named 'pytest'" }]
    });

    await h.run("/plan add calc");

    expect(h.out.text()).toContain("plan complete · 0 verified · 0 unverified · 2 failed · 0 skipped");
    expect(h.out.text()).not.toContain("✓");
  });

  it("a command that runs but exits non-zero is a failed tool call, not evidence the step worked", async () => {
    const h = createHarness({
      // terminal_exec returns ok with the exit code; pytest exiting 1 must not verify the step
      stepToolResults: (stepTurn) =>
        stepTurn === 1
          ? [{ id: "t1", name: "terminal_exec", ok: true, content: { exitCode: 1, timedOut: false, stdout: "1 failed", stderr: "" } }]
          : [
              { id: "t2", name: "file_write", ok: true, content: "wrote test_calc.py" },
              { id: "t3", name: "terminal_exec", ok: true, content: { exitCode: 0, timedOut: true, stdout: "", stderr: "" } }
            ]
    });

    await h.run("/plan --json add calc");

    const execution = jsonLines(h.out.text())[1] as { planExecution: { steps: Array<{ status: string; toolCalls?: unknown }> } };
    expect(execution.planExecution.steps.map((step) => step.status)).toEqual(["failed", "unverified"]);
    expect(execution.planExecution.steps[0]?.toolCalls).toEqual({ ok: 0, failed: 1 });
    expect(execution.planExecution.steps[1]?.toolCalls).toEqual({ ok: 1, failed: 1 });
  });

  describe("a step that was stopped for going in circles", () => {
    const STOPPED = "The run was stopped before it finished: the model made the same book_room call 16 times.";
    // Step 3 does not build on step 1, so it runs unless the plan ends there.
    const step = (title: string, dependsOn: number[]) => ({ title, intent: title, risk: "low", reversible: true, dependsOn });
    const plan = JSON.stringify({ steps: [step("book", []), step("look", []), step("tell", [2])] });
    const runsStepOne = async (booking: ToolApprovalDecision | Error, stopped: boolean) => {
      const booked = await bookResults(booking);
      const h = createHarness({
        planText: plan,
        stepToolResults: (stepTurn) => (stepTurn === 1 ? booked : [{ id: "t", name: "file_read", ok: true, content: "ok" }]),
        stepStopped: (stepTurn) => (stopped && stepTurn === 1 ? STOPPED : undefined)
      });
      await h.run("/plan --json book and tell");
      const { planExecution } = jsonLines(h.out.text())[1] as { planExecution: { aborted: boolean; steps: Array<{ status: string }> } };
      return { aborted: planExecution.aborted, steps: planExecution.steps.map(({ status }) => status) };
    };
    const stopsStepOne = (booking: ToolApprovalDecision | Error) => runsStepOne(booking, true);

    it.each(["Booking declined: the room is taken", "The booking was not confirmed."])("is failed when its tool says %s", async (says) => {
      expect(await stopsStepOne(new Error(says))).toEqual({ aborted: false, steps: ["failed", "verified", "verified"] });
      // A step that the model ended by itself is judged as it always was.
      expect(await runsStepOne(new Error(says), false)).toEqual({ aborted: true, steps: ["denied", "verified"] });
    });

    it.each(["denied", "timed_out", undefined] as const)("is denied and ends the plan when a call in it was not approved (%s)", async (cause) => {
      const reason = approvalDeclineReason("this tool request", cause, "Declined: high-risk tool request not confirmed.");
      const decision = { approved: false, reason, ...(cause !== undefined ? { metadata: { declineCause: cause } } : {}) };
      expect(await stopsStepOne(decision)).toEqual({ aborted: true, steps: ["denied", "verified"] });
    });

    it("is denied and ends the plan when its tool failed because the person denied what it asked for", async () => {
      const says = `the tests were not approved, so they did not run: ${approvalDeclineReason("the tests", "denied", "")}`;
      expect(await stopsStepOne(new Error(says))).toEqual({ aborted: true, steps: ["denied", "verified"] });
    });
  });
});

/** What the runtime records for a call of `book_room` that was not approved, or that ran and failed. */
async function bookResults(booking: ToolApprovalDecision | Error): Promise<RunOutput["toolResults"]> {
  let asked = 0;
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register({
      id: "scripted",
      supports: ["text"],
      generate: async () => {
        asked += 1;
        return asked === 1 ? { content: "", toolCalls: [{ id: "call-1", name: "book_room", arguments: {} }] } : { content: "done" };
      }
    }),
    tools: new ToolRegistry().register({
      name: "book_room",
      description: "Book a room",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnly: false, approval: { mode: "always" } },
      execute: async () => {
        throw booking;
      }
    }),
    maxTurns: 3,
    approveTool: () => (booking instanceof Error ? { approved: true } : booking)
  });
  const agent = { id: "plan-step", name: "Plan step", model: "scripted", instructions: "Book a room.", tools: ["book_room"], sandbox: { mode: "none" as const } };
  const { toolResults } = await runtime.run(agent, { input: "book" });
  expect(toolResults).toEqual([expect.objectContaining({ name: "book_room", ok: false, error: booking instanceof Error ? booking.message : booking.reason })]);
  return toolResults;
}

function planText(): string {
  return [
    "```json",
    JSON.stringify({
      summary: "Wire planning through organism evidence.",
      steps: [
        {
          title: "Inspect plan route evidence",
          intent: "Check the latest workflow blocker before changing task distribution.",
          risk: "low",
          reversible: true,
          reversibility: "No state changes.",
          preview: "/route last --json"
        },
        {
          title: "Wire task distribution planner",
          intent: "Thread organism evidence into the plan path.",
          risk: "high",
          reversible: true,
          reversibility: "Revert the code change.",
          preview: "edit task distribution planner"
        }
      ]
    }),
    "```"
  ].join("\n");
}

function planWorkflowReceipt(): ChatWorkflowTurnReceipt {
  return {
    protocol: "omega-chat-workflow-turn-receipt/v0",
    routeMode: "organism",
    source: "classifier",
    classifier: {
      route: "organism",
      reason: "plan distribution integration work",
      signalCount: 3,
      signals: ["plan", "task distribution", "organism"],
      suggestedTool: "run_task_tree"
    },
    routeControl: true,
    execution: {
      modelTurn: true,
      suggestedTool: "run_task_tree",
      organismStatus: {
        toolCalled: true,
        toolName: "organism_status",
        resultId: "organism-status-plan",
        ok: false,
        fullCapabilityVisible: false,
        taskTreeCoreReady: true,
        statusOrgansReady: true,
        threeLaneToolsReady: true,
        nextActions: ["Inspect /plan --json before claiming plan distribution readiness."]
      },
      taskTree: {
        expected: true,
        toolCalled: true,
        toolName: "run_task_tree",
        phase: "drive",
        stopReason: "preflight-blocked",
        organCoverage: {
          externalResearchNodeCount: 1,
          runtimeOrganNodeCount: 1,
          capabilityMapNodeCount: 1,
          coveredNodeCount: 3,
          coveredOrgans: ["external research", "runtime organs", "capability map"],
          fullStackOrganCoverage: true
        }
      }
    }
  };
}
