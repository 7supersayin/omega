/**
 * How many helpers of a chat ask one provider at the same time: the most that work at once (`how-many-at-once.ts`), and
 * fewer when it refuses calls for their rate or because it is overloaded.
 *
 * - One refusal now and then is no limit: only that call waits, and one fewer asks. With every round that is answered more ask again.
 * - When several are refused, nobody new goes out until the wait is over that it asked for. Then one call goes ahead. When that
 *   one is taken, as many follow as it had taken before.
 * - When those that go ahead are refused again and again although few are at work, it counts by the minute: then no more go out in a
 *   minute than it has taken in one. From time to time one more does, and when it is taken they go faster at once.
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
import { namedWaitMs } from "../chat/usage-limit-error.js";
import { isSpentAccount } from "../providers/quota-failover.js";
import { MOST_AT_ONCE } from "./how-many-at-once.js";
import { standingStill } from "./person-wait.js";
import { afterTheFirstCall } from "./team-first-call.js";

/** So many ask at first. More follow with every round that the provider answers. */
const DEFAULT_PACE_WIDTH = 32;

/** The wait after a refusal that names none, and the longest one: it doubles while nobody is answered. */
const FIRST_REST_MS = 1_000;
const LONGEST_REST_MS = 20_000;
/** The longest wait of a refusal that is waited out here; the retry layer above ends a call that is asked to wait longer. */
const LONGEST_ASKED_MS = 60_000;
/** Who is asked to wait so long is told of a clock, not of too many at this moment. */
const A_LONG_WAIT_MS = 5_000;
/** A minute, and a little more: its clock and this one do not begin at the same moment. */
const MINUTE_MS = 61_000;
/** A refusal comes at once. Whoever is out for so long was taken, also without a word. */
const NO_REFUSAL_AFTER_MS = 3_000;
/** When a minute is full, one more goes out after so long, and after twice as long each time that one is refused. */
const FIRST_TRY_MS = 5_000;
const LONGEST_TRY_MS = 40_000;
/** Consecutive non-refused requests required for each additive RPM recovery step toward a configured ceiling. */
const RPM_RECOVERY_STREAK = 4;
/** So many refusals one after the other are no chance: then all rest. So they do when fewer calls than `LOOKS_AT` are known. */
const IN_A_ROW = 3;
const LOOKS_AT = 8;
/** Refusals now and then leave so many at work: with four at a time and no pace a team was never slower than that. */
const FEWEST = 4;
/** After a refusal with one more than it took before, so many full rounds have to be answered before one more asks. */
const ROUNDS_AT_THE_WALL = 2;
/** So much more ask with every round that is answered, as long as it has refused nobody. */
const FASTER = 1.25;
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
  /**
   * Gives the place back: with the error of the call, or without one when it was answered. It counts once. True when it was
   * refused and had gone out as a try, ahead of others in line or as one more than was taken before: that counts for nobody.
   * With nobody in line it went out for itself, and counts like any other.
   */
  readonly over: (error?: unknown) => boolean;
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
    if (one instanceof Error) {
      const named = namedWaitMs(one);
      if (named > 0) return Math.min(named, LONGEST_ASKED_MS);
    }
    one = cause;
  }
  return undefined;
}

/** How many ask at first, and at the most. */
interface PaceWidth {
  readonly first?: number;
  readonly most?: number;
  /** Optional rolling provider limit. When supplied, calls are admitted by a shared token window. */
  readonly ratePerMinute?: number;
}

