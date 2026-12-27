/**
 * How far the chat goes for the reports of a wheel or of two fingers. A terminal says only "up" or "down" for both, and slow fingers and a wheel
 * can send exactly the same. So nothing is guessed from the pace: how far a report goes hangs on the terminal and the computer, and the person can
 * set it. No React and no clock here but in {@link WheelRows}.
 */

/** The rows for a report that stands for a whole notch. */
const ROWS_OF_A_NOTCH = 3;
/** The slowest and the quickest that a person can set. */
const SPEEDS = { least: 1, most: 10 } as const;

/** Every speed there is, the slowest first. */
export const SCROLL_SPEEDS: readonly number[] = Array.from(
  { length: SPEEDS.most - SPEEDS.least + 1 },
  (_, at) => SPEEDS.least + at,
);

export const rowsInWords = (rows: number): string => `${rows} row${rows === 1 ? "" : "s"}`;

/** `3 rows for a step of the wheel: you set it`. */
export const stepsInWords = (set: number | undefined, usual: number): string =>
  `${rowsInWords(set ?? usual)} for a step of the wheel: ${set === undefined ? "the usual for this terminal" : "you set it"}`;

/** What stands in the settings as the speed, or nothing when it is no such number. */
export function scrollSpeedIn(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SPEEDS.least &&
    value <= SPEEDS.most
    ? value
    : undefined;
}

/**
 * What one report stands for. `notch`: a whole notch of a wheel, and fingers have to go as far for one. `either`: one report comes for a notch, and
 * one for each row that fingers move, and nothing tells them apart. `row`: the terminal sends some for a notch, or nobody knows. A terminal that
 * was started from another one still has the names which that one left, so the plainest sign goes first.
 */
export function reportIs(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): "notch" | "either" | "row" {
  const has = (name: string): boolean => (env[name] ?? "") !== "";
  if (platform === "win32" || has("WT_SESSION") || env.TERM_PROGRAM === "vscode") return "notch";
  // Which terminal stands in front of these, and whose mouse it is, cannot be seen from here.
  if (["SSH_CONNECTION", "SSH_TTY", "TMUX", "STY"].some(has) || env.LC_TERMINAL === "iTerm2")
    return "row";
  const term = env.TERM ?? "";
  // These two and xterm hear of a wheel only as clicks of a button, which X makes out of fingers as well.
  if (/^(?:rxvt|st)(?:-|$)/u.test(term)) return "notch";
  if (/^(?:xterm-kitty|foot|wezterm)/u.test(term)) return "either";
  if (!/^(?:xterm|konsole|vte|gnome)(?:-(?:\d+color|direct))?$/u.test(term)) return "row";
  if (has("TERM_PROGRAM")) return env.TERM_PROGRAM === "WezTerm" ? "either" : "row";
  if (has("VTE_VERSION")) return "either";
  return has("KONSOLE_VERSION") || has("XTERM_VERSION") ? "notch" : "row";
}

/** The rows for one report where the person has set nothing. `onlyWheels`: whether this computer has nothing else to scroll with. */
export function usualRows(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  onlyWheels: () => boolean,
): number {
  const is = reportIs(env, platform);
  return is === "notch" || (is === "either" && onlyWheels()) ? ROWS_OF_A_NOTCH : 1;
}

/** Reports that come within one picture are one movement (ms). */
const PICTURE_MS = 16;

/** Fingers that rest this long have ended their swipe, also the part of it that runs on without them (ms). */
const SWIPE_ENDS_MS = 200;
/** Reports this close were read together: Omega was busy, and they share the wait (ms). */
const ONE_READ_MS = 4;
/** A swipe that runs on only gets slower. Where so many reports come so much quicker than as many did before, the fingers have begun anew. */
const NEW_SWIPE = { reports: 4, quicker: 2 } as const;
/** Quicker than this one report each is no rest, only a terminal that sends them in heaps (ms). */
const REST_EACH_MS = 20;

