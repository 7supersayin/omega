/**
 * Time limits on the work of a society's members that stand still while that work waits for a person or a model.
 *
 * A member that asks a person to approve a command does no work until the answer comes, and the person may be away.
 * A member that waits on its model to think does no local work either, so its active work clock pauses while the model
 * request is in flight (subject to the hard 2-hour wall-clock ceiling MAX_AGENT_WALL_CLOCK_MS). So:
 * - A member's active work clock stands while it asks a person or waits on its model, while a hung tool call still runs
 *   the clock and times out at the member limit (20 minutes).
 * - A member's wall-clock ceiling (`afterWall`) counts model thinking time and still ends the member at 2 hours; it
 *   pauses only while waiting for a person.
 * - A team's clock stands while at least one of its members waits and no other member works. With one still at work it runs.
 * - A team started by a member is part of that member's work: while the whole inner team waits, the member waits too.
 *
 * The caller's own total can count every second (`countsEverything`): `omega society run --max-seconds` ends at the time it
 * names, also when nobody ever answers.
 *
 * @omega/cli, whose approval cards ask the person, finds `societyClocks` under its symbol: no name of the public API.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** The longest delay Node's timers take. */
const MAX_TIMER_MS = 2_147_483_647;
/**
 * Limits of one clock that end this close together end at once. Members stopped by their team's limit then stop in the same
 * turn, and the question of one does not come up for a moment because another's was closed.
 */
const TOGETHER_MS = 5;

/** Hard wall-clock ceiling per agent (2 hours), counting model thinking time. */
export const MAX_AGENT_WALL_CLOCK_MS = 2 * 60 * 60 * 1_000;

/** Minimum team wall-clock budget (5 minutes) that pauses while members wait on models; shorter explicit bounds stay on wall time. */
export const TEAM_MODEL_PAUSE_MIN_MS = 5 * 60_000;

interface Limit {
  leftMs: number;
  /** When its timer was set (`performance.now()`), while the clock runs. */
  since: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  readonly end: () => void;
}

const EVERYTHING = "everything counts";
const around = new AsyncLocalStorage<WorkClock | typeof EVERYTHING>();

export class WorkClock {
  private readonly of: "team" | "member";
  private readonly parent: WorkClock | undefined;
  private readonly countsEverything: boolean;
  private readonly now: () => number;
  /** The clocks of the work inside this work: a team's members, a member's own team. */
  // Record transitions, not a scan of all siblings whenever one member waits or resumes.
  private inner = 0;
  private paused = 0;
  private wallPaused = 0;
  private readonly limits = new Set<Limit>();
  private readonly wallLimits = new Set<Limit>();
  private questions = 0;
  private modelWaits = 0;
  private stoodBeforeMs = 0;
  private wallStoodBeforeMs = 0;
  private standsSince: number | undefined;
  private wallStandsSince: number | undefined;
  private extendedTotalMs = 0;
  private over = false;

  /** `now` is the clock the owner measures its limits with; it is read only when this clock stops and goes on. */
  constructor(of: "team" | "member", now: () => number = Date.now) {
    this.of = of;
    const outer = around.getStore();
    this.parent = outer instanceof WorkClock ? outer : undefined;
    this.countsEverything =
      of === "team" && (outer === EVERYTHING || this.parent?.countsEverything === true);
    this.now = now;
    if (this.parent !== undefined) this.parent.inner += 1;
    this.parent?.look();
  }

  /** Whether this clock counts every second without pausing or extending (`--max-seconds`). */
  isCountingEverything(): boolean {
    return this.countsEverything;
  }

  /** Runs `work` as this clock's work: the questions it asks, and the clocks it starts, belong to it. */
  run<T>(work: () => T): T {
    return around.run(this, work);
  }

  /** How long the clock has stood still so far (person + model waits), in milliseconds. */
  stoodMs(): number {
    return (
      this.stoodBeforeMs +
      (this.standsSince === undefined ? 0 : Math.max(0, this.now() - this.standsSince))
    );
  }

  /** How long wall-clock limits have stood still so far (person waits only, not model waits), in milliseconds. */
  wallStoodMs(): number {
    return (
      this.wallStoodBeforeMs +
      (this.wallStandsSince === undefined ? 0 : Math.max(0, this.now() - this.wallStandsSince))
    );
  }

  /** How many milliseconds of progress extensions have been granted to this clock. */
  extendedMs(): number {
    return this.extendedTotalMs;
  }

  /** Calls `end` once after `ms` milliseconds of active work. The function it returns takes that back. */
  after(ms: number, end: () => void): () => void {
    if (this.over || ms === Number.POSITIVE_INFINITY) return () => undefined;
    const limit: Limit = { leftMs: Math.max(0, ms), since: 0, timer: undefined, end };
    this.limits.add(limit);
    if (this.standsSince === undefined) this.arm(limit, this.limits);
    return () => {
      clearTimeout(limit.timer);
      this.limits.delete(limit);
    };
  }

