// In a file of its own: the first screen says how long something takes and needs nothing else of live-activity.ts.
/** `12s` · `1m 04s` · `1h 02m`. Negative and non-finite inputs read as `0s`. */
export function formatActivityElapsed(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  if (total < 60) return `${total}s`;
  if (total < 3600) return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
  return `${Math.floor(total / 3600)}h ${String(Math.floor((total % 3600) / 60)).padStart(2, "0")}m`;
}

const OWN_TIME = /^No (?:answer|sign|new words)\b.* for (?:\d+[hms] ?)+(?:,|$)|, no sign for [\dhms ]+$/u;
/** Whether these words say how long nothing has come: then no other time stands beside them. */
export const hasOwnTime = (words: string): boolean => OWN_TIME.test(words);
