// A run that waits for several approvals: deciding one asks the others again under new ids, and the id a person saw before
// still answers the same open question. It never answers another one, nor one that changed, passed its deadline or was decided.

import { expect, it } from "vitest";
import { approvalStep, createOmega, defineWorkflow, mapStep } from "./framework.js";
import { ProviderRegistry } from "./models.js";
import { OmegaRuntime } from "./runtime.js";
import { streamWorkflow } from "./stream-run.js";
import { defineTool } from "./tools.js";
import type { JsonObject, JsonValue } from "./types.js";
import {
  checkpointApprovalBindings,
  currentApprovalId,
  noteEarlierApprovalIds,
} from "./workflow-approval-bindings.js";
import {
  workflowApprovalRequest,
  workflowRunApprovalRequests,
  workflowRunRecord,
} from "./workflow-runs.js";
import {
  AgentWorkflowRunner,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunOutput,
} from "./workflow.js";

const INPUT = { input: { order: "A-1" } };

/** `gates` approvals side by side, each followed by its own tool. */
function sideBySide(gates: Readonly<Record<string, JsonObject>>, now?: () => number) {
  const runs: string[] = [];
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry() });
  runtime.tools.register(
    defineTool({
      name: "act",
      description: "Act",
      inputSchema: { type: "object" },
      execute: (args) => {
        runs.push(String((args as JsonObject).gate));
        return "done";
      },
    }),
  );
  const names = Object.keys(gates);
  const workflow: AgentWorkflow = {
    id: "side-by-side",
    name: "Side by side",
    entryNodeIds: ["input"],
    outputNodeId: "final",
    nodes: [
      { id: "input", kind: "input" },
      ...names.map((id) => ({ id, kind: "approval" as const, config: gates[id]! })),
      ...names.map((id) => ({
        id: `act-${id}`,
        kind: "tool" as const,
        config: { tool: "act", arguments: { gate: id } },
      })),
      { id: "final", kind: "output" },
    ],
    edges: names.flatMap((id) => [
      { id: `in-${id}`, source: "input", target: id },
      { id: `go-${id}`, source: id, target: `act-${id}` },
      { id: `out-${id}`, source: `act-${id}`, target: "final" },
    ]),
  };
  return {
    workflow,
    runner: new AgentWorkflowRunner({ runtime, ...(now === undefined ? {} : { now }) }),
    runs,
  };
}
type Fixture = Pick<ReturnType<typeof sideBySide>, "workflow" | "runner">;

const record = (f: Fixture, run: AgentWorkflowRunOutput, input: JsonValue = INPUT.input) =>
  workflowRunRecord({ workflow: f.workflow, input: { input }, run });
const ids = (f: Fixture, run: AgentWorkflowRunOutput) =>
  Object.fromEntries(
    workflowRunApprovalRequests(record(f, run)).map((gate) => [gate.nodeId, gate.id]),
  );
/** Resumes the run in place from its last checkpoint, as a durable store does. */
async function decide(
  f: Fixture,
  run: AgentWorkflowRunOutput,
  bag: JsonObject | undefined,
  input: JsonValue = INPUT.input,
) {
  const next = await f.runner.resume(
    f.workflow,
    { input, ...(bag === undefined ? {} : { metadata: { workflowApprovals: bag } }) },
    {
      checkpoint: run.checkpoints.at(-1)!,
      previousSteps: run.steps,
      previousCheckpoints: run.checkpoints,
      runId: run.id,
    },
  );
  return { ...next, id: run.id };
}
const REFUSED = /does not match this waiting checkpoint/;

it("takes each answer by the ids shown first, in any order, and runs each step once", async () => {
  const f = sideBySide({ refund: {}, discount: {}, gift: {} });
  const first = await f.runner.run(f.workflow, INPUT);
  const seen = ids(f, first);
  const second = await decide(f, first, { [seen.refund!]: true });
  const now = ids(f, second);
  expect(Object.keys(now)).toEqual(["discount", "gift"]);
  expect(now.discount).not.toBe(seen.discount); // it is asked, listed and announced under a new id, as before
  for (const name of ["discount", "gift"])
    expect(workflowApprovalRequest([record(f, second)], second.id, seen[name]!)?.id).toBe(
      now[name],
    );
  expect(workflowApprovalRequest([record(f, second)], second.id, seen.refund!)).toBeUndefined();

  const third = await decide(f, second, { [seen.gift!]: true });
  expect(Object.keys(ids(f, third))).toEqual(["discount"]);
  for (const id of [seen.refund!, seen.gift!, now.gift!])
    await expect(decide(f, third, { [id]: true })).rejects.toThrow(REFUSED);
  await expect(decide(f, third, { [seen.discount!]: true, [now.discount!]: true })).rejects.toThrow(
    /More than one decision/,
  );
  // Any id it was shown under counts, also the one of two decisions ago.
  expect((await decide(f, third, { [now.discount!]: true })).status).toBe("succeeded");
  f.runs.length = 0;
  expect((await decide(f, third, { [seen.discount!]: true })).status).toBe("succeeded");
  expect([...f.runs].sort()).toEqual(["discount", "gift", "refund"]);
});

