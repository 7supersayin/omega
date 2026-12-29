/**
 * The helpers of a team get ready one behind the other, two at a time.
 *
 * Getting a helper ready is work of Omega's own: what it is told, what is remembered for it, which rules hold. When all of
 * them do it at once, each is in the way of the others, the first request leaves only when almost all are ready, and a key
 * the person presses waits for all of them. In a row the first helper asks its model at once and the last one as early as
 * before. Nobody waits for an answer of a model here: the next one begins as soon as this one has asked.
 */

/** So many get ready at the same time. */
const AT_ONCE = 2;
/** A helper that needs longer before its first request, for a look at a disk that sleeps, holds nobody up. */
const LONGEST_MS = 100;

export interface TeamStarts {
  /** Comes back when it is this helper's turn to get ready, or when `ends` ends the team. */
  readonly begin: (helper: string, ends?: AbortSignal) => Promise<void>;
  /** This helper has asked its model, or it is over: the next one begins. */
  readonly ready: (helper: string) => void;
}

export function createTeamStarts(atOnce = AT_ONCE, longestMs = LONGEST_MS): TeamStarts {
  let free = atOnce;
  const waiting = new Set<() => void>();
  const gettingReady = new Map<string, ReturnType<typeof setTimeout>>();
  const next = (): void => {
    const [first] = waiting;
    if (first === undefined) {
      free += 1;
      return;
    }
    waiting.delete(first);
    // Not in the same breath: between two helpers the screen takes its keys.
    setImmediate(first);
  };
  const ready = (helper: string): void => {
    const timer = gettingReady.get(helper);
    if (timer === undefined) return;
    clearTimeout(timer);
    gettingReady.delete(helper);
    next();
  };
  return {
    ready,
    begin: async (helper, ends) => {
      const isOver = (): boolean => ends?.aborted === true;
      if (isOver() || gettingReady.has(helper)) return;
      if (free > 0) free -= 1;
      else {
        const itsTurn = await new Promise<boolean>((resolve) => {
          const stop = (): void => {
            if (waiting.delete(go)) resolve(false);
          };
          const go = (): void => {
            ends?.removeEventListener("abort", stop);
            resolve(true);
          };
          waiting.add(go);
          ends?.addEventListener("abort", stop, { once: true });
        });
        if (!itsTurn) return;
        if (isOver()) {
          next();
          return;
        }
      }
      const timer = setTimeout(() => ready(helper), longestMs);
      timer.unref?.();
      gettingReady.set(helper, timer);
    },
  };
}
