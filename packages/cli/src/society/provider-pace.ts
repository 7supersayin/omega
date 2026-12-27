/**
 * How many helpers of a chat ask one provider at the same time: the most that work at once (`how-many-at-once.ts`), and
 * where more may, a quarter more with every round that is answered. When it refuses a call for its rate or because it is overloaded, fewer ask, and nobody new until the wait is
 * over that it asked for; one call goes ahead, and when that one is answered the others follow.
 *
 * Most providers count by the minute. When few are refused where many were taken a moment before, it is not the number at
 * the same time: then no more go out in a minute than it has taken in one, and from time to time a few more, to see whether
 * it takes them now.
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
import { holdingBack } from "../chat/inner-waits.js";
import { readWithin } from "../chat/model-call-account.js";
import { isPlanUsedUp } from "../chat/retry-policy.js";
import { isSpentAccount } from "../providers/quota-failover.js";
import { MOST_AT_ONCE } from "./how-many-at-once.js";
import { standingStill } from "./person-wait.js";
import { afterTheFirstCall } from "./team-first-call.js";

/** The wait after a refusal that names none, and the longest one: it doubles while nobody is answered. */
const FIRST_REST_MS = 1_000;
const LONGEST_REST_MS = 20_000;
/** The longest wait of a refusal that is waited out here; the retry layer above ends a call that is asked to wait longer. */
const LONGEST_ASKED_MS = 60_000;
/** A minute, and a little more: its clock and this one do not begin at the same moment. */
const MINUTE_MS = 61_000;
/** So much more ask with every round that is answered: twice as many would be refused together at the limit. */
const FASTER = 1.25;
/** With fewer than this at the same time a refusal says nothing about a minute. */
const A_FEW = 4;
/** The others have just asked, and wait for the first word. */
const NEARLY_ALL = 0.75;
/** When the provider answered nobody for so long, those in line are told, and the team ends with what it has. */
const NO_ANSWER_MS = 5 * 60_000;
/** When nobody asked for so long, the next team begins as the first one did. */
const FORGETS_MS = 5 * 60_000;

/** One request under way. */
export interface Place {
  /** The first word of the answer is there: the provider takes calls, and nobody has to wait for the last one. */
  readonly answers: () => void;
  /** Gives the place back: with the error of the call, or without one when it was answered. It counts once. */
  readonly over: (error?: unknown) => void;
}

