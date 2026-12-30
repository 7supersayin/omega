/**
 * Marking with the mouse in the full-screen chat. The program asks the terminal for the mouse (the wheel has to scroll
 * the chat), so the terminal's own marking is off, and the chat does it: drag, two clicks for a word, three for a line,
 * further than the window with the chat scrolling along. Letting go copies.
 *
 * One click on the name of a file or a web address opens it. What counts is the name that stood there when the button went down, and the
 * button has to come up at the same place: whoever drags, or clicks twice, marks.
 *
 * A mark holds on to its words, not to rows of the window: whatever arrives, and also when an answer that is being written gets another form
 * above them (same-words.ts). Words that are not there any more are not shown as marked, and what was marked is still what is copied.
 */
import { bottomRowCount } from "./bottom-rows.js";
import type { MouseButtonEvent } from "./mouse.js";
import {
  lineAt,
  markCells,
  textBetween,
  withWord,
  wordAt,
  type DrawnLink,
  type DrawnRows,
  type TextPoint,
} from "./drawn-text.js";
import { sameRows, sameWords } from "./same-words.js";
import { forTerminal } from "./answer-files.js";

/** After so long without a movement nobody may hold the button any more: it can come up over another window, and the chat is not told. */
const RESTS_MS = 2000;
/** Two clicks at one place within this time belong together. */
const CLICKS_TOGETHER_MS = 400;
/** One step of the chat while the pointer is held beyond the window. */
const EDGE_STEP_MS = 40;
/** How long the word about a copy stands there. */
const COPIED_MS = 2_000;
/** A longer one, for each of its letters. */
const LETTER_MS = 90;
/** A name that was clicked stays lit so long. */
const LIT_MS = 250;

/** What the marks need to know about the scrolling chat. Rows of the window count from 0. */
export interface MarkedChat {
  /** The message that is drawn in this row of the window, and its own row there. */
  readonly pointAt: (row: number) => { readonly id: string; readonly row: number } | undefined;
  /** The terminal row (from 0) of the window's first row, and its height. */
  readonly window: () => { readonly top: number; readonly rows: number };
  /** The messages that are drawn now, in order, with their text. */
  readonly drawn: () => readonly string[];
  readonly textOf: (
    id: string,
    within?: { readonly from: number; readonly to: number },
  ) => DrawnRows | undefined;
  /** The place of a message in the chat. */
  readonly order: (id: string) => number;
  /** The messages between two of them, with both. */
  readonly between: (from: string, to: string) => readonly string[];
  /** False when there was nowhere to go. */
  readonly scrollBy: (rows: number) => boolean;
  /** Nothing moves while somebody marks. */
  readonly hold: (held: boolean) => void;
  readonly repaint: () => void;
  /** Puts the text on the clipboard; returns the word that says so, and a shorter one for a narrow window. */
  readonly copy: (text: string) => readonly string[];
  /** That word stands on the screen. */
  readonly said?: (word: string) => void;
  /** The found words stand in other rows now. */
  readonly foundMoved?: (from: TextPoint, to: TextPoint) => void;
  /** The found words are not in their message any more. */
  readonly foundLost?: () => void;
  /** The pointer rests while the button is held, or it moves again. */
  readonly rests?: (isResting: boolean) => void;
  /** The width of the window, for the word about a copy. */
  readonly columns: () => number;
  /** What opens in this cell of a message, as it is drawn there. Nothing where that row does not stand in row `onScreen` of the terminal. */
  readonly linkAt?: (
    id: string,
    row: number,
    col: number,
    onScreen: number,
  ) => DrawnLink | undefined;
  /** Opens it. False where a click opens nothing now: then it is an ordinary click. */
  readonly open?: (address: string) => boolean;
}

interface Range {
  readonly from: TextPoint;
  readonly to: TextPoint;
}

const isSamePlace = (a: TextPoint, b: TextPoint): boolean =>
  a.id === b.id && a.row === b.row && a.col === b.col;

