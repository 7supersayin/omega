/**
 * Two rows of the scrolling chat answer a click: the person's own message at its top, and the line below it that says what is new. A click is
 * a button that goes down and comes up in the same row. And the thumb of the scroll bar goes with the hand. None of them is ever the
 * beginning of a mark (chat-selection.ts).
 */
import type { MouseButtonEvent } from "./mouse.js";

/** The scroll bar as it was painted last, in cells of the terminal from 0. */
export interface PaintedBar {
  readonly column: number;
  readonly top: number;
  readonly rows: number;
  /** The rows of the bar that its thumb takes, from the first to before the last one. */
  readonly from: number;
  readonly to: number;
}

export interface ClickedRows {
  /** The terminal rows from 0; undefined while the row is not there. */
  readonly ownMessage: () => number | undefined;
  readonly below: () => number | undefined;
  readonly goToOwnMessage: () => void;
  readonly goToEnd: () => void;
  /** Undefined while there is none. */
  readonly bar?: () => PaintedBar | undefined;
  /** Goes to this part of the way from the beginning of the chat (0) to its end (1). */
  readonly goToPart?: (part: number) => void;
}

export class ChatRows {
  private pressed: { readonly row: number; readonly go: () => void } | undefined;

  /** The thumb that is held, and in which of its rows. At the end of the chat no bar is painted, and it is held all the same. */
  private held: { readonly bar: PaintedBar; readonly at: number } | undefined;

  constructor(private readonly rows: ClickedRows) {}

  /** True when this button belongs to one of the two rows or to the bar. */
  mouse({ kind, button, row: from1, col }: MouseButtonEvent): boolean {
    const row = from1 - 1;
    if (kind === "press") {
      this.held = undefined;
      const bar = button === "left" ? this.rows.bar?.() : undefined;
      if (
        bar !== undefined &&
        col - 1 === bar.column &&
        row >= bar.top &&
        row < bar.top + bar.rows
      ) {
        const on = row - bar.top;
        const isOnThumb = on >= bar.from && on < bar.to;
        this.pressed = undefined;
        this.held = { bar, at: isOnThumb ? on - bar.from : (bar.to - bar.from) >> 1 };
        if (!isOnThumb) this.carry(row);
        return true;
      }
      const { ownMessage, below, goToOwnMessage, goToEnd } = this.rows;
      const go =
        button !== "left"
          ? undefined
          : row === ownMessage()
            ? goToOwnMessage
            : row === below()
              ? goToEnd
              : undefined;
      this.pressed = go === undefined ? undefined : { row, go };
      return go !== undefined;
    }
    if (this.held !== undefined) {
      const current = this.rows.bar?.();
      if (
        current !== undefined &&
        (current.column !== this.held.bar.column ||
          current.top !== this.held.bar.top ||
          current.rows !== this.held.bar.rows)
      ) {
        this.held = undefined;
        return true;
      }
      if (kind === "drag") this.carry(row);
      else this.held = undefined;
      return true;
    }
    const { pressed } = this;
    if (pressed === undefined) return false;
    if (kind === "release") {
      this.pressed = undefined;
      if (row === pressed.row) pressed.go();
    }
    return true;
  }

  /** Drop any in-flight click or scrollbar drag (e.g. when the terminal resizes). */
  clear(): void {
    this.pressed = undefined;
    this.held = undefined;
  }

  /** The thumb goes to the row of the pointer, no further than the bar. */
  private carry(row: number): void {
    const { bar, at } = this.held!;
    const last = bar.rows - (bar.to - bar.from);
    this.rows.goToPart?.(last <= 0 ? 0 : Math.min(last, Math.max(0, row - bar.top - at)) / last);
  }
}