export function createProviderPace({
  first = DEFAULT_PACE_WIDTH,
  most = DEFAULT_PACE_WIDTH,
  ratePerMinute,
}: PaceWidth = {}): ProviderPace {
  const now = Date.now;
  const configuredRate =
    typeof ratePerMinute === "number" && Number.isFinite(ratePerMinute) && ratePerMinute > 0
      ? Math.max(1, Math.floor(ratePerMinute))
      : undefined;
  let places = first;
  /** So many were taken at the same time when it refused the last time: up to there it goes fast again, then with care. */
  let wall: number | undefined;
  let step = 1;
  let rounds = 1;
  let asking = 0;
  /** How many of them hear their answer now. */
  let answering = 0;
  /** How many were answered since `places` grew the last time. */
  let answered = 0;
  /** The last calls, one after the other: whether each was refused. */
  let last: boolean[] = [];
  /** When each call of the last minute went out that was not refused, in that order. */
  let sent: number[] = [];
  let expired = 0;
  // A configured limit is a rolling token window from the first request. This keeps a known
  // 100-rpm provider from receiving a burst of retries while retaining the 32-way fast path
  // for providers whose limit is not known yet.
  let inAMinute: number | undefined = configuredRate;
  /** One more than that goes out from time to time. When it is taken, more may go out, and the next try comes soon. */
  let tryAt = configuredRate === undefined ? 0 : Number.POSITIVE_INFINITY;
  let tryGapMs = FIRST_TRY_MS;
  let tryWins = 1;
  let isTrying = false;
  let rpmSuccessStreak = 0;
  /** The rest after a refusal: since when, and how many were at work before it. */
  let restSince = Number.NEGATIVE_INFINITY;
  let before = first;
  let took = 0;
  let restMs = FIRST_REST_MS;
  /** How many that went ahead were refused, one after the other. */
  let aheadRefused = 0;
  /** Since when nobody was answered, and what the last one heard. */
  let refusedSince: number | undefined;
  let lastError: unknown;
  let isHopeless = false;
  let overAt = 0;
  let goesOnAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** After a rest one call goes ahead; the line stands until it is taken. */
  let ahead: "none" | "next" | "asks" = "none";
  const line = new Map<() => void, (error: unknown) => void>();

  /** After a long pause nothing is known any more: another day, another load. */
  const forget = (): void => {
    places = first;
    wall = undefined;
    step = 1;
    rounds = 1;
    answered = 0;
    last = [];
    inAMinute = configuredRate;
    tryAt = configuredRate === undefined ? 0 : Number.POSITIVE_INFINITY;
    tryGapMs = FIRST_TRY_MS;
    tryWins = 1;
    isTrying = false;
    rpmSuccessStreak = 0;
    lastError = undefined;
    refusedSince = undefined;
    isHopeless = false;
    ahead = "none";
    aheadRefused = 0;
    goesOnAt = 0;
    restMs = FIRST_REST_MS;
  };
  // Expire on admission even before learning a rate. Advance a cursor instead of copying
  // the whole window every time one request expires on a long-running chat.
  const lastMinute = (): number => {
    const from = now() - MINUTE_MS;
    while (expired < sent.length && sent[expired]! <= from) expired += 1;
    if (expired > 0 && expired * 2 >= sent.length) {
      sent = sent.slice(expired);
      expired = 0;
    }
    return sent.length - expired;
  };
  const isMinuteFull = (): boolean => inAMinute !== undefined && lastMinute() >= inAMinute;
  /** When the next one may go out at the earliest, as far as the clock decides. */
  const nextAt = (): number => {
    if (inAMinute === undefined || !isMinuteFull()) return goesOnAt;
    const hasRoomAt = sent[sent.length - inAMinute]! + MINUTE_MS;
    return Math.max(goesOnAt, isTrying ? hasRoomAt : Math.min(hasRoomAt, tryAt));
  };
  const mayGo = (): boolean => asking < places && ahead !== "asks" && now() >= nextAt();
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
    const isTry = isMinuteFull();
    if (isTry) isTrying = true;
    asking += 1;
    const isOneMore = wall !== undefined && asking > wall;
    if (inAMinute === undefined) lastMinute();
    sent.push(began);
    let isOver = false;
    let isAnswered = false;
    let isTaken = false;
    /** It was not refused: it has a word, or it is out for so long that no refusal comes any more. */
    const taken = (): void => {
      if (isTaken) return;
      isTaken = true;
      clearTimeout(notRefused);
      refusedSince = undefined;
      isHopeless = false;
      last = [...last.slice(1 - LOOKS_AT), false];
      if (goesAhead) opens();
      if (isTry) tryWon();
      else if (
        configuredRate !== undefined &&
        inAMinute !== undefined &&
        inAMinute < configuredRate
      ) {
        rpmSuccessStreak += 1;
        if (rpmSuccessStreak >= RPM_RECOVERY_STREAK) {
          rpmSuccessStreak = 0;
          const recoveryStep = Math.max(1, Math.ceil(configuredRate / 10));
          inAMinute = Math.min(configuredRate, inAMinute + recoveryStep);
          if (inAMinute >= configuredRate) {
            tryAt = Number.POSITIVE_INFINITY;
            tryWins = 1;
            tryGapMs = FIRST_TRY_MS;
          }
        }
      }
    };
    // Whoever thinks for a minute before the first word holds nobody up: a refusal comes at once.
    const notRefused =
      goesAhead || isTry
        ? setTimeout(() => {
            taken();
            move();
          }, NO_REFUSAL_AFTER_MS)
        : undefined;
    notRefused?.unref?.();
    const hears = (): void => {
      taken();
      if (began > restSince) grows();
    };
    return {
      answers: () => {
        if (isAnswered || isOver) return;
        isAnswered = true;
        answering += 1;
        hears();
        move();
      },
      over: (error) => {
        if (isOver) return false;
        isOver = true;
        clearTimeout(notRefused);
        if (isAnswered) answering -= 1;
        if (isTry && !isTaken) isTrying = false;
        if (error !== undefined && asksForLess(error)) {
          lastError = error;
          const place = sent.lastIndexOf(began);
          if (place >= expired) sent.splice(place, 1);
          refused(began, error, {
            wentAhead: goesAhead && !isTaken,
            wasTry: isTry && !isTaken,
            isOneMore,
          });
        } else if (error === undefined) {
          if (!isAnswered) hears();
        } else if (!isTaken && goesAhead) ahead = "next"; // it was ended or broke off, and says nothing about the rate
        const stoodForOthers = line.size > 0;
        asking -= 1;
        overAt = now();
        move();
        return (
          stoodForOthers &&
          !isHopeless &&
          error !== undefined &&
          asksForLess(error) &&
          (goesAhead || isTry || isOneMore)
        );
      },
    };
  };
  /** The one that went ahead was taken: the others follow. */
  const opens = (): void => {
    ahead = "none";
    aheadRefused = 0;
    restMs = FIRST_REST_MS;
    last = [];
    answered = 0;
  };
  const armMinuteRecovery = (): void => {
    if (configuredRate === undefined || inAMinute === undefined || inAMinute >= configuredRate)
      return;
    tryWins = 1;
    tryGapMs = FIRST_TRY_MS;
    tryAt = now() + tryGapMs;
  };
  /** One more than a full minute was taken: it takes more than was thought. */
  const tryWon = (): void => {
    isTrying = false;
    if (inAMinute !== undefined) {
      const next = Math.max(inAMinute, lastMinute()) + tryWins - 1;
      inAMinute = configuredRate === undefined ? next : Math.min(configuredRate, next);
    }
    if (configuredRate !== undefined && inAMinute !== undefined && inAMinute >= configuredRate) {
      tryAt = Number.POSITIVE_INFINITY;
      tryWins = 1;
      tryGapMs = FIRST_TRY_MS;
      rpmSuccessStreak = 0;
      return;
    }
    tryWins *= 2;
    tryGapMs = FIRST_TRY_MS;
    tryAt = now();
  };
  const refused = (
    began: number,
    error: unknown,
    {
      wentAhead,
      wasTry,
      isOneMore,
    }: Readonly<Record<"wentAhead" | "wasTry" | "isOneMore", boolean>>,
  ): void => {
    const asked = askedMs(error);
    rpmSuccessStreak = 0;
    refusedSince ??= now();
    last = [...last.slice(1 - LOOKS_AT), true];
    if (wentAhead) {
      aheadRefused += 1;
      ahead = "next";
      // A provider that names next to no wait and still takes nobody is asked less and less often.
      goesOnAt = now() + (aheadRefused > 1 ? Math.max(asked ?? 0, restMs) : (asked ?? restMs));
      restMs = Math.min(LONGEST_REST_MS, restMs * 2);
      // Few are at work, and still it takes nobody: it is not the number at the same time. An overload says nothing of a minute.
      const isLong = (asked ?? 0) >= A_LONG_WAIT_MS;
      if (modelErrorHttpStatus(error) === 429 && aheadRefused >= (isLong ? 1 : 3)) learnsMinute();
    } else if (wasTry) {
      tryWins = 1;
      tryGapMs = Math.min(LONGEST_TRY_MS, tryGapMs * 2);
      tryAt = now() + tryGapMs;
    } else if (began <= restSince) {
      // Those that went out together are refused together: that is one refusal, not two hundred. The others were taken.
      took -= 1;
      fewer(took);
      goesOnAt = Math.max(goesOnAt, now() + (asked ?? 0));
    } else if (
      last.length >= LOOKS_AT &&
      !last.slice(-IN_A_ROW).every(Boolean) &&
      (asked ?? 0) < A_LONG_WAIT_MS
    ) {
      // One now and then: only that call waits, and one fewer asks at the same time.
      if (inAMinute !== undefined && lastMinute() >= inAMinute - 1) {
        inAMinute = Math.max(1, lastMinute());
        armMinuteRecovery();
      }
      fewer(places - 1);
      rounds = isOneMore ? ROUNDS_AT_THE_WALL : 1;
    } else {
      restSince = now();
      before = Math.max(places, asking);
      took = asking - 1;
      fewer(took);
      ahead = "next";
      aheadRefused = 0;
      goesOnAt = now() + (asked ?? restMs);
      restMs = Math.min(LONGEST_REST_MS, restMs * 2);
    }
    if (Math.max(goesOnAt, now()) - refusedSince <= NO_ANSWER_MS) return;
    isHopeless = true;
    const waited = [...line.values()];
    line.clear();
    for (const tell of waited) tell(lastError);
  };
  const fewer = (many: number): void => {
    places = Math.min(places, Math.max(FEWEST, many));
    wall = many > 0 ? places : Math.ceil(before / 2);
    step = 1;
    answered = 0;
  };
  /** Most providers count by the minute: then no more go out in one than it has taken in the last. */
  const learnsMinute = (): void => {
    const many = lastMinute();
    if (many === 0) return; // it takes nothing at all
    inAMinute = configuredRate === undefined ? many : Math.min(configuredRate, many);
    places = before;
    wall = undefined;
    opens();
    goesOnAt = now();
    tryWins = 1;
    tryGapMs = FIRST_TRY_MS;
    tryAt =
      configuredRate !== undefined && inAMinute >= configuredRate
        ? Number.POSITIVE_INFINITY
        : now() + tryGapMs;
  };
  const grows = (): void => {
    answered += 1;
    // A full round was answered, or nearly all of them hear their answer at this moment: long answers need not end first.
    const isAtTheWall = wall !== undefined && places >= wall;
    if (answered < places * (isAtTheWall ? rounds : 1) && answering < places * NEARLY_ALL) return;
    answered = 0;
    if (wall === undefined) places = Math.ceil(places * FASTER);
    else if (places < wall) places = Math.min(wall, places * 2);
    else {
      places += step;
      step *= 2;
    }
    places = Math.min(places, most);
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
          if (line.size === 0) move();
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
  tell: Pick<ModelRetryOptions, "onRetry" | "onRetryResume"> & {
    /** Whether the call stands in line because of a refusal: its helper does not work then. */
    readonly onLine?: (request: ModelRequest, waits: boolean) => void;
  } = {},
  pace = createProviderPace(),
  retries = true,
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
          return place.over(error);
        },
      };
    } catch (error) {
      itAnswers();
      throw error;
    }
  };
  const waiting = new Set<() => void>();
  let everySecond: ReturnType<typeof setInterval> | undefined;
  const inLineFor = async (request: ModelRequest): Promise<Place> => {
    let toldFor: number | undefined;
    let isTold = false;
    // A place that is free at once is no wait, and before the first refusal there is no reason to tell. How long it lasts can
    // change: only after some refusals it is known that the provider counts by the minute.
    const say = (): void => {
      const refusal = pace.refusal();
      if (refusal === undefined) return;
      if (!isTold) tell.onLine?.(request, true);
      isTold = true;
      const now = Date.now();
      const { goesOnAt } = refusal;
      if (goesOnAt <= now) {
        // No clock says when: it waits until one of the others is answered.
        if (toldFor !== undefined) tell.onRetryResume?.({ attempt: 1, request });
        toldFor = undefined;
      } else if (toldFor === undefined || Math.abs(toldFor - goesOnAt) >= 1_000) {
        toldFor = goesOnAt;
        tell.onRetry?.({ attempt: 1, delayMs: goesOnAt - now, error: refusal.error, request });
      }
    };
    const timer =
      pace.asking() < pace.places() &&
      pace.inLine() === 0 &&
      pace.inAMinute() === undefined &&
      pace.refusal() === undefined
        ? undefined
        : setTimeout(() => {
            say();
            waiting.add(say);
            everySecond ??= setInterval(() => waiting.forEach((one) => one()), 1_000);
            everySecond.unref?.();
          }, 100);
    try {
      return await standingStill(() => pace.take(request.signal));
    } finally {
      clearTimeout(timer);
      waiting.delete(say);
      if (waiting.size === 0) {
        clearInterval(everySecond);
        everySecond = undefined;
      }
      if (toldFor !== undefined) tell.onRetryResume?.({ attempt: 1, request });
      if (isTold) tell.onLine?.(request, false);
    }
  };
  /**
   * Most providers of a chat send a refused request again themselves, and nothing above them hears of it. Such a try gives
   * its place back like any other, and goes out again when its turn has come. `over`: never what a one-key gateway may have run.
   */
  const trying = async (request: ModelRequest) => {
    let place = await placeFor(request);
    const again = (error: unknown): Promise<void> | undefined => {
      if (!retries || !asksForLess(error)) return undefined;
      place.over(error);
      return inLineFor(request).then((next) => {
        place = next;
      });
    };
    return {
      step: <T>(step: () => T): T => holdingBack(again, step),
      answers: () => place.answers(),
      over: (error?: unknown): boolean => place.over(error) && !isOneKeyFailoverForbidden(error),
    };
  };
  const { generate, stream } = provider;
  provider.generate = async (request) => {
    if (!counts()) return await generate.call(provider, request);
    for (;;) {
      const call = await trying(request);
      try {
        const answer = await call.step(() => generate.call(provider, request));
        call.over();
        return answer;
      } catch (error) {
        if (!call.over(error ?? new Error("The call failed.")) || !retries) throw error;
      }
    }
  };
  if (stream === undefined) return provider;
  const inLine = async function* (request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    for (let hasBegun = false; ; ) {
      const call = await trying(request);
      try {
        for await (const event of readWithin(call.step, () => stream.call(provider, request))) {
          // Whoever has the whole answer reads no further.
          if (event.kind === "model.stream.completed") call.over();
          else if (event.kind !== "model.stream.retracted") call.answers();
          hasBegun = true;
          yield event;
        }
        call.over();
        return;
      } catch (error) {
        if (!call.over(error ?? new Error("The call failed.")) || hasBegun || !retries) throw error;
      } finally {
        call.over(new Error("Nobody read on.")); // counts only when nothing above did
      }
    }
  };
  provider.stream = (request) => (counts() ? inLine(request) : stream.call(provider, request));
  return provider;
}

/** One rolling window per chat provider leaf. An explicit rate still applies with retries disabled. */
export function withChatProviderPace(
  provider: ModelProvider,
  inside: () => boolean,
  retries: boolean,
  env: Readonly<Record<string, string | undefined>>,
  tell: Parameters<typeof withProviderPace>[2],
): ModelProvider {
  const ratePerMinute = Number(env["OMEGA_PROVIDER_RPM"]);
  const configured = Number.isSafeInteger(ratePerMinute) && ratePerMinute > 0;
  if (!configured && !retries) return provider;
  return withProviderPace(
    provider,
    inside,
    tell,
    createProviderPace({
      first: DEFAULT_PACE_WIDTH,
      most: MOST_AT_ONCE,
      ...(configured ? { ratePerMinute } : {}),
    }),
    retries,
  );
}
// Imported last (imports are hoisted) so the line numbers above, which the docs cite, keep their place.
import { isOneKeyFailoverForbidden } from "@omega/core";