export class ChatSelection {
  private marked: Range | undefined;
  /** The words that were found (chat-find.ts): shown as a mark is, but no key takes it away, and Ctrl+C does not copy it. */
  private found: Range | undefined;
  /** The message they stand in, as it was drawn then. */
  private foundText: DrawnRows | undefined;
  private press:
    | {
        readonly at: number;
        readonly col: number;
        /** The row of the terminal: the window can begin in another one while the button is held. */
        readonly line: number;
        readonly clicks: number;
        readonly start: Range;
        /** The address under the button when it went down. */
        readonly link: string | undefined;
      }
    | undefined;
  /** The name that is being clicked. */
  private lit: Range | undefined;
  private litTimer: ReturnType<typeof setTimeout> | undefined;
  private pointer: { readonly col: number; readonly line: number } | undefined;
  /** The chat was scrolled while the button is held: only then other words come under a pointer that rests. */
  private isCarried = false;
  /** The marked words are not in the chat any more. */
  private isLost = false;
  private lastClick:
    | { readonly at: number; readonly col: number; readonly line: number; readonly clicks: number }
    | undefined;
  private edge: ReturnType<typeof setInterval> | undefined;
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  private words: readonly string[] | undefined;
  private wordTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The text of marked messages, kept while they were drawn: the end of a long mark has left the screen. The places of the mark count in these
   * rows, so what is copied is what was marked.
   */
  private readonly texts = new Map<string, DrawnRows>();

  constructor(
    private readonly chat: MarkedChat,
    private readonly now: () => number = Date.now,
  ) {}

  get isMarked(): boolean {
    return this.marked !== undefined;
  }

  /** A button of the mouse. Returns "opened" for a click on a name, "click" for another one that marked nothing. */
  mouse(event: MouseButtonEvent): "opened" | "click" | "marking" | "beside" {
    const col = event.col - 1;
    const line = event.row - 1;
    if (event.kind === "press") {
      this.clear(); // the button before may never have come up here
      const { top, rows } = this.chat.window();
      if (event.button !== "left" || line < top || line >= top + rows) return "beside";
      return this.pressed(col, line, line - top);
    }
    if (this.press === undefined) return "beside";
    if (event.kind === "drag") {
      this.moves();
      if (col !== this.press.col || line !== this.press.line || this.marked !== undefined) {
        this.pointer = { col, line };
        this.light(undefined);
        this.follow();
        this.scrollAtEdge();
      }
      return "marking";
    }
    return this.released(col === this.press.col && line === this.press.line);
  }

  private pressed(col: number, line: number, row: number): "marking" | "beside" {
    const place = this.chat.pointAt(row);
    if (place === undefined) return "beside";
    const at = this.now();
    const last = this.lastClick;
    const again =
      last !== undefined &&
      at - last.at < CLICKS_TOGETHER_MS &&
      last.line === line &&
      Math.abs(last.col - col) <= 1;
    const clicks = again ? (last.clicks % 3) + 1 : 1;
    const start = this.unitAt({ ...place, col }, clicks);
    // The second click of two marks the word: the first one has opened it.
    const link =
      clicks === 1
        ? this.chat.linkAt?.(place.id, place.row, col, this.chat.window().top + row)
        : undefined;
    this.lastClick = { at, col, line, clicks };
    this.press = { at, col, line, clicks, start, link: link?.address };
    this.texts.clear();
    const text = this.chat.textOf(place.id);
    if (text !== undefined) this.texts.set(place.id, text);
    this.chat.hold(true);
    this.moves();
    if (link !== undefined)
      this.light({ from: { ...place, col: link.from }, to: { ...place, col: link.to } });
    if (clicks > 1) this.mark(start);
    return "marking";
  }

  private released(isSamePlace: boolean): "opened" | "click" | "marking" {
    const link = this.press?.link;
    this.letGo();
    if (this.marked !== undefined) {
      this.copy();
      return "marking";
    }
    if (link === undefined) return "click";
    this.litTimer = setTimeout(() => this.light(undefined), LIT_MS);
    if (!isSamePlace) return "marking";
    return this.chat.open?.(link) === true ? "opened" : "click";
  }

  private light(range: Range | undefined): void {
    clearTimeout(this.litTimer);
    if (range === undefined && this.lit === undefined) return;
    this.lit = range;
    this.chat.repaint();
  }

  /**
   * The button is up, or nobody will say so any more: the mouse was switched off, the pointer was in another pane when it
   * came up, a key was pressed. Without this the chat would stay where it is held, or run on at the edge.
   */
  letGo(): void {
    clearTimeout(this.restTimer);
    clearInterval(this.edge);
    this.edge = undefined;
    if (this.press === undefined) return;
    this.press = undefined;
    this.pointer = undefined;
    this.isCarried = false;
    this.chat.hold(false);
  }

  /** The pointer has moved with the button down. */
  private moves(): void {
    clearTimeout(this.restTimer);
    this.chat.rests?.(false);
    this.restTimer = setTimeout(() => this.chat.rests?.(true), RESTS_MS);
  }

  /** The wheel while a button is held marks further; while the chat runs at the edge, it ends that. */
  wheel(): void {
    if (this.edge !== undefined) this.letGo();
    else this.isCarried = this.press !== undefined;
  }

