import { isManagedAgentError } from "./harness-os/managed/errors.js";
import { ownField } from "./own-fields.js";
import { isLimitReached } from "./reached-limit.js";
import { type OmegaRunLimitCode, OmegaRunLimitExceededError } from "./runtime-middleware.js";
import { OmegaOutputLimitRepeatedError } from "./runtime-not-run-tool-turn.js";
import { OmegaSpendBudgetExceededError } from "./spend-budget.js";
import type { JsonObject } from "./types.js";

/** The limit that ended a run, for a host that acts on it: it asks whether to go on, raises the limit, or gives up. */
export interface OmegaRunFailureLimit {
  /**
   * What ran out: the tokens or US dollars of the spend budget, the time of the task, or the run's model calls, tool calls or
   * turns. `output_limit_repeated`: so many replies in a row were cut at the model's output limit that the run ended.
   */
  readonly dimension:
    | "tokens"
    | "usd"
    | "time"
    | "model_calls"
    | "tool_calls"
    | "turns"
    | "output_limit_repeated";
  /**
   * The limit itself: a count, US dollars, or milliseconds for `time`. For a run that was handed off it can be the budget of
   * that route and not the one of the whole run: then raising the budget of the run changes nothing.
   */
  readonly limit: number;
}

const DIMENSION_OF: Readonly<Record<OmegaRunLimitCode, OmegaRunFailureLimit["dimension"]>> = {
  OMEGA_MODEL_CALL_LIMIT: "model_calls",
  OMEGA_TOOL_CALL_LIMIT: "tool_calls",
  OMEGA_TURN_LIMIT: "turns",
};

/**
 * The limit that a run's error is about; undefined for any other error, and for a budget that refuses a set-up, such as a model
 * without a price, before a limit is reached. Read from the error's type and fields, never from its message.
 */
export function runFailureLimit(error: unknown): OmegaRunFailureLimit | undefined {
  if (error instanceof OmegaSpendBudgetExceededError) {
    const { dimension, limit } = error;
    return isLimitReached(error) && dimension !== "capability" ? { dimension, limit } : undefined;
  }
  if (error instanceof OmegaRunLimitExceededError)
    return { dimension: DIMENSION_OF[error.code], limit: error.limit };
  if (error instanceof OmegaOutputLimitRepeatedError)
    return { dimension: "output_limit_repeated", limit: error.limit };
  if (isManagedAgentError(error, "budget_exceeded")) {
    const details = error.details ?? {};
    const [tokens, calls] = [
      ownField(details, "limitTokens"),
      ownField(details, "limitModelCalls"),
    ];
    if (typeof tokens === "number") return { dimension: "tokens", limit: tokens };
    if (typeof calls === "number") return { dimension: "model_calls", limit: calls };
  }
  return undefined;
}

/** The same as a field of an event. Never throws: the run's own error is what the caller has to see. */
export function failureLimitField(error: unknown): JsonObject {
  try {
    const failureLimit = runFailureLimit(error);
    return failureLimit === undefined ? {} : { failureLimit: { ...failureLimit } };
  } catch {
    return {};
  }
}