/** So often it is looked at whether Omega itself stood still: a wait of its own is no rest of the fingers (ms). */
const LOOK_MS = 10;

type Report = { readonly at: number; readonly isUp: boolean };

/** What still comes of a swipe when a key has set the place. */
class RunOut {
  private slowest = 0;
  private read = { at: -Infinity, wait: 0, reports: 0 };
  private reads: (typeof this.read)[] = [];
  private lookedAt: number;
  /** For so long Omega stood still since the last report. */
  private stood = 0;
  private isOver = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private last: Report,
    private readonly now: () => number,
  ) {
    this.lookedAt = now();
    this.timer = setInterval(() => this.look(), LOOK_MS);
    this.timer.unref();
  }

  end(): void {
    this.isOver = true;
    clearInterval(this.timer);
  }

  /** Whether this report still belongs to that swipe. */
  goesOn(report: Report): boolean {
    const at = this.look();
    if (report.isUp !== this.last.isUp || this.isOver) return false;
    const wait = at - this.last.at;
    if (at - this.read.at <= ONE_READ_MS) this.read.reports += 1;
    else {
      this.slowest = Math.max(this.slowest, this.each() ?? 0);
      this.read = { at, wait, reports: 1 };
      const saysNothing = this.stood * 2 > wait;
      this.reads = saysNothing ? [] : [...this.reads.slice(1 - NEW_SWIPE.reports), this.read];
    }
    [this.last, this.stood] = [report, 0];
    const each = this.each() ?? Infinity;
    return this.slowest < REST_EACH_MS || each * NEW_SWIPE.quicker >= this.slowest;
  }

  private look(): number {
    const at = this.now();
    if (this.isOver) return at;
    this.stood += Math.max(0, at - this.lookedAt - LOOK_MS);
    this.lookedAt = at;
    if (at - this.last.at - this.stood >= SWIPE_ENDS_MS) this.end();
    return at;
  }

  /** The time for one of the newest reports, once there are enough of them. */
  private each(): number | undefined {
    let [ms, reports] = [0, 0];
    for (const read of [...this.reads].reverse()) {
      ms += read.wait;
      reports += read.reports;
      if (reports >= NEW_SWIPE.reports) return ms / reports;
    }
    return undefined;
  }
}

/** Adds up the rows for one picture, up and down together. The first ones go at once, and nothing is kept for later than the next picture. */
export class WheelRows {
  private gathered = 0;
  private givenAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last: Report | undefined;
  private runOut: RunOut | undefined;

  constructor(
    /** Positive toward older messages. */
    private readonly scroll: (rows: number) => void,
    /** The rows of the window: more than half of them in one picture, and nobody sees where the text went. */
    private readonly windowRows: () => number,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Positive toward older messages. */
  add(rows: number): void {
    this.last = { at: this.now(), isUp: rows > 0 };
    if (this.runOut?.goesOn(this.last) === true) return;
    this.runOut?.end();
    this.runOut = undefined;
    this.gathered += rows;
    const wait = this.givenAt + PICTURE_MS - this.now();
    if (wait <= 0) this.give();
    else this.timer ??= setTimeout(() => this.give(), Math.ceil(wait));
  }

  /** What is gathered goes now: a button is pressed on what stands there. */
  give(): void {
    const most = Math.max(1, Math.floor(this.windowRows() / 2));
    const rows = Math.min(most, Math.max(-most, this.gathered));
    this.forget();
    if (rows === 0) return;
    this.givenAt = this.now();
    this.scroll(rows);
  }

  /** A key has set the place: what the swipe before it still sends moves nothing any more. */
  settle(): void {
    this.forget();
    this.runOut?.end();
    const { last } = this;
    const isRunning = last !== undefined && this.now() - last.at < SWIPE_ENDS_MS;
    this.runOut = isRunning ? new RunOut(last, this.now) : undefined;
  }

  /** Nothing of what is gathered is wanted any more. */
  forget(): void {
    clearTimeout(this.timer);
    [this.timer, this.gathered] = [undefined, 0];
  }
}
