/**
 * Waiting until a plan or a key that is used up works again. It is no turn: no model is asked, nothing is spent, and the
 * computer may go to sleep. The chat shows the time and goes on with the work that the limit cut off.
 */
import { atMoment, onTheClock } from "./asked-wait.js";
import type { AccessEnd } from "./ended-access.js";

const HOUR_MS = 3_600_000;
/** A wait up to here is what the question marks. */
const SOON_MS = 12 * HOUR_MS;
/** The longest wait that is offered: the week of a plan, and a day. */
const LONGEST_MS = 8 * 24 * HOUR_MS;

/** "Go on by itself at 14:30": one of the ways on after a limit was used up. */
export interface WaitChoice {
  readonly kind: "wait";
  readonly label: string;
  readonly until: number;
  /** The question opens on it. */
  readonly marked?: true;
  /** It happens at its time also when nobody has chosen. */
  readonly byItself?: true;
}

export interface CutOffWork {
  /** The limit cut off a piece of work: a message of the person, a goal, a plan with open steps. Not a finished answer. */
  readonly isCutOff: boolean;
  /** The work is paid by a plan. With a key each request costs, so nothing goes on before the person chose it. */
  readonly isOnPlan: boolean;
  /** The chat went on by itself or was held back once, and nobody has pressed a key since: from now on a person chooses. */
  readonly needsPerson: boolean;
}

/** The way on that waits; undefined when there is nothing to wait for, or no time that anybody would wait for. */
export function waitChoice(
  { why, until }: { readonly why: AccessEnd; readonly until?: number },
  { isCutOff, isOnPlan, needsPerson }: CutOffWork,
  now = Date.now(),
): WaitChoice | undefined {
  if (!isCutOff || until === undefined || until - now > LONGEST_MS) return undefined;
  if (why !== "plan used up" && why !== "limit used up") return undefined;
  if (until <= now) return { kind: "wait", label: GO_ON_NOW, until, marked: true };
  const label = `Go on by itself ${atMoment(until, now)}`;
  if (until - now > SOON_MS) return { kind: "wait", label, until };
  return {
    kind: "wait",
    label,
    until,
    marked: true,
    ...(isOnPlan && !needsPerson ? { byItself: true } : {}),
  };
}

/** The plan works again, and a person has to say so: nothing happens by itself. */
export const GO_ON_NOW = "Go on now";

/** Under the question, once, when {@link WaitChoice.byItself} holds. */
export const HAPPENS_ALONE = "Happens also if you do nothing.";

/** For a person who comes back: why nothing went on the second time. */
export const usedUpAgain = (now = Date.now()): string =>
  `Used up again at ${onTheClock(now)}. I stopped here so that your new plan time is not spent while you are away.`;

/** The bottom row while the chat waits: `goes on at 14:30`. */
export const goesOnRow = (until: number, now = Date.now()): string =>
  `goes on ${atMoment(until, now)}`;

/** The dim line when it goes on. `sleptUntil`: the computer slept over the time. */
export const wentOnLine = (sleptUntil: number | undefined, now = Date.now()): string =>
  sleptUntil === undefined
    ? `Going on at ${onTheClock(now)}.`
    : `I was asleep until ${onTheClock(sleptUntil)}, going on now.`;

/** How often the clock is read. A timer of its own for the whole time would stand still while the computer sleeps. */
const LOOK_EVERY_MS = 15_000;
/** Each window begins at a moment of its own behind the time, so that not all of them ask in the same second. */
const SPREAD_FROM_MS = 5_000;
const SPREAD_MS = 55_000;

export interface LimitWaitOptions {
  readonly until: number;
  /** When the plan works again as another window has noted it since; it is read right before this one goes on. */
  readonly notedEnd: () => number | undefined;
  /** The time has changed: another window found the plan used up again. */
  readonly onLater: (until: number) => void;
  readonly onTime: (woke: { readonly sleptUntil?: number }) => void;
  readonly now?: () => number;
  readonly random?: () => number;
}

/** A wait that is under way. */
export interface LimitWait {
  readonly until: number;
  stop(): void;
}

export function startLimitWait({
  until,
  notedEnd,
  onLater,
  onTime,
  now = Date.now,
  random = Math.random,
}: LimitWaitOptions): LimitWait {
  const behind = SPREAD_FROM_MS + random() * SPREAD_MS;
  let end = until;
  // The person was told the minute, rounded up: it does not go on in the one before.
  const beginOf = (named: number): number => Math.ceil(named / 60_000) * 60_000 + behind;
  let begin = beginOf(until);
  let lastLook = now();
  let sleptUntil: number | undefined;
  const look = (): void => {
    const at = now();
    // The windows wake together as well.
    if (at - lastLook > 4 * LOOK_EVERY_MS && at >= end) {
      sleptUntil = at;
      begin = at + behind;
    }
    lastLook = at;
    if (at < begin) return;
    const noted = notedEnd();
    if (noted !== undefined && noted > at) {
      end = noted;
      begin = beginOf(noted);
      sleptUntil = undefined;
      onLater(end);
      return;
    }
    clearInterval(clock);
    onTime(sleptUntil === undefined ? {} : { sleptUntil });
  };
  const clock = setInterval(look, LOOK_EVERY_MS);
  return {
    get until() {
      return end;
    },
    stop: () => clearInterval(clock),
  };
}
