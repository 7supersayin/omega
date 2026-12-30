import {
  ORCHESTRATION_SCRIPT_BOUNDS,
  type OrchestrationScriptLimits,
} from "./orchestration-script-limits.js";

/** The fields an agent request from the engine may carry. */
const ORCHESTRATION_REQUEST_FIELDS: readonly string[] = Object.freeze([
  "i",
  "agent",
  "prompt",
  "key",
  "label",
  "occ",
]);

/**
 * The lane caps of a run. The parent checks each of them before it starts a lane, and the approval card can show
 * them to the user.
 */
export interface OrchestrationRunLaneCaps {
  /** The most lanes one run may start, counting every attempt of the run together. */
  readonly maxLanesPerRun: number;
  /** The most lanes that may be running at the same time. */
  readonly maxConcurrentLanes: number;
  /** The largest lane prompt, in UTF-8 bytes. */
  readonly maxPromptBytes: number;
  /** The longest lane label, in characters. */
  readonly maxLabelChars: number;
  /** The longest call key, in characters. */
  readonly maxKeyChars: number;
  /** The fields a lane request may have; a request with any other field is refused. */
  readonly requestFields: readonly string[];
}

/** The lane caps for a run with these limits: the lane counts come from the limits, the size caps are fixed. */
export function orchestrationRunLaneCaps(
  limits: OrchestrationScriptLimits,
): OrchestrationRunLaneCaps {
  return {
    maxLanesPerRun: limits.maxAgents,
    maxConcurrentLanes: limits.maxConcurrency,
    maxPromptBytes: ORCHESTRATION_SCRIPT_BOUNDS.promptBytes,
    maxLabelChars: ORCHESTRATION_SCRIPT_BOUNDS.labelChars,
    maxKeyChars: ORCHESTRATION_SCRIPT_BOUNDS.keyChars,
    requestFields: ORCHESTRATION_REQUEST_FIELDS,
  };
}
