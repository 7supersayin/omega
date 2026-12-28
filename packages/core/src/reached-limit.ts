import type { OmegaSpendBudgetDecision } from "./spend-budget.js";

/**
 * The decisions, and the errors made from them, of a run that has used up its limit. The `dimension` and `limit` of a decision
 * do not say that: they are there too when a set-up cannot be budgeted, or when one call broke a cap of its own.
 */
const REACHED = new WeakSet<object>();

/** Marks a decision: the run has used up this limit, or the next call does not fit into what is left. */
export function limitIsReached(decision: OmegaSpendBudgetDecision): OmegaSpendBudgetDecision {
  REACHED.add(decision);
  return decision;
}

/** Gives the mark of a decision to the error that is made from it. */
export function markLikeDecision(error: object, decision: OmegaSpendBudgetDecision): void {
  if (REACHED.has(decision)) REACHED.add(error);
}

export const isLimitReached = (error: object): boolean => REACHED.has(error);
