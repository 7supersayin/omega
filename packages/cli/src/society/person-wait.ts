/**
 * The terminal's side of the clocks that stand still while a team's helpers wait for a person or a model (work-clock.ts in core).
 *
 * Core keeps them under a symbol: no name of its public API. A core without them counts every second, as before.
 */

/** Hard wall-clock ceiling per agent (2 hours), counting model thinking time. */
export const MAX_AGENT_WALL_CLOCK_MS = 2 * 60 * 60 * 1_000;

/** A limit on work: it stands still while the work waits for a person or a model. */
export interface TeamClock {
  run<T>(work: () => T): T;
  stoodMs(): number;
  wallStoodMs?(): number;
  after(ms: number, end: () => void): () => void;
  afterWall?(ms: number, end: () => void): () => void;
  extend?(grantMs: number): void;
  extendedMs?(): number;
  isCountingEverything?(): boolean;
  stop(): void;
}

interface SocietyClocks {
  readonly WorkClock: new (of: "team" | "member", now?: () => number) => TeamClock;
  readonly asksPerson: () => () => void;
  readonly asksModel?: () => () => void;
  readonly countsEverything: <T>(work: () => T) => T;
}

function clocks(): SocietyClocks | undefined {
  return (globalThis as { [key: symbol]: unknown })[Symbol.for("omega.society.clocks")] as
    | SocietyClocks
    | undefined;
}

/** A clock for a team of its own. Work started in `run` belongs to it. */
export function teamClock(): TeamClock {
  const known = clocks();
  if (known !== undefined) return new known.WorkClock("team");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => clearTimeout(timer);
  const arm = (ms: number, end: () => void): (() => void) => {
    timer = setTimeout(end, Math.min(ms, 2_147_483_647));
    return stop;
  };
  return {
    run: (work) => work(),
    stoodMs: () => 0,
    wallStoodMs: () => 0,
    after: arm,
    afterWall: arm,
    stop,
  };
}

/** Asks a person. The limits of the helper that asks stand still until the answer, also while the question waits its turn. */
export async function whilePersonIsAsked<T>(ask: () => Promise<T>): Promise<T> {
  const decided = clocks()?.asksPerson();
  try {
    return await ask();
  } finally {
    decided?.();
  }
}

/** Pauses the active member work clock while a model request is in flight. Returns an idempotent release function. */
export function asksModel(): () => void {
  return clocks()?.asksModel?.() ?? (() => undefined);
}

/** Runs `ask` with the active member work clock paused while the model responds. */
export async function whileModelIsAsked<T>(ask: () => Promise<T>): Promise<T> {
  const done = asksModel();
  try {
    return await ask();
  } finally {
    done();
  }
}

/** The same for a helper that stands in line at its provider (provider-pace.ts): that is no work either. */
export const standingStill = whilePersonIsAsked;

/** The total of a team started in `work` counts every second, also those in which it waits for a person. */
export function countingEverything<T>(work: () => T): T {
  const known = clocks();
  return known === undefined ? work() : known.countsEverything(work);
}
