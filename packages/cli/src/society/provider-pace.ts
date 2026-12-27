/**
 * How many helpers ask one provider at the same time. All that may work, until it refuses a call for its rate or because
 * it is overloaded. Then half as many, and nobody new until the wait is over that it asked for; one call goes ahead, and
 * when that one is answered the others follow. With every round that is answered it is half as many more, until all of
 * them ask again.
 *
 * Without it two hundred helpers were refused together, waited alone, came back together, and the first gave up after 90
 * seconds. Only calls of helpers pass here: the chat's own answer never stands behind them.
 */
import {
  markModelTransportFinal,
  modelErrorHttpStatus,
  type ModelProvider,
  type ModelRequest,
  type ModelRetryOptions,
  type ModelStreamEvent,
} from "@omega/core";
import { isPlanUsedUp } from "../chat/retry-policy.js";
import { isSpentAccount } from "../providers/quota-failover.js";
import { standingStill } from "./person-wait.js";
import { afterTheFirstCall } from "./team-first-call.js";

/** The wait after a refusal that names none, and the longest one: it doubles while nobody is answered. */
const FIRST_REST_MS = 1_000;
const LONGEST_REST_MS = 20_000;
/** The longest wait of a refusal that is waited out here; the retry layer above ends a call that is asked to wait longer. */
const LONGEST_ASKED_MS = 60_000;
/** When the provider answered nobody for so long, those in line are told, and the team ends with what it has. */
const NO_ANSWER_MS = 5 * 60_000;

/** One request under way. */
export interface Place {
  /** The first word of the answer is there: the provider takes calls, and nobody has to wait for the last one. */
  readonly answers: () => void;
  /** Gives the place back: with the error of the call, or without one when it was answered. It counts once. */
  readonly over: (error?: unknown) => void;
}

export interface ProviderPace {
  /** How many may ask at the same time now; `Infinity` while the provider refused nobody. */
  readonly places: () => number;
  /** How many ask now, and how many stand in line for a place. */
  readonly asking: () => number;
  readonly inLine: () => number;
  /** What the last refusal said, and when the next one goes ahead, in milliseconds since 1970. */
  readonly refusal: () => { readonly error: unknown; readonly goesOnAt: number } | undefined;
  readonly take: (signal?: AbortSignal) => Promise<Place>;
}

/** Whether the provider wants fewer calls. Not an account without credit, nor a plan that is used up: waiting helps neither. */
export function asksForLess(error: unknown): boolean {
  const status = modelErrorHttpStatus(error);
  if (status === 429) return !isPlanUsedUp(error) && !isSpentAccount(error);
  return status === 529 || (status === 503 && /overload|capacity|busy|too many/iu.test(String(error)));
}

/** The wait that the provider named. */
function askedMs(error: unknown): number | undefined {
  let one: unknown = error;
  for (let depth = 0; depth < 5 && typeof one === "object" && one !== null; depth += 1) {
    const { retryAfterMs, cause } = one as { retryAfterMs?: unknown; cause?: unknown };
    if (typeof retryAfterMs === "number" && retryAfterMs >= 0)
      return Math.min(retryAfterMs, LONGEST_ASKED_MS);
    one = cause;
  }
  return undefined;
}