  /** What one click stands for: the cell, its word, or its line. */
  private unitAt(point: TextPoint, clicks: number): Range {
    const rows = clicks > 1 ? this.chat.textOf(point.id) : undefined;
    if (rows === undefined) return { from: point, to: point };
    if (clicks === 2) {
      const word = wordAt(rows, point.row, point.col);
      return { from: { ...point, col: word.from }, to: { ...point, col: word.to } };
    }
    const line = lineAt(rows, point.row);
    return {
      from: { ...point, row: line.from, col: 0 },
      to: { ...point, row: line.to, col: Number.MAX_SAFE_INTEGER },
    };
  }

  private isBefore(a: TextPoint, b: TextPoint): boolean {
    const order = this.chat.order(a.id) - this.chat.order(b.id);
    return order !== 0 ? order < 0 : a.row !== b.row ? a.row < b.row : a.col < b.col;
  }

  /** The mark goes from where the button went down to where the pointer is now. */
  private follow(): void {
    if (this.press === undefined || this.pointer === undefined) return;
    const { top, rows } = this.chat.window();
    const row = this.pointer.line - top;
    const place = this.chat.pointAt(Math.min(Math.max(0, row), rows - 1));
    if (place === undefined) return;
    const { start, clicks } = this.press;
    const col = row < 0 ? 0 : row >= rows ? Number.MAX_SAFE_INTEGER : Math.max(0, this.pointer.col);
    const end = this.unitAt({ ...place, col }, clicks);
    this.mark({
      from: this.isBefore(end.from, start.from) ? end.from : start.from,
      to: this.isBefore(start.to, end.to) ? end.to : start.to,
    });
  }

  private mark(range: Range): void {
    this.marked = range;
    this.isLost = false;
    this.keepTexts();
    this.chat.repaint();
  }

  private keepTexts(): void {
    if (this.marked === undefined || this.press === undefined) return;
    const from = this.chat.order(this.marked.from.id);
    const to = this.chat.order(this.marked.to.id);
    for (const id of this.chat.drawn()) {
      const at = this.chat.order(id);
      const rows = at >= from && at <= to ? this.chat.textOf(id) : undefined;
      if (rows !== undefined) this.texts.set(id, rows);
    }
  }

  private scrollAtEdge(): void {
    const beyond = (): number => {
      const { top, rows } = this.chat.window();
      const row = (this.pointer?.line ?? top) - top;
      // No pointer gets above the first row of the terminal: there the first row is the edge.
      if (row === 0 && top === 0 && (this.press?.line ?? 0) > 0) return 1;
      return row < 0 ? -row : row >= rows ? rows - 1 - row : 0;
    };
    if (beyond() === 0) {
      clearInterval(this.edge);
      this.edge = undefined;
      return;
    }
    this.edge ??= setInterval(() => {
      const rows = beyond();
      this.isCarried = true;
      if (rows !== 0 && this.chat.scrollBy(Math.sign(rows) * Math.min(4, Math.abs(rows)))) return;
      clearInterval(this.edge);
      this.edge = undefined;
    }, EDGE_STEP_MS);
  }

  /**
   * Every new layout: the marked words, and the found ones, may stand in other rows of their message now. Returns by how many rows they have
   * moved in it, so that whoever places the chat can leave them where they were on the screen. 0 when they are not on it: then somebody reads
   * elsewhere.
   */
  stay(): number {
    const ends = (): readonly (TextPoint | undefined)[] => [
      this.marked?.to ?? this.press?.start.from,
      this.marked?.from,
      this.found?.to,
    ];
    const before = ends();
    const seen = before.findIndex((end) => end !== undefined && this.isInWindow(end));
    for (const id of new Set([
      this.marked?.from.id,
      this.marked?.to.id,
      this.press?.start.from.id,
    ]))
      if (id !== undefined) this.stayIn(id);
    if (this.found !== undefined) this.stayFound(this.found);
    const [old, now] = [before[seen], ends()[seen]];
    return old === undefined || now?.id !== old.id ? 0 : now.row - old.row;
  }

  private isInWindow(point: TextPoint): boolean {
    const first = this.chat.pointAt(0);
    const last = this.chat.pointAt(this.chat.window().rows - 1);
    return (
      first !== undefined &&
      last !== undefined &&
      !this.isBefore(point, { ...first, col: 0 }) &&
      !this.isBefore({ ...last, col: Number.MAX_SAFE_INTEGER }, point)
    );
  }

