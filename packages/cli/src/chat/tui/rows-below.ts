/**
 * When the rows below the message box come, change and go (pure, with a clock from outside). There is one picture of all jobs, and the rows,
 * the bottom row and the live row all read it, so no two of them can say two numbers. It is renewed once a second, and at once when somebody
 * needs you, one fails, the first one begins to work, or a job begins or ends.
 *
 * The box moves up once, when the first job has lived a second, and never while words stand in it or right after a key. The rows go in the
 * picture in which a message goes out that was begun after everything had ended.
 */
import { chooseRows, rowsWanted, type AgentRow, type HeldRows, type RowsAsked } from "./agent-rows.js";
import { type Job, type JobsNow, sumOf } from "./agent-groups.js";
import { nameKey } from "./team-names.js";

/** Numbers, words and times change together, this often. */
export const RENEWED_MS = 1_000;
/** What is urgent is looked for this often at most. */
const LOOKED_MS = 200;
/** So long after a key or a movement of the mouse nothing below the box moves. */
export const HAND_RESTS_MS = 3_000;
/** A job shorter than this opens no rows. */
const LIVED_MS = 1_000;
/** So many messages that wait are remembered with when they were begun. */
const REMEMBERED = 50;

export interface RowsWindow {
  /** Rows that the window keeps below the box. */
  readonly most: number;
  readonly hasRightSide: boolean;
  readonly opened: RowsAsked["opened"];
}

export interface RowsSource {
  /** What runs now, counted once for each change (`jobsNow`). */
  readonly jobs: (now: number) => JobsNow;
  readonly isBoxEmpty: () => boolean;
  /** True while Omega is still answering a turn, so a submitted message waits in the queue. */
  readonly isBusy?: () => boolean;
  readonly clock?: () => number;
}

const NO_ROWS: readonly AgentRow[] = [];
const NOBODY: HeldRows = new Map();
const NOTHING: JobsNow = { version: 0, jobs: [], sum: sumOf([]) };

export class RowsBelow {
  #source: RowsSource;
  #listeners = new Set<() => void>();
  #picture = NOTHING;
  #at = 0;
  #rows: readonly AgentRow[] = NO_ROWS;
  #held: HeldRows = NOBODY;
  #height = 0;
  #window: RowsWindow = { most: 0, hasRightSide: false, opened: undefined };
  #isThere = false;
  #cards = 0;
  /** What `jobs` gave last, and the jobs that ended and are not in it any more. */
  #from: JobsNow | undefined;
  #ended = new Map<string, Job>();
  #cleared = new Set<string>();
  #urgent = "";
  #lookedAt = Number.NEGATIVE_INFINITY;
  #changedAt = Number.NEGATIVE_INFINITY;
  #handAt = Number.NEGATIVE_INFINITY;
  #isMarked = false;
  /** Jobs in which somebody needs you, as they stood on top when that was decided last. */
  #onTop: readonly string[] = [];
  #begun: number | undefined;
  #words = "";
  #waiting = new Map<string, { readonly begun: number; readonly queued: boolean }>();

