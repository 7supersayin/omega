/**
 * How a run ended, as one word. A run that ends without an error is not always a run that answered: the reply can be
 * empty or cut off, the provider can decline, a limit or the caller can stop it. `RunOutput.metadata.terminalOutcome` carries the word, and so do
 * the `run.finished` and `run.failed` trace events for every end but an ordinary answer.
 */
export const TERMINAL_OUTCOMES = [
  "completed_with_output",
  "output_truncated",
  "empty_reply",
  "refusal",
  "budget_exhausted",
  "tool_error_halted",
  "timeout_with_artifacts",
  "aborted",
] as const;

export type TerminalOutcome = (typeof TERMINAL_OUTCOMES)[number];

export interface TerminalOutcomeInput {
  /** Whether the run hands something on: visible text, a media part, or a handoff to another agent. */
  readonly hasOutput: boolean;
  /** The provider's own structured decline. */
  readonly declined?: boolean;
  /** The answer was cut: by the provider's output limit, by the run's own byte limit, or by the context window. */
  readonly truncated?: boolean;
  /** `RunOutput.stopReason`: what ended the run before the model was done. */
  readonly stopReason?: string | undefined;
  /** A failed tool result ended the run. */
  readonly haltedByToolError?: boolean;
  /** At least one tool that changes something succeeded. */
  readonly hasArtifacts?: boolean;
}

const LIMITS: ReadonlySet<string> = new Set(["deadline", "turn_limit", "model_call_limit"]);

/**
 * How a run that did not fail ended. The first that holds: a decline, a halt by a tool error, a limit, a cut answer, an
 * empty reply. Everything else is an answer. An aborted run always fails, so `aborted` stands only on `run.failed`.
 */
export function classifyTerminalOutcome(input: TerminalOutcomeInput): TerminalOutcome {
  if (input.declined === true) return "refusal";
  if (input.haltedByToolError === true) return "tool_error_halted";
  if (input.stopReason === "deadline" && input.hasArtifacts === true)
    return "timeout_with_artifacts";
  if (input.stopReason !== undefined && LIMITS.has(input.stopReason)) return "budget_exhausted";
  if (input.truncated === true) return "output_truncated";
  return input.hasOutput ? "completed_with_output" : "empty_reply";
}

/** Reads the word back from a trace event or a stored run. Undefined for anything else. */
export function readTerminalOutcome(value: unknown): TerminalOutcome | undefined {
  return TERMINAL_OUTCOMES.find((outcome) => outcome === value);
}

/** Whether a run's content shows the reader anything: text that is not blank, or a part that is not text. */
export function hasVisibleOutput(
  content: string | readonly { readonly type: string; readonly text?: string }[],
): boolean {
  if (typeof content === "string") return content.trim() !== "";
  return content.some((part) => part.type !== "text" || (part.text ?? "").trim() !== "");
}