export interface ProviderPace {
  /** How many may ask at the same time now. */
  readonly places: () => number;
  /** How many may go out in a minute, when the provider has shown that it counts so. */
  readonly inAMinute: () => number | undefined;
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
  return (
    status === 529 || (status === 503 && /overload|capacity|busy|too many/iu.test(String(error)))
  );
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

/** How many ask at first, and at the most. */
interface PaceWidth {
  readonly first?: number;
  readonly most?: number;
}

export function createProviderPace({
  first = MOST_AT_ONCE,
  most = MOST_AT_ONCE,
}: PaceWidth = {}): ProviderPace {
  const now = Date.now;
  let places = first;
  let asking = 0;
  /** How many of them hear their answer now. */
  let answering = 0;
  /** How many were answered since `places` changed the last time. */
  let answered = 0;
  /** With how many at the same time it refused the last time. */
  let wall: number | undefined;
  /** When each call of the last minute went out that was not refused, in that order. */
  let sent: number[] = [];
  let inAMinute: number | undefined;
  let countsByMinute: "no" | "learns" | "known" = "no";
  /** So many more than that go out in the next minute, to see whether it takes them. */
  let more = 1;
  /** How many of `inAMinute` are such a try that no full minute has shown to be right yet. */
  let tried = 0;
  let raisedAt = 0;
  /** The most that were taken at the same time in the last minute. */
  let taken: { readonly atOnce: number; readonly at: number } = { atOnce: 0, at: 0 };
  let refusedAt = Number.NEGATIVE_INFINITY;
  /** Since when nobody was answered, and what the last one heard. */
  let refusedSince: number | undefined;
  let lastError: unknown;
  let isHopeless = false;
  let restMs = FIRST_REST_MS;
  let overAt = 0;
  let goesOnAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** After a rest one call goes ahead; the line stands until it is answered. */
  let ahead: "none" | "next" | "asks" = "none";
  const line = new Map<() => void, (error: unknown) => void>();

  /** After a long pause nothing is known any more: another day, another load. */
  const forget = (): void => {
    places = first;
    wall = undefined;
    inAMinute = undefined;
    countsByMinute = "no";
    lastError = undefined;
    refusedSince = undefined;
    isHopeless = false;
    ahead = "none";
    goesOnAt = 0;
    restMs = FIRST_REST_MS;
  };
  const lastMinute = (): number[] => {
    const from = now() - MINUTE_MS;
    const first = sent.findIndex((at) => at > from);
    if (first !== 0) sent = first < 0 ? [] : sent.slice(first);
    return sent;
  };
  /** When the next one may go out at the earliest, as far as the clock decides. */
  const nextAt = (): number => {
    // Only after the rest: until then some of those counted are still to be refused.
    if (countsByMinute === "learns" && now() >= goesOnAt) {
      countsByMinute = lastMinute().length > 0 ? "known" : "no";
      if (countsByMinute === "known") inAMinute = sent.length;
    }
    if (inAMinute === undefined || lastMinute().length < inAMinute) return goesOnAt;
    return Math.max(goesOnAt, sent[sent.length - inAMinute]! + MINUTE_MS);
  };
  const mayGo = (): boolean =>
    now() >= nextAt() && (ahead === "none" ? asking < places : ahead === "next");
  const move = (): void => {
    for (const go of line.keys()) {
      if (!mayGo()) break;
      line.delete(go);
      go();
    }
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const waitMs = nextAt() - now();
    if (line.size > 0 && waitMs > 0) timer = setTimeout(move, Math.ceil(waitMs));
  };
  const enter = (): Place => {
    const began = now();
    const goesAhead = ahead === "next";
    if (goesAhead) ahead = "asks";
    asking += 1;
    const mine = asking;
    sent.push(began);
    let isOver = false;
    let isAnswered = false;
    const answers = (): void => {
      if (isAnswered || isOver) return;
      isAnswered = true;
      answering += 1;
      isTaken(began, mine);
      move();
    };
    const over = (error?: unknown): void => {
      if (isOver) return;
      isOver = true;
      if (isAnswered) answering -= 1;
      if (error !== undefined && asksForLess(error)) {
        lastError = error;
        const place = sent.lastIndexOf(began);
        if (place >= 0) sent.splice(place, 1);
        // An overload is no count: 529 says nothing about a minute.
        refused(
          began,
          askedMs(error),
          modelErrorHttpStatus(error) === 429 ? mine : undefined,
          goesAhead,
        );
      } else if (error === undefined) {
        if (!isAnswered) isTaken(began, mine);
      } else if (goesAhead && ahead === "asks") ahead = "next"; // it was ended or broke off, and says nothing about the rate
      asking -= 1;
      overAt = now();
      move();
    };
    return { answers, over };
  };
  const takesCalls = (): void => {
    refusedSince = undefined;
    isHopeless = false;
    restMs = FIRST_REST_MS;
    // Whoever is answered shows that it answers: nobody has to go ahead any more.
    ahead = "none";
  };
  /** `among`: how many asked with it, when the refusal is one for the rate. */
  const refused = (
    began: number,
    asked: number | undefined,
    among: number | undefined,
    wentAhead: boolean,
  ): void => {
    // Those that went out together are refused together: that is one refusal, not two hundred.
    if (began > refusedAt || wentAhead) {
      const tookMore = now() - taken.at < MINUTE_MS ? taken.atOnce : 0;
      refusedAt = now();
      ahead = "next";
      if (inAMinute !== undefined) {
        // It was tried with more, or the provider takes fewer than it did in the first minute.
        inAMinute = Math.max(1, tried > 0 ? inAMinute - tried : Math.floor(inAMinute * 0.85));
      } else if (among !== undefined && tookMore >= A_FEW && among <= tookMore / 2) {
        countsByMinute = "learns";
      } else {
        const were = Math.min(places, asking);
        // The first refusal says nothing about how far it is too many; a later one is near the limit.
        places = Math.max(1, Math.floor(were * (wall === undefined ? 0.5 : 0.8)));
        wall = were;
      }
      tried = 0;
      more = 1;
      raisedAt = refusedAt;
      goesOnAt = refusedAt + (asked ?? restMs);
      restMs = Math.min(LONGEST_REST_MS, restMs * 2);
    }
    answered = 0;
    refusedSince ??= now();
    goesOnAt = Math.max(goesOnAt, now() + (asked ?? 0));
    if (goesOnAt - refusedSince <= NO_ANSWER_MS) return;
    isHopeless = true;
    const waited = [...line.values()];
    line.clear();
    for (const tell of waited) tell(lastError);
  };
  /** The provider answers a call, or begins to: long answers need not end before more can ask. */
  const isTaken = (began: number, among: number): void => {
    takesCalls();
    if (among >= taken.atOnce || now() - taken.at >= MINUTE_MS)
      taken = { atOnce: among, at: now() };
    if (began <= refusedAt) return;
    if (
      inAMinute !== undefined &&
      lastMinute().length >= inAMinute &&
      now() - raisedAt >= MINUTE_MS
    ) {
      // A whole minute was full and nobody was refused.
      inAMinute += more;
      tried = more;
      more *= 2;
      raisedAt = now();
    }
    answered += 1;
    // A full round was answered, or nearly all of them hear their answer at this moment.
    if (answered < places && answering < places * NEARLY_ALL) return;
    answered = 0;
    // Fast up to where it refused the last time, then one more with each round.
    const isNear = wall !== undefined && places >= wall;
    places = isNear ? places + 1 : Math.min(wall ?? most, Math.ceil(places * FASTER));
    if (places > most) places = most;
  };
  return {
    places: () => places,
    inAMinute: () => inAMinute,
    asking: () => asking,
    inLine: () => line.size,
    refusal: () => (lastError === undefined ? undefined : { error: lastError, goesOnAt: nextAt() }),
    take: (signal) => {
      if (signal?.aborted === true) return Promise.reject(reasonOf(signal));
      if (asking === 0 && line.size === 0 && now() - overAt > FORGETS_MS) forget();
      if (line.size === 0 && mayGo()) return Promise.resolve(enter());
      // One goes ahead from time to time; nobody else stands in a line that does not move.
      if (isHopeless && line.size > 0)
        return Promise.reject(markModelTransportFinal(lastError, true));
      return new Promise((resolve, reject) => {
        const stop = (): void => {
          if (!line.delete(go)) return;
          reject(reasonOf(signal!));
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
    let told = false;
    // A place that is free at once is no wait, and before the first refusal there is no reason to tell.
    const timer = setTimeout(() => {
      if (refusal === undefined) return;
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
  /**
   * Most providers of a chat send a refused request again themselves, and nothing above them hears of it. Such a try gives
   * its place back like any other, and goes out again when its turn has come.
   */
  const trying = async (request: ModelRequest) => {
    let place = await placeFor(request);
    const again = (error: unknown): Promise<void> | undefined => {
      if (!asksForLess(error)) return undefined;
      place.over(error);
      return inLineFor(request).then((next) => {
        place = next;
      });
    };
    return {
      step: <T>(step: () => T): T => holdingBack(again, step),
      answers: () => place.answers(),
      over: (error?: unknown) => place.over(error),
    };
  };
  const { generate, stream } = provider;
  provider.generate = async (request) => {
    if (!counts()) return await generate.call(provider, request);
    const call = await trying(request);
    try {
      const answer = await call.step(() => generate.call(provider, request));
      call.over();
      return answer;
    } catch (error) {
      call.over(error ?? new Error("The call failed."));
      throw error;
    }
  };
  if (stream === undefined) return provider;
  const inLine = async function* (request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const call = await trying(request);
    try {
      for await (const event of readWithin(call.step, () => stream.call(provider, request))) {
        // Whoever has the whole answer reads no further.
        if (event.kind === "model.stream.completed") call.over();
        else if (event.kind !== "model.stream.retracted") call.answers();
        yield event;
      }
      call.over();
    } catch (error) {
      call.over(error ?? new Error("The call failed."));
      throw error;
    } finally {
      call.over(new Error("Nobody read on.")); // counts only when nothing above did
    }
  };
  provider.stream = (request) => (counts() ? inLine(request) : stream.call(provider, request));
  return provider;
}