it("takes no earlier id after a resume that decided nothing, nor in another run", async () => {
  const f = sideBySide({ refund: {}, discount: {} });
  const first = await f.runner.run(f.workflow, INPUT);
  const again = await decide(f, first, undefined);
  await expect(decide(f, again, { [ids(f, first).discount!]: true })).rejects.toThrow(REFUSED);

  const other = await f.runner.run(f.workflow, INPUT);
  const otherNext = await decide(f, other, { [ids(f, other).refund!]: true });
  await expect(decide(f, otherNext, { [ids(f, first).discount!]: true })).rejects.toThrow(REFUSED);
  // The same checkpoint read as another run's, as in a copy, names nothing.
  const checkpoint = otherNext.checkpoints.at(-1)!;
  expect(currentApprovalId(other.id, checkpoint, ids(f, other).discount!)).toBeDefined();
  expect(currentApprovalId("another-run", checkpoint, ids(f, other).discount!)).toBeUndefined();
  expect(f.runs).toEqual([]);
});

it("decides only the item a person saw when map items ask the same question", async () => {
  const item = defineWorkflow({
    name: "Item review",
    steps: [approvalStep("review", { approvalId: "release", inputFrom: "input" })],
  });
  const { workflow } = defineWorkflow({ name: "Batch", steps: [mapStep("items", item)] });
  const f = {
    workflow,
    runner: new AgentWorkflowRunner({
      runtime: new OmegaRuntime({ providers: new ProviderRegistry() }),
    }),
  };
  const input = [{ amount: 10 }, { amount: 10 }, { amount: 10 }];
  const run = await f.runner.run(workflow, { input });
  const gates = workflowRunApprovalRequests(record(f, run, input));
  expect(gates).toHaveLength(3);
  const open = (next: AgentWorkflowRunOutput) =>
    workflowRunApprovalRequests(record(f, next, input)).map((gate) => gate.approvalId);
  const one = await decide(f, run, { [gates[0]!.id]: true }, input);
  expect(open(one)).toEqual([gates[1]!.approvalId, gates[2]!.approvalId]);
  const two = await decide(f, one, { [gates[2]!.id]: true }, input);
  expect(open(two)).toEqual([gates[1]!.approvalId]);
  expect((await decide(f, two, { [gates[1]!.id]: true }, input)).status).toBe("succeeded");
});

it("refuses an earlier id once the deadline of its question passed", async () => {
  let now = 1_000;
  const f = sideBySide({ refund: {}, discount: { expiresAfterMs: 500 } }, () => now);
  const first = await f.runner.run(f.workflow, INPUT);
  const seen = ids(f, first);
  now = 1_200;
  const inTime = await decide(f, first, { [seen.refund!]: true });
  now = 1_600;
  await expect(decide(f, inTime, { [seen.discount!]: true })).rejects.toThrow(/expired/);
  expect(f.runs).not.toContain("discount");
});

it("streams a checkpoint without the note of the earlier ids", async () => {
  const f = sideBySide({ refund: {}, discount: {} });
  const app = createOmega({ providers: [], agents: [], tools: [] });
  const first = await f.runner.run(f.workflow, INPUT);
  const saved: AgentWorkflowCheckpoint[] = [];
  const frames: { readonly checkpointId: string; readonly values: JsonObject }[] = [];
  for await (const frame of streamWorkflow(
    {
      runWorkflow: (workflow, input, options) =>
        app.resumeWorkflow(workflow, input, {
          ...options,
          checkpoint: first.checkpoints.at(-1)!,
          previousSteps: first.steps,
          previousCheckpoints: first.checkpoints,
          runId: first.id,
        }),
    },
    f.workflow,
    INPUT.input,
    {
      streamMode: "checkpoints",
      metadata: { workflowApprovals: { [ids(f, first).refund!]: true } },
      onEvent: (event) => {
        if (event.checkpoint !== undefined) saved.push(event.checkpoint);
      },
    },
  ))
    frames.push(frame);
  const { approvalEarlierIds, ...state } = saved.at(-1)!.state;
  expect(approvalEarlierIds).toBeDefined();
  expect(frames.at(-1)).toMatchObject({ checkpointId: saved.at(-1)!.id, values: state });
  expect(JSON.stringify(frames)).not.toContain("approvalEarlierIds");
});

