import { regExpTest } from "../../own-fields.js";
import { createReadingClock } from "./reading-clock.js";

/**
 * Which presses belong to one key that is held down. A terminal sends a held key as many presses and says nothing
 * when it is let go, so the presses that follow each other closely are one run. Only time in which the app was
 * reading keys separates two presses, because the presses of a busy moment arrive together after it.
 */

/** The first repeat comes this long after the press at most (the longest usual key-repeat delay). */
export const FIRST_REPEAT_MS = 1_000;
/** Later repeats follow each other sooner than this. */
export const REPEAT_MS = 500;
/** In the usual settings a key that is held down repeats sooner than this (30 to 180 ms). */
export const HELD_ENTER_MS = 200;
/** A press this soon after another one of the same key is its second tap: a finger that bounced, or the habit of pressing twice. */
export const SECOND_TAP_MS = 300;
/** At a new question an Enter this soon behind the last one can still be its second tap: the longest time in which two clicks are one. */
export const SECOND_TAP_AT_MOST_MS = 500;

/**
 * A key that is held down comes again within this time (ms), once it has begun to: Windows repeats twice a second at its slowest. So an
 * Enter behind one that did nothing answers only when it has stayed alone for as long.
 */
export const ALONE_MS = 620;
/** The first time it comes again after this long (ms) at the most: the longest setting of a Mac is 1.8 s. */
export const LONGEST_DELAY_MS = 2_000;

/** What an Enter is behind the one before it, see {@link enterBehind}. */
export type EnterRun = "early" | "first" | "maybe" | "again" | "held";
/**
 * What an Enter is that comes `sinceMs` behind the one before it, which was `before` at this question; undefined before the first one. A
 * key that is held down comes again after a pause the first time, and then in one rhythm. So behind one that came too `early`, or before
 * this question, the next can be that first repeat (`maybe`) and answers nothing. The one behind that, after a pause as well, can be a hand
 * that presses `again`: it answers when no other one follows within {@link ALONE_MS}.
 */
export function enterBehind(before: EnterRun | undefined, sinceMs: number, isReadable: boolean): EnterRun {
  if (sinceMs < ALONE_MS) return "held";
  if (sinceMs >= (before === undefined ? FIRST_REPEAT_MS : LONGEST_DELAY_MS)) return isReadable ? "first" : "early";
  if (sinceMs >= FIRST_REPEAT_MS) return isReadable ? "again" : "early";
  return before === undefined || before === "early" ? "maybe" : "again";
}

export interface KeyRun {
  readonly key: string;
  presses: number;
  /** The latest press is surely a repeat: the terminal said so, or it came with another in one read. */
  repeat: boolean;
}

/** The slice of Ink's internal stdin emitter used here. */
interface InputEmitter {
  prependListener(event: "input", listener: (event: string) => void): unknown;
}