  /** After {@link stay}, when the chat stands where it will be painted. */
  placed(): void {
    if (!this.isCarried) return;
    this.isCarried = false;
    if (this.marked !== undefined && this.press !== undefined) this.follow();
  }

  private stayIn(id: string): void {
    const before = this.texts.get(id);
    if (before === undefined || this.isLost) return;
    const ranges = [this.marked, this.press?.start].filter((one) => one !== undefined);
    const rows = ranges
      .flatMap(({ from, to }) => [from, to])
      .filter((one) => one.id === id)
      .map(({ row }) => row);
    // A mark from one message to another needs only the rows of its two ends; what lies between is read when it is copied.
    const within = { from: Math.min(...rows), to: Math.max(...rows) };
    const seen = this.chat.textOf(id, within);
    if (seen === undefined || sameRows(before, seen, within.from, within.to)) return;
    const after = this.chat.textOf(id);
    if (after === undefined) return;
    const start = this.press?.start;
    if (this.press !== undefined && start?.from.id === id) {
      const isPoint = start.from.row === start.to.row && start.from.col === start.to.col;
      const now = isPoint
        ? (sameWords(before, { from: start.from }, after)?.from ??
          sameWords(before, { to: start.from }, after)?.to)
        : undefined;
      const range = isPoint ? undefined : this.inOtherRows(start, id, before, after);
      if (now !== undefined)
        this.press = { ...this.press, start: { from: { id, ...now }, to: { id, ...now } } };
      else if (range !== undefined) this.press = { ...this.press, start: range };
    }
    if (this.marked !== undefined) {
      const range = this.inOtherRows(this.marked, id, before, after);
      if (range === undefined) {
        this.isLost = !this.movedOn(before, id);
        // Whoever goes on marking begins where the pointer is now.
        const here = this.chat.pointAt((this.press?.line ?? 0) - this.chat.window().top);
        if (this.isLost && this.press !== undefined && here !== undefined)
          this.press = {
            ...this.press,
            start: { from: { ...here, col: this.press.col }, to: { ...here, col: this.press.col } },
          };
        return;
      }
      this.marked = range;
    }
    this.texts.set(id, after);
  }

  private inOtherRows(
    range: Range,
    id: string,
    before: DrawnRows,
    after: DrawnRows,
  ): Range | undefined {
    const [hasFrom, hasTo] = [range.from.id === id, range.to.id === id];
    if (!hasFrom && !hasTo) return range;
    const now = sameWords(
      before,
      { ...(hasFrom ? { from: range.from } : {}), ...(hasTo ? { to: range.to } : {}) },
      after,
    );
    if (now === undefined) return undefined;
    return {
      from: now.from === undefined ? range.from : { id, ...now.from },
      to: now.to === undefined ? range.to : { id, ...now.to },
    };
  }

  /** The words of the running answer can stand in a message of their own now, when a step has begun after them. */
  private movedOn(before: DrawnRows, id: string): boolean {
    const { marked } = this;
    if (marked === undefined || marked.from.id !== id || marked.to.id !== id) return false;
    for (const other of [...this.chat.drawn()].reverse()) {
      const text = other === id ? undefined : this.chat.textOf(other);
      const now = text === undefined ? undefined : sameWords(before, marked, text);
      if (text === undefined || now?.from === undefined || now.to === undefined) continue;
      this.marked = { from: { id: other, ...now.from }, to: { id: other, ...now.to } };
      if (this.press !== undefined)
        this.press = { ...this.press, start: { from: this.marked.from, to: this.marked.from } };
      this.texts.set(other, text);
      return true;
    }
    return false;
  }

  private stayFound({ from, to }: Range): void {
    const before = this.foundText;
    if (before === undefined || from.id !== to.id) return;
    const seen = this.chat.textOf(from.id, { from: from.row, to: to.row });
    if (seen === undefined || sameRows(before, seen, from.row, to.row)) return;
    const after = this.chat.textOf(from.id);
    const now = after === undefined ? undefined : sameWords(before, { from, to }, after);
    if (now?.from === undefined || now.to === undefined) {
      this.found = undefined; // other words stand in their rows
      this.chat.foundLost?.();
      return;
    }
    this.found = { from: { id: from.id, ...now.from }, to: { id: from.id, ...now.to } };
    this.foundText = after;
    this.chat.foundMoved?.(this.found.from, this.found.to);
  }

