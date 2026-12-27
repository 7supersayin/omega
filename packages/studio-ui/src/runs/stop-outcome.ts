// What a refused stop of several runs says of each of them. The server stops every run it can and then answers with the first
// refusal, whose details name the runs that were stopped, the ones that had ended, and the ones it could not stop, each with why.

export interface StopOutcome {
  readonly cancelled: readonly string[];
  readonly skipped: readonly string[];
  readonly failed: readonly { readonly runId: string; readonly message: string }[];
}

/** What came of each run, or undefined for a refusal that does not say it (a run not found, a caller who may not, no answer). */
export function stopOutcomeOf(error: unknown): StopOutcome | undefined {
  const { details } = Object(error) as { readonly details?: Partial<StopOutcome> };
  return Array.isArray(details?.failed) ? (details as StopOutcome) : undefined;
}
