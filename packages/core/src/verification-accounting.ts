import { noProgressMessage } from "./no-progress.js"; import type { JsonObject, RunOutput } from "./types.js";

/** Explicit non-pass receipts; absence leaves legacy non-verifier evaluation unchanged. */
export type NonPassingRunVerificationStatus = "abstained" | "deferred" | "deferred_to_official_grader";

export function runOutputNonPassingVerification(
  output: Pick<RunOutput, "metadata"> | undefined
): NonPassingRunVerificationStatus | undefined {
  const receipt = output?.metadata?.adversarialVerification;
  if (receipt === null || typeof receipt !== "object" || Array.isArray(receipt)) return undefined;
  const status = receipt.status;
  return status === "abstained" || status === "deferred" || status === "deferred_to_official_grader"
    ? status : undefined;
}

/** Why no judge may pass this run, whatever it scored: it was stopped before it finished, or its answer was not verified. */
export function nonPassingRunReason(output: RunOutput): string | undefined {
  const status = runOutputNonPassingVerification(output);
  return noProgressMessage(output) ?? (status === undefined ? undefined : `verification_${status}`);
}

/** Preserve the receipt in reduced reports; caller labels may not overwrite it. */
export function verificationAccountingMetadata(output: Pick<RunOutput, "metadata"> | undefined): JsonObject {
  const verificationStatus = runOutputNonPassingVerification(output);
  return verificationStatus === undefined ? {} : { verificationStatus };
}