  /** The running answer became this message. */
  renamed(before: string, after: string): void {
    const point = (one: TextPoint): TextPoint => (one.id === before ? { ...one, id: after } : one);
    const range = (one: Range): Range => ({ from: point(one.from), to: point(one.to) });
    if (this.marked !== undefined) this.marked = range(this.marked);
    if (this.found !== undefined) this.found = range(this.found);
    if (this.lit !== undefined) this.lit = range(this.lit);
    if (this.press !== undefined) this.press = { ...this.press, start: range(this.press.start) };
    const text = this.texts.get(before);
    if (text !== undefined) {
      this.texts.delete(before);
      this.texts.set(after, text);
    }
  }

  /** For Ctrl+C: copies what is marked where it can be seen, and nothing that was marked long ago. */
  copySeen(): boolean {
    const { rows } = this.chat.window();
    return (
      Array.from({ length: rows }, (_, row) => this.marksIn(row)).some(
        (part) => part !== undefined,
      ) && this.copy()
    );
  }

  /** Copies what is marked. False when there was nothing to copy. */
  private copy(): boolean {
    if (this.marked === undefined) return false;
    const { from, to } = this.marked;
    const text = this.chat
      .between(from.id, to.id)
      .map((id) => {
        const rows = this.texts.get(id) ?? this.chat.textOf(id) ?? [];
        return textBetween(
          rows,
          id === from.id ? from : { row: 0, col: 0 },
          id === to.id ? to : undefined,
        );
      })
      .join("\n")
      .replace(/^\n+|\n+$/gu, "");
    if (text.length === 0) return false;
    this.say(this.chat.copy(text));
    return true;
  }

  showFound(from: TextPoint | undefined, to: TextPoint | undefined): void {
    if (from === undefined && this.found === undefined) return;
    const { found } = this;
    this.found = from === undefined || to === undefined ? undefined : { from, to };
    // The same words once more: their rows count in the drawing in which they were found.
    const isSame =
      found !== undefined &&
      this.found !== undefined &&
      isSamePlace(found.from, this.found.from) &&
      isSamePlace(found.to, this.found.to);
    if (!isSame) this.foundText = from === undefined ? undefined : this.chat.textOf(from.id);
    this.chat.repaint();
  }

  /** The marked cells in a row of the window. */
  private marksIn(
    row: number,
    marked = this.marked,
  ): { readonly from: number; readonly to: number } | undefined {
    const place = this.chat.pointAt(row);
    if (marked === undefined || place === undefined || (this.isLost && marked === this.marked))
      return undefined;
    const { from, to } = marked;
    const begin = { ...place, col: 0 };
    const end = { ...place, col: Number.MAX_SAFE_INTEGER };
    if (this.isBefore(to, begin) || this.isBefore(end, from)) return undefined;
    return {
      from: this.isBefore(begin, from) ? from.col : 0,
      to: this.isBefore(to, end) ? to.col : Infinity,
    };
  }

  /** Words for the last row, the longest first: the first ones that have room stand there for a while. */
  say(words: readonly string[], forMs?: number): void {
    this.words = words;
    clearTimeout(this.wordTimer);
    this.wordTimer = setTimeout(
      () => {
        this.words = undefined;
        this.chat.repaint();
      },
      forMs ?? Math.max(COPIED_MS, (words[0]?.length ?? 0) * LETTER_MS),
    );
    this.chat.repaint();
  }

  clear(): void {
    this.letGo();
    this.light(undefined);
    if (this.marked === undefined) return;
    this.marked = undefined;
    this.isLost = false;
    this.texts.clear();
    this.chat.repaint();
  }

  end(): void {
    clearTimeout(this.restTimer);
    clearInterval(this.edge);
    clearTimeout(this.wordTimer);
    clearTimeout(this.litTimer);
  }

  /** The painted screen as the terminal gets it, with what is marked in it. */
  paint(painted: string): string {
    const output = forTerminal(painted);
    const shown = this.marked ?? this.lit ?? this.found;
    if (shown === undefined && this.words === undefined) return output;
    const { top, rows } = this.chat.window();
    const lines = output.split("\n");
    if (shown !== undefined) {
      for (let row = 0; row < rows; row += 1) {
        const marks = this.marksIn(row, shown);
        const line = lines[top + row];
        if (marks !== undefined && line !== undefined)
          lines[top + row] = markCells(line, marks.from, marks.to);
      }
    }
    // Below the message box, in the last row there is: over the chat it would cover what was just marked.
    if (this.words !== undefined) {
      const { words } = this;
      const last = withWord(
        lines.at(-1)!,
        words,
        this.chat.columns(),
        bottomRowCount(lines.length, this.chat.columns()) === 1,
      );
      lines[lines.length - 1] = last;
      const said = words.find((word) => last.includes(word));
      if (said !== undefined) queueMicrotask(() => this.chat.said?.(said));
    }
    return lines.join("\n");
  }
}
