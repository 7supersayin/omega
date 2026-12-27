import { insideMargins, surfacePad } from "../../page.js";

/**
 * The columns for the words of a card, for whoever breaks them into rows. Where a window has no column beside the words, the frame that
 * stands for a surface takes two of theirs; `isBare`: this card has no frame in any terminal.
 */
export const cardWordsWidth = (columns: number, isBare = false): number =>
  isBare || surfacePad(columns) > 0 ? insideMargins(columns) : Math.max(1, Math.floor(columns) - 2);