export function createProviderPace(now: () => number = Date.now): ProviderPace {
  let places = Number.POSITIVE_INFINITY;
  let asking = 0;
  /** The most that asked at once since the last refusal: what the provider can do is known only up to there. */
  let answered = 0;
  let refusedAt = Number.NEGATIVE_INFINITY;
  let restMs = FIRST_REST_MS;
  /** With how many it refused the last time, and whether it answered a call that came after that. */
  let wall: number | undefined;
  let hadAnswer = true;
  let goesOnAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** One call goes ahead after a rest; the line stands until it is over. */
  let ahead: "none" | "next" | "asks" = "none";
  const line = new Map<() => void, (error: unknown) => void>();
  let lastError: unknown;
  /** Since when nobody was answered. */
  let refusedSince: number | undefined;
  let isHopeless = false;

  const mayGo = (): boolean =>
    now() >= goesOnAt && (ahead === "none" ? asking < places : ahead === "next");
  const move = (): void => {
    if (line.size > 0 && now() < goesOnAt) {
      timer ??= setTimeout(
        () => {
          timer = undefined;
          move();
        },
        Math.max(1, goesOnAt - now()),
      );
      return;
    }
    for (const go of line.keys()) {
      if (!mayGo()) return;
      line.delete(go);
      go();
    }
  };
  const enter = (): Place => {
    const began = now();
    const goesAhead = ahead === "next";
    if (goesAhead) ahead = "asks";
    asking += 1;
    let isOver = false;
    let isAnswered = false;
    const answers = (): void => {
      if (isAnswered || isOver) return;
      isAnswered = true;
      takesCalls();
      move();
    };
    const over = (error?: unknown): void => {
      if (isOver) return;
      isOver = true;
      if (error !== undefined && asksForLess(error)) {
        lastError = error;
        refused(began, askedMs(error), goesAhead);
      }
      else if (error === undefined) wasAnswered(began);
      else if (goesAhead && ahead === "asks") ahead = "next"; // it was ended or broke off, and says nothing about the rate
      asking -= 1;
      move();
    };
    return { answers, over };
  };
  const takesCalls = (): void => {
    refusedSince = undefined;
    isHopeless = false;
    // Whoever is answered shows that it answers: nobody has to go ahead any more.
    ahead = "none";
  };
  const refused = (began: number, asked: number | undefined, wentAhead: boolean): void => {
    // Those that went out together are refused together: that is one refusal, not two hundred.
    if (began > refusedAt || wentAhead) {
      const were = Math.min(places, asking);
      // The first refusal says nothing about how far it is too many; a later one is near the limit.
      places = Math.max(1, Math.floor(were * (wall === undefined ? 0.5 : 0.8)));
      wall = were;
      restMs = hadAnswer ? FIRST_REST_MS : Math.min(LONGEST_REST_MS, restMs * 2);
      hadAnswer = false;
      refusedAt = now();
      ahead = "next";
      goesOnAt = refusedAt + (asked ?? restMs);
    }
    answered = 0;
    refusedSince ??= now();
    goesOnAt = Math.max(goesOnAt, now() + (asked ?? 0));
    if (goesOnAt - refusedSince > NO_ANSWER_MS) {
      isHopeless = true;
      const waited = [...line.values()];
      line.clear();
      for (const tell of waited) tell(lastError);
    }
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const wasAnswered = (began: number): void => {
    takesCalls();
    if (places === Number.POSITIVE_INFINITY) return;
    if (began <= refusedAt) return;
    hadAnswer = true;
    answered += 1;
    if (answered < places) return;
    answered = 0;
    // Fast up to where it refused the last time, then one more with each round.
    places = wall !== undefined && places < wall ? Math.min(wall, Math.ceil(places * 1.5)) : places + 1;
    // Everybody who wants to ask has a place, and nobody was refused: the limit is not in sight any more.
    if (line.size === 0 && asking < places / 2) {
      places = Number.POSITIVE_INFINITY;
      wall = undefined;
    }
  };
  return {
    places: () => places,
    asking: () => asking,
    inLine: () => line.size,
    refusal: () => (lastError === undefined ? undefined : { error: lastError, goesOnAt }),
    take: (signal) => {
      if (signal?.aborted === true) return Promise.reject(reasonOf(signal));
      if (line.size === 0 && mayGo()) return Promise.resolve(enter());
      // One goes ahead from time to time; nobody else stands in a line that does not move.
      if (isHopeless && line.size > 0) return Promise.reject(markModelTransportFinal(lastError, true));
      return new Promise((resolve, reject) => {
        const stop = (): void => {
          if (!line.delete(go)) return;
          reject(reasonOf(signal!));
          // The one who was to go ahead has left: the next one does.
          move();
        };
        const go = (): void => {
          signal?.removeEventListener("abort", stop);
          resolve(enter());
        };
        line.set(go, (error) => {
          signal?.removeEventListener("abort", stop);
          reject(markModelTransportFinal(error, true));
        });
        signal?.addEventListener("abort", stop, { once: true });
        move();
      });
    },
  };
}

const reasonOf = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("The helper was ended.", "AbortError");

/**
 * `provider` with every single request that `counts` in the line of its pace. It has to stand below the retries, so that a
 * call that waits to be sent again holds no place. The methods of `provider` are replaced: give one of your own. `tell` hears
 * of a call that stands in line as of one that waits to be sent again. The time of a helper stands still meanwhile.
 */
export function withProviderPace(
  provider: ModelProvider,
  counts: () => boolean,
  tell: Pick<ModelRetryOptions, "onRetry" | "onRetryResume"> = {},
  pace = createProviderPace(),
): ModelProvider {
  const placeFor = async (request: ModelRequest): Promise<Place> => {
    const itAnswers = await afterTheFirstCall(request.signal);
    if (itAnswers === undefined) return await inLineFor(request);
    try {
      const place = await inLineFor(request);
      return {
        answers: () => {
          itAnswers();
          place.answers();
        },
        over: (error) => {
          itAnswers();
          place.over(error);
        },
      };
    } catch (error) {
      itAnswers();
      throw error;
    }
  };
  const inLineFor = async (request: ModelRequest): Promise<Place> => {
    const refusal = pace.refusal();
    if (refusal === undefined || pace.places() === Number.POSITIVE_INFINITY)
      return await pace.take(request.signal);
    let told = false;
    // A place that is free at once is no wait.
    const timer = setTimeout(() => {
      told = true;
      const delayMs = Math.max(1_000, refusal.goesOnAt - Date.now());
      tell.onRetry?.({ attempt: 1, delayMs, error: refusal.error, request });
    }, 100);
    try {
      return await standingStill(() => pace.take(request.signal));
    } finally {
      clearTimeout(timer);
      if (told) tell.onRetryResume?.({ attempt: 1, request });
    }
  };
  const { generate, stream } = provider;
  provider.generate = async (request) => {
    if (!counts()) return await generate.call(provider, request);
    const place = await placeFor(request);
    try {
      const answer = await generate.call(provider, request);
      place.over();
      return answer;
    } catch (error) {
      place.over(error ?? new Error("The call failed."));
      throw error;
    }
  };
  if (stream === undefined) return provider;
  const inLine = async function* (request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const place = await placeFor(request);
    try {
      for await (const event of stream.call(provider, request)) {
        if (event.kind !== "model.stream.completed") place.answers();
        yield event;
      }
      place.over();
    } catch (error) {
      place.over(error ?? new Error("The call failed."));
      throw error;
    } finally {
      place.over(new Error("Nobody read on.")); // counts only when nothing above did
    }
  };
  provider.stream = (request) => (counts() ? inLine(request) : stream.call(provider, request));
  return provider;
}