const waitingAt = (id: string, waiting: readonly JsonObject[]): AgentWorkflowCheckpoint => ({
  id,
  phase: "waiting",
  superstep: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  completedNodeIds: [],
  scheduledNodeIds: [],
  matchedEdgeIds: [],
  nextNodeIds: waiting.map((state) => String(state.nodeId)),
  state: {
    steps: waiting.map((state) => ({
      nodeId: state.nodeId!,
      status: "waiting",
      superstep: 1,
      waiting: { kind: "approval", ...state },
    })),
  },
});
const refund = { nodeId: "refund", input: { amount: 1 } };
const discount = {
  nodeId: "discount",
  input: { amount: 5 },
  reason: "Give a discount?",
  expiresAt: "2026-01-02T00:00:00.000Z",
};

it.each<[string, JsonObject | undefined]>([
  ["the same question", undefined],
  ["another input", { input: { amount: 500 } }],
  ["another reason", { reason: "Give a large discount?" }],
  ["another deadline", { expiresAt: "2026-01-03T00:00:00.000Z" }],
  ["another label", { label: "Second look" }],
  ["other metadata", { metadata: { risk: "high" } }],
  ["another place", { path: ["child", "discount"] }],
  ["a handoff route", { handoffRoute: "reviewer" }],
])("an earlier id answers only the same question: %s", (_name, change) => {
  const from = waitingAt("checkpoint-1", [refund, discount]);
  const [first, second] = checkpointApprovalBindings("run", from);
  const to = waitingAt("checkpoint-2", [{ ...discount, ...change }]);
  noteEarlierApprovalIds("run", from, new Set([first!.id]), to);
  expect(currentApprovalId("run", to, second!.id)).toBe(
    change === undefined ? checkpointApprovalBindings("run", to)[0]!.id : undefined,
  );
});

it("notes no id that the resume decided or that two open questions share, and reads a note only in its own form", () => {
  const from = waitingAt("checkpoint-1", [refund, discount]);
  const [first, second] = checkpointApprovalBindings("run", from);
  const decided = waitingAt("checkpoint-2", [discount]);
  noteEarlierApprovalIds("run", from, new Set([first!.id, second!.id]), decided);
  const twice = waitingAt("checkpoint-2", [discount, discount]);
  noteEarlierApprovalIds("run", from, new Set([first!.id]), twice);
  for (const checkpoint of [decided, twice])
    expect(currentApprovalId("run", checkpoint, second!.id)).toBeUndefined();

  const noted = waitingAt("checkpoint-2", [discount]);
  noteEarlierApprovalIds("run", from, new Set([first!.id]), noted);
  const now = checkpointApprovalBindings("run", noted)[0]!.id;
  expect(currentApprovalId("run", noted, second!.id)).toBe(now);
  expect(currentApprovalId("run", { ...noted, id: "checkpoint-3" }, second!.id)).toBeUndefined();
  for (const value of [null, "none", [], { [now]: second!.id }, { [now]: { 0: second!.id } }]) {
    expect(
      currentApprovalId(
        "run",
        { ...noted, state: { ...noted.state, approvalEarlierIds: value } },
        second!.id,
      ),
    ).toBeUndefined();
  }
});

it("reads each open approval a few times, however many are open", async () => {
  let reads = 0;
  const open = Array.from({ length: 200 }, (_, index) => ({
    nodeId: `gate-${index}`,
    input: Object.defineProperty({ index }, "read", {
      enumerable: true,
      get: () => (reads += 1) > 0,
    }),
  }));
  const from = waitingAt("checkpoint-1", open);
  const to = waitingAt("checkpoint-2", open.slice(1));
  const f = sideBySide({ refund: {} });
  const stored = record(f, await f.runner.run(f.workflow, INPUT));
  const records = [{ ...stored, run: { ...stored.run, checkpoints: [from, to] } }];
  const [first, second] = checkpointApprovalBindings(stored.id, from);
  const now = checkpointApprovalBindings(stored.id, to)[0]!.id;

  reads = 0;
  noteEarlierApprovalIds(stored.id, from, new Set([first!.id]), to);
  expect(workflowApprovalRequest(records, stored.id, second!.id)?.id).toBe(now);
  expect(workflowApprovalRequest(records, stored.id, first!.id)).toBeUndefined();
  expect(reads).toBeGreaterThan(0);
  expect(reads).toBeLessThan(200 * 20);
});
