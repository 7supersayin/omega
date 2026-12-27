/**
 * The helpers of a team are told the same for more than ten thousand words: what Omega is, and what each tool does. A
 * provider keeps that for the next request, at a tenth of the price or less, but only once the first answer has begun. Two
 * hundred requests in the same second all pay for it in full, and some providers take double for keeping it. So the first
 * request of a team goes ahead, and the others follow when its answer begins. They get ready meanwhile. Not in a small team
 * whose helpers can ask each other: each of them is told other names, so nothing is the same.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** A slow first answer holds nobody longer than this. */
const LONGEST_MS = 6_000;

interface FirstCall {
  begun: boolean;
  isOut: boolean;
  readonly answers: Promise<void>;
  readonly begin: () => void;
}

const team = new AsyncLocalStorage<FirstCall | undefined>();

/** Runs the work of a team: its first request to the model goes ahead of the others. */
export function firstCallGoesAhead<T>(work: () => T): T {
  let begin = (): void => {};
  const answers = new Promise<void>((resolve) => (begin = resolve));
  const first: FirstCall = {
    begun: false,
    isOut: false,
    answers,
    begin: () => {
      first.begun = true;
      begin();
    },
  };
  return team.run(first, work);
}

/**
 * For a request to the model: comes back when it may go out. Whoever gets a function is the first, and calls it when the
 * answer begins, or when there is none.
 */
export async function afterTheFirstCall(signal?: AbortSignal): Promise<(() => void) | undefined> {
  const first = team.getStore();
  if (first === undefined || first.begun) return undefined;
  if (!first.isOut) {
    first.isOut = true;
    // It may never answer: then the others go all the same.
    setTimeout(first.begin, LONGEST_MS).unref?.();
    return first.begin;
  }
  if (signal?.aborted === true) return undefined;
  await new Promise<void>((resolve) => {
    const go = (): void => {
      signal?.removeEventListener("abort", go);
      resolve();
    };
    signal?.addEventListener("abort", go, { once: true });
    void first.answers.then(go);
  });
  return undefined;
}