  /** Calls `end` once after `ms` milliseconds of wall time (pauses only for a person, never for model waits). */
  afterWall(ms: number, end: () => void): () => void {
    if (this.over || ms === Number.POSITIVE_INFINITY) return () => undefined;
    const limit: Limit = { leftMs: Math.max(0, ms), since: 0, timer: undefined, end };
    this.wallLimits.add(limit);
    if (this.wallStandsSince === undefined) this.arm(limit, this.wallLimits);
    return () => {
      clearTimeout(limit.timer);
      this.wallLimits.delete(limit);
    };
  }

  /**
   * Ensures active team work limits have at least `grantMs` remaining when an agent makes progress.
   * Propagates to enclosing clocks unless `countsEverything` is set, so a nested team
   * can keep the helper that owns it alive when one of its steps completes.
   */
  extend(grantMs: number): void {
    if (this.over || this.countsEverything || !Number.isFinite(grantMs) || grantMs <= 0) return;
    let added = 0;
    const nowPerf = performance.now();
    for (const limit of this.limits) {
      const remaining =
        this.standsSince === undefined
          ? Math.max(0, limit.leftMs - (nowPerf - limit.since))
          : limit.leftMs;
      if (remaining < grantMs) {
        added = Math.max(added, grantMs - remaining);
        clearTimeout(limit.timer);
        limit.leftMs = grantMs;
        if (this.standsSince === undefined) this.arm(limit, this.limits);
      }
    }
    if (added > 0) this.extendedTotalMs += added;
    this.parent?.extend(grantMs);
  }

  /** A question to a person is open, or waits its turn. The function it returns says that it is answered or closed. */
  asks(): () => void {
    let open = true;
    this.questions += 1;
    this.look();
    return () => {
      if (!open) return;
      open = false;
      this.questions -= 1;
      this.look();
    };
  }

  /**
   * A model request for a member is in flight. Pauses the member's active work clock (and the team clock while every
   * running member waits), without pausing wall-clock ceilings (`afterWall`). A team's own planner/roster call does not
   * pause the team clock.
   */
  asksModel(): () => void {
    if (this.of !== "member") return () => undefined;
    let open = true;
    this.modelWaits += 1;
    this.look();
    return () => {
      if (!open) return;
      open = false;
      this.modelWaits -= 1;
      this.look();
    };
  }

  /** The work is over. */
  /** Fires any armed limit whose active duration has already elapsed (e.g. after synchronous work starved JS timers). */
  flushDue(): boolean {
    if (this.over) return false;
    const now = performance.now();
    let fired = false;
    const check = (pool: Set<Limit>, paused: boolean): void => {
      if (paused) return;
      const due = [...pool].filter((limit) => now - limit.since > limit.leftMs);
      for (const limit of due) {
        clearTimeout(limit.timer);
        pool.delete(limit);
      }
      for (const limit of due) {
        fired = true;
        limit.end();
      }
    };
    check(this.limits, this.standsSince !== undefined);
    check(this.wallLimits, this.wallStandsSince !== undefined);
    return fired;
  }

  stop(): void {
    if (this.over) return;
    this.over = true;
    for (const limit of this.limits) clearTimeout(limit.timer);
    this.limits.clear();
    for (const limit of this.wallLimits) clearTimeout(limit.timer);
    this.wallLimits.clear();
    this.look();
    if (this.parent !== undefined) this.parent.inner -= 1;
    this.parent?.look();
  }

  private stands(): boolean {
    if (this.over || this.countsEverything) return false;
    return (
      this.paused === this.inner && (this.inner > 0 || this.questions > 0 || this.modelWaits > 0)
    );
  }

  private wallStands(): boolean {
    if (this.over || this.countsEverything) return false;
    return this.wallPaused === this.inner && (this.inner > 0 || this.questions > 0);
  }

  private look(): void {
    const stands = this.stands();
    const wallStands = this.wallStands();
    const workChanged = stands !== (this.standsSince !== undefined);
    const wallChanged = wallStands !== (this.wallStandsSince !== undefined);
    if (!workChanged && !wallChanged) return;
    if (workChanged) {
      if (stands) {
        this.standsSince = this.now();
        for (const limit of this.limits) {
          clearTimeout(limit.timer);
          limit.leftMs = Math.max(0, limit.leftMs - (performance.now() - limit.since));
        }
      } else {
        this.stoodBeforeMs = this.stoodMs();
        this.standsSince = undefined;
        for (const limit of this.limits) this.arm(limit, this.limits);
      }
    }
    if (wallChanged) {
      if (wallStands) {
        this.wallStandsSince = this.now();
        for (const limit of this.wallLimits) {
          clearTimeout(limit.timer);
          limit.leftMs = Math.max(0, limit.leftMs - (performance.now() - limit.since));
        }
      } else {
        this.wallStoodBeforeMs = this.wallStoodMs();
        this.wallStandsSince = undefined;
        for (const limit of this.wallLimits) this.arm(limit, this.wallLimits);
      }
    }
    if (this.parent !== undefined) {
      if (workChanged) this.parent.paused += stands ? 1 : -1;
      if (wallChanged) this.parent.wallPaused += wallStands ? 1 : -1;
      this.parent.look();
    }
  }

