/**
 * Tell the launcher that this version starts: a full-screen chat has shown its first screen, or a chat in line mode is
 * ready. In a version that an update put beside the old one, the launcher counts a chat that ends with an error of its
 * own before this as a failed start, and goes back to the version before after two in a row
 * (scripts/launcher-env-file.mjs). Nothing listens anywhere else.
 */
const START_IS_GOOD = Symbol.for("omega.start-is-good");

export function startIsGood(): void {
  (globalThis as { readonly [START_IS_GOOD]?: () => void })[START_IS_GOOD]?.();
}

const START_FAILED = Symbol.for("omega.start-failed");

/** Tell it that the chat behind the first screen cannot be loaded. That screen says so and stays, so nothing else would. */
export function startFailed(error: unknown): void {
  (globalThis as { readonly [START_FAILED]?: (error: unknown) => void })[START_FAILED]?.(error);
}