  constructor(source: RowsSource) {
    this.#source = source;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  /** All jobs of the chat as the screen says them now. */
  readonly current = (): JobsNow => this.#picture;
  readonly rows = (): readonly AgentRow[] => this.#rows;
  /** The moment of the picture: times are counted to it. */
  readonly at = (): number => this.#at;
  readonly isThere = (): boolean => this.#isThere;
  /** Exact number of rows to allocate below the message box (0 while hidden or while the right side owns the list). */
  readonly height = (): number => (this.#isThere ? this.#height : 0);
  /** The jobs that stand on top because somebody in them needs you: every list of jobs has this order. */
  readonly onTop = (): readonly string[] => this.#onTop;
  /** The page that stands in the place of the chat. */
  readonly opened = (): RowsWindow["opened"] => this.#window.opened;
  /** Every question that waits, the one on the screen too: counted in the same moment as who works. */
  readonly cards = (): number => this.#cards;
  /** Something was heard from somebody in the last seconds. */
  readonly isAlive = (within: number): boolean =>
    this.#at - this.#changedAt < within && this.#picture.sum.numbers.working > 0;
  /** Whether the clock has to go on: times run, or the rows wait for the hand to rest. */
  readonly isRunning = (): boolean =>
    this.#picture.jobs.some(({ endedAt }) => endedAt === undefined) ||
    this.#picture.jobs.some(({ kind }) => kind !== "command") !== this.#isThere ||
    this.#held.size > 0;

  #now(): number {
    return (this.#source.clock ?? Date.now)();
  }

  /** So many questions wait now. The agents that asked them are looked at in the same picture. */
  cardsAre(many: number): void {
    if (many === this.#cards) return;
    this.#cards = many;
    this.tick();
  }

  /** A key was pressed or the mouse moved. */
  hand(): void {
    this.#handAt = this.#now();
  }

  /** The mark stands in the rows: none of them changes its place. */
  mark(isMarked: boolean): void {
    this.#isMarked = isMarked;
  }

  /** The box shows these words now. When they were begun decides what a message clears. */
  wrote(words: string): void {
    const text = words.trim();
    if (text !== "" && this.#words === "") this.#begun = this.#now();
    if (text === "" && this.#words !== "" && this.#begun !== undefined) {
      this.#waiting.delete(this.#words);
      this.#waiting.set(this.#words, { begun: this.#begun, queued: this.#source.isBusy?.() === true });
      for (const oldest of this.#waiting.keys()) {
        if (this.#waiting.size <= REMEMBERED) break;
        this.#waiting.delete(oldest);
      }
    }
    this.#words = text;
  }

  /**
   * A message goes out. What had ended before it was begun is known to whoever wrote it; one that already waited clears nothing. True when
   * something went: the caller draws it in the same picture.
   */
  sent(text: string): boolean {
    const words = text.trim();
    const kept = this.#waiting.get(words);
    this.#waiting.delete(words);
    // A message that waited while the turn was still answering clears nothing from that turn.
    if (kept?.queued === true) return false;
    const begun = kept?.begun ?? this.#now();
    let hasGone = false;
    for (const { id, kind, endedAt } of this.#picture.jobs) {
      if (kind === "command" || endedAt === undefined || endedAt > begun) continue;
      this.#cleared.add(id);
      this.#ended.delete(id);
      hasGone = true;
    }
    if (hasGone) this.#renew(this.#now());
    return hasGone;
  }

  /** Another chat has other jobs. */
  forget(): void {
    this.#from = undefined;
    this.#picture = NOTHING;
    this.#ended.clear();
    this.#cleared.clear();
    this.#held = NOBODY;
    this.#onTop = [];
    this.#handAt = Number.NEGATIVE_INFINITY;
    this.#renew(this.#now());
  }

  resize(window: RowsWindow): boolean {
    const was = this.#window;
    if (
      was.most === window.most &&
      was.hasRightSide === window.hasRightSide &&
      was.opened === window.opened
    )
      return false;
    this.#window = window;
    if (this.#isThere) this.#choose();
    return true;
  }

  /**
   * Something may have changed. At most five times a second it is looked for what is urgent; a call that comes too early gives back how long
   * it has to wait.
   */
  look(): number {
    const now = this.#now();
    const wait = this.#lookedAt + LOOKED_MS - now;
    if (wait > 0) return wait;
    this.#lookedAt = now;
    if (this.#urgentNow(now) !== this.#urgent || now - this.#at >= RENEWED_MS) this.tick();
    return 0;
  }

  /** Once a second while something runs. */
  tick(): void {
    this.#renew(this.#now());
    this.tell();
  }

  /** For changes that were made while something was drawn: `sent`, `forget`, `resize`. */
  tell(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Changes that do not wait for the next second. */
  #urgentNow(now: number): string {
    const { jobs, sum } = this.#source.jobs(now);
    const { needsYou, failed, working } = sum.numbers;
    const ended = jobs.filter(({ endedAt }) => endedAt !== undefined).length;
    return [needsYou, failed, ended, working > 0, ...jobs.map(({ id }) => id)].join();
  }

  #renew(now: number): void {
    const from = this.#source.jobs(now);
    this.#urgent = this.#urgentNow(now);
    if (from !== this.#from) this.#changedAt = now;
    // Teams that ended leave the list of what runs with the next message; here they stay until somebody knows of them.
    const there = new Set(from.jobs.map(({ id }) => id));
    const latestByIdentity = new Map<string, number>();
    const identityOf = (job: Pick<Job, "kind" | "name">): string => `${job.kind.length}:${job.kind}:${nameKey(job.name)}`;
    for (const job of from.jobs) {
      if (job.kind === "command") continue;
      const key = identityOf(job);
      const prev = latestByIdentity.get(key);
      if (prev === undefined || job.startedAt > prev) latestByIdentity.set(key, job.startedAt);
    }
    const isSuperseded = (job: Job): boolean => {
      const newerAt = latestByIdentity.get(identityOf(job));
      return newerAt !== undefined && newerAt >= job.startedAt;
    };
    for (const job of this.#picture.jobs)
      if (
        job.kind !== "command" &&
        job.endedAt !== undefined &&
        !there.has(job.id) &&
        !this.#cleared.has(job.id) &&
        !isSuperseded(job)
      )
        this.#ended.set(job.id, job);
    for (const id of there) {
      this.#ended.delete(id);
    }
    for (const [id, job] of this.#ended) {
      if (isSuperseded(job)) this.#ended.delete(id);
    }
    // One that goes on again after its end, with a second try, is news.
    for (const job of from.jobs) if (job.endedAt === undefined) this.#cleared.delete(job.id);
    const stays = this.#ended.size === 0 && !from.jobs.some(({ id }) => this.#cleared.has(id));
    const jobs = stays
      ? from.jobs
      : [
          ...[
            ...this.#ended.values(),
            ...from.jobs.filter(({ id, kind }) => kind !== "command" && !this.#cleared.has(id)),
          ].sort((a, b) => a.startedAt - b.startedAt),
          ...from.jobs.filter(({ kind }) => kind === "command"),
        ];
    this.#from = from;
    this.#picture = stays ? from : { version: from.version, jobs, sum: sumOf(jobs) };
    this.#at = now;
    this.#comeOrGo(now);
    this.#choose();
  }

  #comeOrGo(now: number): void {
    const jobs = this.#picture.jobs.filter(({ kind }) => kind !== "command");
    if (jobs.length === 0) this.#isThere = false;
    else if (!this.#isThere && jobs.some(({ startedAt }) => now - startedAt >= LIVED_MS))
      this.#isThere = this.#source.isBoxEmpty() && now - this.#handAt >= HAND_RESTS_MS;
  }

  #choose(): void {
    if (!this.#isThere) {
      if (this.#rows.length > 0) this.#rows = NO_ROWS;
      this.#held = NOBODY;
      this.#height = 0;
      return;
    }
    const jobs = this.#inOrder();
    const wanted = this.#window.hasRightSide
      ? this.#window.most
      : rowsWanted(jobs, this.#window.most);
    const { rows, held } = chooseRows({
      jobs,
      ...this.#window,
      most: wanted,
      now: this.#at,
      before: this.#held,
    });
    this.#held = held;
    this.#rows = rows;
    this.#height = this.#window.hasRightSide ? 0 : Math.min(this.#window.most, Math.max(this.#height, rows.length));
  }

  /** In the order they began; a job in which somebody needs you goes to the top, but never under a hand or a mark. */
  #inOrder(): readonly Job[] {
    const { jobs } = this.#picture;
    const needs = jobs.filter(
      ({ numbers, steps }) =>
        numbers.needsYou > 0 || steps?.some(({ state }) => state === "needs you") === true,
    );
    if (!this.#isMarked && this.#at - this.#handAt >= HAND_RESTS_MS)
      this.#onTop = needs.map(({ id }) => id);
    if (this.#onTop.length === 0) return jobs;
    const top = new Set(this.#onTop);
    return [...jobs.filter(({ id }) => top.has(id)), ...jobs.filter(({ id }) => !top.has(id))];
  }
}
