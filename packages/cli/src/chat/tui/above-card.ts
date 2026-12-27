/**
 * What stands in the chat above a list, a page or a question, and at its upper edge while one scrolls: only whole things. It is worked out
 * on the painted rows of the finished picture (use-fullscreen-transcript.ts), so nothing is laid out or drawn a second time for it. A
 * thing is what stands between two empty rows: a message, a sentence, a table with its head, a surface.
 */
import { stripVTControlCharacters } from "node:util";

export interface SeenRow {
  readonly hasWords: boolean;
  /** A surface lies there, or half of its edge. */
  readonly isFilled: boolean;
  /** Which edge of a surface it is. */
  readonly edge?: "upper" | "lower" | undefined;
}

/** The colour of a ground, wherever it stands among the settings of a sequence. The numbers of an ink or of an underline (38 and 58) are none, also where they are 40 to 48. */
const FILL =
  /\u001b\[(?:(?:[35]8(?::[\d:]*|;5;\d*|;2;\d*;\d*;\d*)|(?!4[0-8]|10[0-7]|[35]8)\d*(?::[\d:]*)?);)*(?:4[0-8]|10[0-7])[;:m]/u;

export function seenRow(painted: string): SeenRow {
  const plain = stripVTControlCharacters(painted);
  return {
    hasWords: plain.replace(/[▀▄]/gu, "").trim() !== "",
    isFilled: FILL.test(painted) || /[▀▄]/u.test(plain),
    edge: /▄{2}/u.test(plain) ? "upper" : /▀{2}/u.test(plain) ? "lower" : undefined,
  };
}

const isEmpty = (row: SeenRow | undefined): boolean =>
  row !== undefined && !row.hasWords && !row.isFilled;

/** The row behind the thing that `from` belongs to. */
function endOfThing(rows: readonly SeenRow[], from: number): number {
  let at = from + 1;
  while (at < rows.length && !isEmpty(rows[at]) && rows[at]!.isFilled === rows[from]!.isFilled)
    at += 1;
  return at;
}

/** The row behind the thing with these words, for whoever has no room to show all of it. Undefined where nothing else would be left. */
export function behindThing(rows: readonly SeenRow[], words: number): number | undefined {
  const end = endOfThing(rows, words);
  return rows.slice(end).some(({ hasWords }) => hasWords) ? end : undefined;
}

/**
 * The first row that may be seen, of those from `covered` on; whoever paints leaves the ones before it empty. What the upper edge has left of
 * a surface is not shown when no word of it is there. While a card is open (`isWhole`) the rest of a sentence or of a table is not shown
 * either, unless nothing else would be left; text that one reads by hand moves row by row.
 */
export function firstWholeRow(rows: readonly SeenRow[], covered: number, isWhole: boolean): number {
  const words = rows.findIndex((row, at) => at >= covered && row.hasWords);
  if (words < 0) return covered;
  let first = covered;
  for (let at = words - 1; at >= covered; at -= 1)
    if (!rows[at]!.isFilled) {
      if (rows.slice(covered, at).some(({ isFilled }) => isFilled)) first = at;
      break;
    }
  const begins = rows.findIndex((row, at) => at >= first && !isEmpty(row));
  const before = rows[begins - 1];
  // Behind an empty row, or behind something of another kind, a thing begins; what stands in the very first row may be cut.
  const isCut =
    begins === covered &&
    rows[begins]!.edge !== "upper" &&
    (before === undefined || (!isEmpty(before) && before.isFilled === rows[begins]!.isFilled));
  if (!isWhole || !isCut) return first;
  return behindThing(rows, begins) ?? first;
}

/**
 * The last rows that are not shown above the row about newer lines: always one, to keep it apart, and with it the edge of a surface that only
 * begins there, or its title when nothing more of it is seen. They count as newer lines.
 */
export function rowsLeftOutBelow(rows: readonly SeenRow[]): number {
  const last = rows.at(-1);
  if (last === undefined || isEmpty(last)) return 0;
  let begins = rows.length - 1;
  while (last.isFilled && begins > 0 && rows[begins - 1]!.isFilled) begins -= 1;
  const surface = rows.slice(begins);
  // Its lower edge is in sight; one without half signs is a whole row, as the upper one.
  const isClosed =
    last.edge === "lower" ||
    (surface.length > 1 && surface[0]!.edge === undefined && !last.hasWords);
  const isBegun =
    !surface[0]!.hasWords && !isClosed && surface.filter(({ hasWords }) => hasWords).length <= 1;
  return isBegun ? surface.length : 1;
}

/** Fewer rows no card can do with: its two edges, a title, one thing and the keys. */
const FEWEST = 5;

/**
 * The most rows that a list or a page may take, so that the person's own message still stands above it: hand it to `ListCard` and `PageCard`
 * as `room`. `free`: the rows of the window without everything that stands below the card (the empty row, the live row, the message box, the bottom rows).
 */
export const roomForCard = (
  free: number,
  { isLow, hasSurfaces }: { readonly isLow: boolean; readonly hasSurfaces: boolean },
): number => Math.max(FEWEST, free - (isLow ? 2 : hasSurfaces ? 5 : 3));
