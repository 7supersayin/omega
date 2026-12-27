/**
 * Two rows of the scrolling chat answer a click: the person's own message at its top, and the line below it that says what is new. A click is
 * a button that goes down and comes up in the same row. Neither is ever the beginning of a mark (chat-selection.ts).
 */
import type { MouseButtonEvent } from "./mouse.js";

export interface ClickedRows {
  /** The terminal rows from 0; undefined while the row is not there. */
  readonly ownMessage: () => number | undefined;
  readonly below: () => number | undefined;
  readonly goToOwnMessage: () => void;
  readonly goToEnd: () => void;
}

export class ChatRows {
  private pressed: { readonly row: number; readonly go: () => void } | undefined;

  constructor(private readonly rows: ClickedRows) {}

  /** True when this button belongs to one of the two rows. */
  mouse({ kind, button, row: from1 }: MouseButtonEvent): boolean {
    const row = from1 - 1;
    if (kind === "press") {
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
    const { pressed } = this;
    if (pressed === undefined) return false;
    if (kind === "release") {
      this.pressed = undefined;
      if (row === pressed.row) pressed.go();
    }
    return true;
  }
}
