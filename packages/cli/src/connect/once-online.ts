/** A step of a sign-in that goes on by itself when the network is back. */
import { ownField } from "../own-fields.js";

/** The computer reached nobody, so the request did not arrive anywhere and can be sent again. */
const NOBODY_REACHED: ReadonlySet<unknown> = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const PAUSES_MS = [2_000, 4_000, 8_000, 15_000];
const GIVES_UP_AFTER_MS = 300_000;

export function reachedNobody(error: unknown): boolean {
  for (let at = error, depth = 0; at instanceof Error && depth < 5; depth += 1) {
    if (NOBODY_REACHED.has(ownField(at, "code"))) return true;
    const cause: unknown = ownField(at, "cause");
    const several: unknown = ownField(at, "errors");
    if (Array.isArray(several) && several.some((one) => NOBODY_REACHED.has(ownField(one, "code"))))
      return true;
    at = cause;
  }
  return false;
}

/**
 * Asks, and asks again with longer and longer pauses while nobody can be reached. `waits` gets the time of the next try, and undefined once
 * it goes on. After five minutes, or once `signal` stops the sign-in, the last error stands.
 */
export async function onceOnline<T>(
  ask: () => Promise<T>,
  options: {
    readonly waits: (nextTryAt: number | undefined) => void;
    readonly signal?: AbortSignal | undefined;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
  },
): Promise<T> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  const stopped = new Promise<void>((done) => {
    options.signal?.addEventListener("abort", () => done(), { once: true });
  });
  const isStopped = (): boolean => options.signal?.aborted === true;
  const began = now();
  for (let tries = 0; ; tries += 1) {
    try {
      const answer = await ask();
      if (tries > 0) options.waits(undefined);
      return answer;
    } catch (error) {
      const pause = PAUSES_MS[Math.min(tries, PAUSES_MS.length - 1)]!;
      const isOver = isStopped() || now() + pause - began > GIVES_UP_AFTER_MS;
      if (isOver || !reachedNobody(error)) {
        if (tries > 0) options.waits(undefined);
        throw error;
      }
      options.waits(now() + pause);
      await Promise.race([sleep(pause), stopped]);
      if (isStopped()) throw error;
    }
  }
}
