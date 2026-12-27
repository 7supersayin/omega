/**
 * The few lines that a saved workflow writes into the full-screen chat, where its steps stand on the screen by name: that it has
 * begun, that it needs you, and what you answered. How it ended the chat says itself. The line chat and `--json` say what they
 * always said.
 */
import type { AgentWorkflow } from "@omega/core";
import { teamRow, teamText } from "./tui/error-safety.js";
import { workflowName } from "./workflow-job.js";

/** So much of what a workflow asks stands in the chat; its page has all of it. */
const REASON_CHARS = 200;

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const nameOf = (command: string): string => capital(workflowName(command));

export const beganLine = (command: string): string =>
  `${nameOf(command)} has begun. It goes on while you write.`;

/** With the command that answers it: until the page of the workflow can be answered, nothing else can. */
export function needsYesLine(
  command: string,
  approvals: readonly { readonly reason?: string }[],
  answer: string,
): string {
  // Its words come from the file of the workflow: one row in quotes, so that they never read like words of Omega.
  const why = approvals.flatMap(({ reason }) => (reason?.trim() ? [reason.trim()] : [])).join(" ");
  const asks = why === "" ? "." : `: “${teamRow(teamText(why), REASON_CHARS)}”`;
  return `${nameOf(command)} needs your yes before it goes on${asks} Answer with ${answer}`;
}

export const answeredLine = (command: string, isYes: boolean): string =>
  `You said ${isYes ? "yes" : "no"}. ${nameOf(command)} goes on.`;

/** `1 tool was not allowed: terminal_exec`, for the step in which that happened. */
export function deniedTools(
  denials: { readonly count: number; readonly labels: ReadonlySet<string> } | undefined,
): string | undefined {
  if (denials === undefined) return undefined;
  const { count, labels } = denials;
  const shown = [...labels].slice(0, 4);
  const more = labels.size - shown.length;
  return `${count} ${count === 1 ? "tool was" : "tools were"} not allowed: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** For each step those that it waits for. */
export function stepsBefore(
  workflow: Pick<AgentWorkflow, "nodes" | "edges">,
): ReadonlyMap<string, readonly string[]> {
  const before = new Map<string, string[]>();
  for (const { source, target } of workflow.edges ?? [])
    before.set(target, [...(before.get(target) ?? []), source]);
  return before;
}