const ESC = "\u001b";
/** Keys sent as an escape sequence: arrows, Home, End, Tab with Shift, Delete, function keys, and kitty's `u` form. */
const KEY_SEQUENCE = /^\u001b(?:\[(?!<|\?|20[01]~)[0-9;:]*[A-FHPQSZ~u]|O[A-Za-z]|[^[\]PO_^])$/u;
const KITTY_ENTER = /^\u001b\[(?:13|57414)(?=[;:u])[0-9;:]*u$/u;
const KITTY_EVENT = /^\u001b\[[0-9:]+;[0-9]*:([123])/u;

/**
 * One read that holds Enters only. Enter can also arrive as a line feed, while one prompt takes the place of another.
 */
export function isEnterRun(event: string): boolean {
  return /^[\r\n]+$/u.test(event);
}

/** An event that is an Enter and nothing else, also with Alt. */
export function isEnterPress(event: string): boolean {
  return isEnterRun(event) || (event.startsWith(ESC) && pressedKey(event) === "enter");
}

/** An event that holds one key and nothing else, once or again and again: "111", but not "add to v1". */
export function isOneKey(event: string): boolean {
  return (
    event.startsWith(ESC) ||
    isEnterRun(event) ||
    Array.from(event).every((char) => char === event[0])
  );
}

/**
 * One press of one key. Not when the terminal says that the key is held down, or when several came in one read, as when
 * the app was busy meanwhile.
 */
export function isOnePress(event: string): boolean {
  return event.startsWith(ESC)
    ? KITTY_EVENT.exec(event)?.[1] !== "2"
    : Array.from(event.replaceAll("\r\n", "\r")).length === 1;
}

/** The key an input event ends with, or undefined for what is no key: a mouse or focus report, an answer, a paste mark. */
export function pressedKey(event: string): string | undefined {
  if (event === `${ESC}\r` || KITTY_ENTER.test(event)) return "enter";
  if (event.startsWith(ESC)) {
    return event === ESC || regExpTest(KEY_SEQUENCE, event)
      ? event.replace(/:[123](?=[;u~A-Z])/u, "")
      : undefined;
  }
  const last = Array.from(event).at(-1);
  return last === "\r" || last === "\n" ? "enter" : last;
}

export class KeyRuns {
  private run: KeyRun | undefined;
  /** The latest key, as {@link pressedKey} names it. */
  lastKey: string | undefined;
  /** Reading time between the latest press and the one before it when both were the same key (to {@link LONGEST_DELAY_MS}). */
  sinceSame: number | undefined;
  private readonly sincePress = createReadingClock(LONGEST_DELAY_MS);
  private readonly listeners = new Set<() => void>();

  /** `key` was pressed right before the first event that is seen here. */
  follows(key: string): void {
    this.lastKey = key;
    this.sincePress.restart();
  }

  /** What came last was the text of a paste, which is no key: a line end in it is no Enter that can still be down. */
  pasted(): void {
    this.run = undefined;
    this.lastKey = undefined;
    this.sinceSame = undefined;
  }

  /** The run of the latest press, until a pause that no held key makes. */
  current(): KeyRun | undefined {
    if (
      this.run !== undefined &&
      this.sincePress.elapsed() >= (this.run.presses > 1 ? REPEAT_MS : FIRST_REPEAT_MS)
    ) {
      this.run = undefined;
    }
    return this.run;
  }

  /** Reading time since `key` was pressed, when no other key came after it; {@link FIRST_REPEAT_MS} when one did or it is longer. */
  sincePressed(key: string): number {
    return this.lastKey === key ? this.sincePress.elapsed() : FIRST_REPEAT_MS;
  }

  /** Call `listener` for each key, before any key handler sees it. Returns how to stop. */
  onKey(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Every input event, before any handler acts on it. */
  see(event: string): void {
    const key = pressedKey(event);
    if (key === undefined) return;
    const kitty = KITTY_EVENT.exec(event)?.[1];
    if (kitty === "3") {
      if (this.run?.key === key) this.run = undefined;
      return;
    }
    const before = this.current();
    // Text in front of the key in the same read ended an earlier run of that key.
    const alone = isOneKey(event);
    this.sinceSame = this.lastKey === key && alone ? this.sincePress.elapsed() : undefined;
    this.lastKey = key;
    const run = before?.key === key && alone ? before : { key, presses: 0, repeat: false };
    const presses = alone && !event.startsWith(ESC) ? Array.from(event).length : 1;
    run.presses += presses;
    // Two presses in one read are a held key on a slow line, or keys that waited while the app was busy.
    run.repeat = kitty === "2" || presses > 1 || event === "\n";
    this.run = run;
    this.sincePress.restart();
    for (const listener of this.listeners) listener();
  }
}

const watched = new WeakMap<object, KeyRuns>();

/** The last key that was read and thrown away before anybody watched the keys. It can be held down still. */
let thrownAway: string | undefined;
export const enterThrownAway = (): void => {
  thrownAway = "enter";
};

/** Reading time since `key` was pressed at this emitter, see {@link KeyRuns.sincePressed}. Without {@link keyRuns} nobody counts it. */
export function sincePressed(emitter: object, key: string): number {
  return watched.get(emitter)?.sincePressed(key) ?? FIRST_REPEAT_MS;
}

/** The text of a paste came at this emitter, see {@link KeyRuns.pasted}. */
export function pastedAt(emitter: object): void {
  watched.get(emitter)?.pasted();
}

/** The runs of this emitter's keys. The App asks once when it starts, so a press before a card opens is known. */
export function keyRuns(emitter: InputEmitter): KeyRuns {
  let runs = watched.get(emitter);
  if (runs === undefined) {
    const created = new KeyRuns();
    if (thrownAway !== undefined) created.follows(thrownAway);
    thrownAway = undefined;
    emitter.prependListener("input", (event) => created.see(event));
    watched.set(emitter, created);
    runs = created;
  }
  return runs;
}