  private arm(limit: Limit, pool: Set<Limit>): void {
    limit.since = performance.now();
    const delay = Math.min(MAX_TIMER_MS, limit.leftMs);
    limit.timer = setTimeout(() => {
      limit.leftMs -= delay;
      if (limit.leftMs > 0) this.arm(limit, pool);
      else this.end(limit, pool);
    }, delay);
  }

  private end(first: Limit, pool: Set<Limit>): void {
    const now = performance.now();
    const due = [...pool].filter(
      (limit) => limit === first || limit.leftMs - (now - limit.since) <= TOGETHER_MS,
    );
    for (const limit of due) {
      clearTimeout(limit.timer);
      pool.delete(limit);
    }
    for (const limit of due) limit.end();
  }
}

/** Runs `work` on a clock of its own, made with `now`, which ends with it. Gives the work's own promise: nobody hears of its end later. */
export function onWorkClock<T>(
  of: "team" | "member",
  now: (() => number) | undefined,
  work: () => T | Promise<T>,
): Promise<T> {
  const clock = new WorkClock(of, now);
  const over = (): void => clock.stop();
  try {
    const result = Promise.resolve(clock.run(work));
    result.then(over, over);
    return result;
  } catch (error) {
    over();
    throw error;
  }
}

/** The clock of the work this is called from, or a new one outside of any. */
export function currentWorkClock(): WorkClock {
  const clock = around.getStore();
  return clock instanceof WorkClock ? clock : new WorkClock("team");
}

/** Pauses the active member work clock (if any) while a model request is in flight. Returns an idempotent release function. */
export function pauseWorkClockForModel(): () => void {
  const clock = around.getStore();
  return clock instanceof WorkClock ? clock.asksModel() : () => undefined;
}

export type WorkClockLimit =
  | readonly [clock: WorkClock, ms: number]
  | readonly [clock: WorkClock, ms: number, kind: "work" | "wall", onTimeout?: () => void];

/** Waits for `work` until one of the limits is reached. False when a limit ended the wait. */
export async function settlesInTime(
  work: Promise<void>,
  limits: readonly WorkClockLimit[],
): Promise<boolean> {
  const least = Math.min(...limits.map(([, ms]) => ms));
  if (!Number.isSafeInteger(least) || least < 0)
    throw new RangeError(
      `Society timeout must be a non-negative safe integer, got ${String(least)}.`,
    );
  let inTime = true;
  const takeBack: (() => void)[] = [];
  const timeUp = new Promise<void>((resolve) => {
    for (const entry of limits) {
      const [clock, ms, kind = "work", onTimeout] = entry;
      const fire = () => {
        inTime = false;
        onTimeout?.();
        resolve();
      };
      takeBack.push(kind === "wall" ? clock.afterWall(ms, fire) : clock.after(ms, fire));
    }
  });
  try {
    await Promise.race([work, timeUp]);
    if (inTime) {
      for (const [clock] of limits) clock.flushDue();
    }
  } finally {
    for (const cancel of takeBack) cancel();
  }
  return inTime;
}

export interface SocietyClocks {
  readonly WorkClock: typeof WorkClock;
  /** Says that the work this is called from asks a person now; the function it returns, that it no longer does. */
  readonly asksPerson: () => () => void;
  /** Says that a member awaits a model response now; the function it returns, that the wait is over. */
  readonly asksModel: () => () => void;
  /** The teams `work` starts count every second against their total. A member's own limit still stands while it waits. */
  readonly countsEverything: <T>(work: () => T) => T;
}

const societyClocks: SocietyClocks = {
  WorkClock,
  asksPerson() {
    const clock = around.getStore();
    return clock instanceof WorkClock ? clock.asks() : () => undefined;
  },
  asksModel() {
    const clock = around.getStore();
    return clock instanceof WorkClock ? clock.asksModel() : () => undefined;
  },
  countsEverything: (work) => around.run(EVERYTHING, work),
};
Object.defineProperty(globalThis, Symbol.for("omega.society.clocks"), {
  value: societyClocks,
  configurable: true,
  writable: true,
});
