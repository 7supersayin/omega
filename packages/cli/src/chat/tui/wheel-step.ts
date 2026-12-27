/**
 * How far the chat goes for the reports of a wheel or of two fingers. A terminal says only "up" or "down" for both, and slow fingers and a wheel
 * can send exactly the same. So nothing is guessed from the pace: one report is one row. No React and no clock here but in {@link WheelRows}.
 */

/** The rows for a report where the terminal sends one for a whole notch, also when fingers move. */
const ROWS_OF_A_NOTCH = 3;
/** The slowest and the quickest that a person can set. */
const SPEEDS = { least: 1, most: 10 } as const;

/** What stands in the settings as the speed, or nothing when it is no such number. */
export function scrollSpeedIn(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SPEEDS.least &&
    value <= SPEEDS.most
    ? value
    : undefined;
}

/** The rows for one report: what the person has set, else what the terminal calls one. */
export function rowsOfReport(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  speed?: number,
): number {
  const isCoarse =
    platform === "win32" || (env.WT_SESSION ?? "") !== "" || env.TERM_PROGRAM === "vscode";
  return speed ?? (isCoarse ? ROWS_OF_A_NOTCH : 1);
}

/** Reports that come within one picture are one movement (ms). */
const PICTURE_MS = 16;

/** Adds up the rows for one picture, up and down together. The first ones go at once, and nothing is kept for later than the next picture. */
export class WheelRows {
  private gathered = 0;
  private givenAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    /** Positive toward older messages. */
    private readonly scroll: (rows: number) => void,
    /** The rows of the window: more than half of them in one picture, and nobody sees where the text went. */
    private readonly windowRows: () => number,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Positive toward older messages. */
  add(rows: number): void {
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

  /** Somebody goes elsewhere. */
  forget(): void {
    clearTimeout(this.timer);
    [this.timer, this.gathered] = [undefined, 0];
  }
}
