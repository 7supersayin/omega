import { ownField } from "./own-fields.js";
import { approvalBindingKey } from "./approval-arguments.js";
import { canonicalJson } from "./canonical-json.js";
import type { JsonObject, JsonValue } from "./types.js";
import type { AgentWorkflowCheckpoint } from "./workflow.js";

interface ApprovalWaitingState extends JsonObject {
  readonly nodeId: string;
}

interface ApprovalAliasTarget {
  readonly approvalId: string;
  readonly checkpointId: string;
  readonly nodeId: string;
  readonly input: JsonValue;
}

function approvalAlias(waiting: ApprovalWaitingState): string {
  return typeof waiting.approvalId === "string" && waiting.approvalId.trim() ? waiting.approvalId.trim() : waiting.nodeId;
}

/** A legacy alias cannot identify a different gate after it has named one on this run. */
export function workflowApprovalAliasReused(history: readonly AgentWorkflowCheckpoint[], request: ApprovalAliasTarget, decided = false): boolean {
  const reviewed = canonicalJson(request.input);
  for (const checkpoint of history) {
    if (checkpoint.id === request.checkpointId) break;
    if (checkpointApprovalWaitingStates(checkpoint).some(({ waiting }) => approvalAlias(waiting) === request.approvalId &&
      (decided || waiting.nodeId !== request.nodeId || canonicalJson(waiting.input ?? null) !== reviewed))) return true;
  }
  return false;
}

export function handoffReviewRoute(waiting: JsonObject): string | undefined {
  const route = ownField(waiting, "handoffRoute");
  return typeof route === "string" ? route : undefined;
}

/** The binding source shared by the durable queue and the resume runner. */
export function checkpointApprovalBindings(runId: string, checkpoint: AgentWorkflowCheckpoint) {
  return checkpointApprovalWaitingStates(checkpoint).map(({ waiting, stepIndex, itemIndex }) => {
    const { nodeId } = waiting;
    const approvalId = approvalAlias(waiting);
    const input = JSON.parse(JSON.stringify(waiting.input ?? null)) as JsonValue;
    const gateId = JSON.stringify([nodeId, approvalId, waiting.path ?? null]);
    const route = handoffReviewRoute(waiting);
    const id = approvalBindingKey({ runId, attempt: checkpoint.id, gateId, stepIndex, itemIndex, args: route === undefined ? input : [route, input] });
    return { id, approvalId, nodeId, input, waiting };
  });
}

/** Checkpoint state: by the id of an approval that stayed open while another one was decided, the ids it had before. */
const EARLIER_IDS = "approvalEarlierIds";

function earlierIds(checkpoint: AgentWorkflowCheckpoint, id: string): readonly JsonValue[] {
  const noted = ownField(checkpoint.state, EARLIER_IDS);
  const ids = isJsonObject(noted) ? ownField(noted, id) : undefined;
  return Array.isArray(ids) ? ids : [];
}

/** By each id that answers an approval in `open`, the ones waiting at this checkpoint, the id it has now: its own, and those it had before. */
export function currentApprovalIds(checkpoint: AgentWorkflowCheckpoint, open: readonly { readonly id: string }[]): ReadonlyMap<JsonValue, string> {
  const current = new Map<JsonValue, string>();
  for (const { id } of open) for (const earlier of earlierIds(checkpoint, id)) if (!current.has(earlier)) current.set(earlier, id);
  for (const { id } of open) current.set(id, id);
  return current;
}

/** The id `id` has at this checkpoint. Undefined when no approval that waits here has or had it. */
export function currentApprovalId(runId: string, checkpoint: AgentWorkflowCheckpoint, id: string): string | undefined {
  return currentApprovalIds(checkpoint, checkpointApprovalBindings(runId, checkpoint)).get(id);
}

function byQuestion(gates: ReturnType<typeof checkpointApprovalBindings>) {
  const asked = new Map<string, typeof gates>();
  for (const gate of gates) {
    const question = canonicalJson(JSON.parse(JSON.stringify(gate.waiting)) as JsonObject);
    const same = asked.get(question);
    if (same === undefined) asked.set(question, [gate]);
    else same.push(gate);
  }
  return asked;
}

/**
 * Notes on `to`, the waiting checkpoint a resume from `from` reached, the earlier ids of each approval that the resume left open while it
 * decided another one (`decided`). Only for the same question: one approval in each checkpoint with the same place, input, reason, label,
 * deadline and metadata. A resume that decides nothing asks again, and a handoff is asked by an agent that ran again: neither is noted.
 */
export function noteEarlierApprovalIds(runId: string, from: AgentWorkflowCheckpoint, decided: ReadonlySet<string>, to: AgentWorkflowCheckpoint): void {
  if (decided.size === 0) return;
  const before = byQuestion(checkpointApprovalBindings(runId, from).filter((gate) => !decided.has(gate.id)));
  const noted = [...byQuestion(checkpointApprovalBindings(runId, to))].flatMap(([question, [gate, ...others]]): [string, JsonValue][] => {
    const same = before.get(question);
    if (others.length > 0 || same?.length !== 1 || handoffReviewRoute(gate!.waiting) !== undefined || /(?:^|\/)handoff:/u.test(gate!.approvalId)) return [];
    return [[gate!.id, [...earlierIds(from, same[0]!.id), same[0]!.id]]];
  });
  if (noted.length > 0) to.state[EARLIER_IDS] = Object.fromEntries(noted);
}

function checkpointApprovalWaitingStates(checkpoint: AgentWorkflowCheckpoint): readonly { waiting: ApprovalWaitingState; stepIndex: number; itemIndex: number }[] {
  if (checkpoint.phase !== "waiting") return [];
  const steps = checkpoint.state.steps;
  if (!Array.isArray(steps)) {
    return [];
  }
  const waitingNodeIds = new Set(checkpoint.nextNodeIds);
  const states: { waiting: ApprovalWaitingState; stepIndex: number; itemIndex: number }[] = [];
  for (const [stepIndex, rawStep] of steps.entries()) {
    if (!isJsonObject(rawStep) || !isJsonObject(rawStep.waiting)) {
      continue;
    }
    const status = Object.hasOwn(rawStep, "status") && typeof rawStep.status === "string" ? rawStep.status : undefined;
    if (status !== undefined && status !== "waiting") {
      continue;
    }
    const superstep = typeof rawStep.superstep === "number" ? rawStep.superstep : undefined;
    if (superstep !== undefined && superstep !== checkpoint.superstep) {
      continue;
    }
    // A workflow or map step whose children wait in several places lists each wait under `pending`.
    const pending = rawStep.waiting.pending;
    const waitingStates = Array.isArray(pending) ? pending : [rawStep.waiting];
    for (const [itemIndex, waiting] of waitingStates.entries()) {
      if (!isJsonObject(waiting) || waiting.kind !== "approval") {
        continue;
      }
      const nodeId = typeof waiting.nodeId === "string" ? waiting.nodeId : typeof rawStep.nodeId === "string" ? rawStep.nodeId : undefined;
      if (!nodeId) {
        continue;
      }
      if (waitingNodeIds.size > 0 && !waitingNodeIds.has(nodeId)) {
        continue;
      }
      const { pending: _pending, ...state } = waiting;
      states.push({ waiting: { ...state, nodeId }, stepIndex, itemIndex });
    }
  }
  return states;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
