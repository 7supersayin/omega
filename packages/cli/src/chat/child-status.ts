/**
 * The state of a child (a background lane, a step of a workflow, a member of a team) and a short code for its reason. The
 * state is one of the seven words of the screen (`tui/agent-tries.ts`): there is no second set of states. What is special
 * about a child, that it ran out of time or never began, is a reason.
 */
import { ownField } from "../own-fields.js";
import type { AgentState } from "./tui/agent-tries.js";

export const CHILD_REASONS = [
  /** It asks for a yes. */
  "approval",
  /** It waits for the answer that a step of its workflow asks for. */
  "reply",
  /** Its provider asks for a pause; it is asked again by itself. */
  "provider_limit",
  "timed_out",
  /** It failed before its model was asked for the first time. */
  "not_started",
  "error",
  "cancelled",
  /** The program that ran it ended. */
  "interrupted",
] as const;

export type ChildReason = (typeof CHILD_REASONS)[number];
/** The reasons that are kept with a child that failed: they cannot be told from its other fields. */
export type ChildEndReason = Extract<ChildReason, "timed_out" | "not_started">;

export interface ChildStatus {
  readonly state: AgentState;
  readonly reason?: ChildReason;
}

/** A reason as it was saved or sent; undefined for every other text. */
export const childReasonOf = (value: unknown): ChildReason | undefined =>
  CHILD_REASONS.find((reason) => reason === value);

export const childEndReasonOf = (value: unknown): ChildEndReason | undefined =>
  value === "timed_out" || value === "not_started" ? value : undefined;

export interface ChildFacts {
  readonly status: "running" | "done" | "failed" | "stale" | "cancelled";
  /** Another open window runs it. */
  readonly elsewhere?: boolean;
  readonly approvalOrigin?: string;
  readonly endReason?: ChildEndReason;
  readonly workflowRun?: {
    readonly phase: string;
    readonly approvals?: readonly unknown[];
  };
  /** What it waits for at its provider now. */
  readonly providerWait?: () => unknown;
}

const isParked = ({ workflowRun }: ChildFacts): boolean => workflowRun?.phase === "waiting";
const approvalsOf = ({ workflowRun }: ChildFacts): number => workflowRun?.approvals?.length ?? 0;

/**
 * Whether its workflow waits for a reply. It is read from the run and not from the status: older versions saved such a lane as
 * done, and a restart makes one that ran stale, but the stored run waits all the same.
 */
export const waitsForReply = (child: ChildFacts): boolean =>
  isParked(child) &&
  approvalsOf(child) === 0 &&
  child.status !== "cancelled" &&
  child.status !== "failed";

export function childStatusOf(child: ChildFacts): ChildStatus {
  if (child.approvalOrigin !== undefined || (isParked(child) && approvalsOf(child) > 0))
    return { state: "needs you", reason: "approval" };
  if (waitsForReply(child)) return { state: "needs you", reason: "reply" };
  switch (child.elsewhere === true ? "running" : child.status) {
    case "running":
      return child.providerWait?.() === undefined
        ? { state: "working" }
        : { state: "waiting", reason: "provider_limit" };
    case "done":
      return { state: "done" };
    case "failed":
      return { state: "failed", reason: childEndReasonOf(ownField(child, "endReason")) ?? "error" };
    case "cancelled":
      return { state: "stopped", reason: "cancelled" };
    case "stale":
      return { state: "stopped", reason: "interrupted" };
  }
}

/** What a row says beside the name of the child; undefined where its mark says it all. */
export function childNote({ reason }: ChildStatus): string | undefined {
  switch (reason) {
    case "approval":
      return "needs your yes";
    case "reply":
      return "needs your reply";
    case "provider_limit":
      return "waits for the provider";
    case "timed_out":
      return "timed out";
    case "not_started":
      return "failed before it began";
    default:
      return undefined;
  }
}

/** The state in words, for a line of its own. */
export function childStatusWords(status: ChildStatus): string {
  const note = childNote(status);
  if (note === undefined) return status.state;
  return status.reason === "timed_out" ? `${status.state}, ${note}` : note;
}

/** What core writes when a step of a workflow or a member of a team ran out of time: a stored one has only the words. */
const RAN_OUT =
  /^(?:Workflow node .{1,400} (?:timed out after|made no progress for) \d{1,12} ms\.$|member execution timed out after \d{1,12}\s?ms)/isu;

/** The same for a child of which only the text of its error is known. */
export const endReasonOfWords = (error: string | undefined): ChildEndReason | undefined =>
  error !== undefined && RAN_OUT.test(error) ? "timed_out" : undefined;

/** Causes are followed so far; an error can be its own cause. */
const CAUSES_READ = 8;
const TIME_LIMITS: ReadonlySet<unknown> = new Set([
  "TimeoutError",
  "ModelStreamStalledError",
  "WorkflowNodeTimeoutError",
]);

/** Why it failed, when that is one of the reasons that are kept. `askedModel`: its model was asked at least once. */
export function endReasonOf(error: unknown, askedModel: boolean): ChildEndReason | undefined {
  let current = error;
  for (let read = 0; read < CAUSES_READ && current instanceof Error; read += 1) {
    if (TIME_LIMITS.has(current.name)) return "timed_out";
    current = current.cause;
  }
  return askedModel ? undefined : "not_started";
}
