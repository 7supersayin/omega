/**
 * The rows of the texts that stand in the chat, kept for as long as they stand there. A mark that is drawn with the mouse asks for them again at
 * each step of the hand, and to lay out a line of emoji or of Hindi takes a thousand times as long as to look it up.
 */
import { widthVersion } from "../cell-width.js";

interface Kept {
  readonly text: string;
  readonly width: number;
  /** How the signs were counted then (cell-width.ts). */
  readonly version: number;
  readonly lines: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** By the box that draws a text: when it is gone from the screen, its rows go with it. */
const kept = new WeakMap<object, Kept>();

/** The rows of every line of `text`. `layOut` is asked only for lines that `box` did not hold in this width before. */
export function keptRows(
  box: object,
  text: string,
  width: number,
  layOut: (line: string, width: number) => readonly string[],
): readonly (readonly string[])[] {
  const version = widthVersion();
  const before = kept.get(box);
  const isSame = before !== undefined && before.width === width && before.version === version;
  if (isSame && before.text === text) return before.rows;
  const lines = text.split("\n");
  // An answer that is written gets longer at its end: what stands above has its rows already.
  const rows = lines.map((line, at) =>
    isSame && before.lines[at] === line ? before.rows[at]! : layOut(line, width),
  );
  kept.set(box, { text, width, version, lines, rows });
  return rows;
}
