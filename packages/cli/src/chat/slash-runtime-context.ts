/**
 * The only per-dispatch state the registry cannot close over. Built-ins usually finish inside their
 * handlers; governed extension commands set `pendingTurnInput` so the main loop can run a normal model
 * turn with the extension prompt.
 */
export interface ChatSlashRuntimeContext {
  /** Present only on the post-turn monitor's own /compact dispatch. */
  readonly autoCompactionSignal?: AbortSignal;
  pendingTurnInput: string | undefined;
  /** The pending prompt already has its user row in history (used by /retry --replace). */
  replaceLatestTurn?: boolean | undefined;
}
