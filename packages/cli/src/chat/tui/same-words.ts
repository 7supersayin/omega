/**
 * Finds words again in another drawing of the same message. An answer changes its form while it is written: a code block gets its frame and breaks
 * its lines, a table gets its columns, `**bold**` loses its signs, and what stood in row 7 stands in row 9 then. Letters and digits are the same in
 * every form; signs, blanks and breaks are not.
 */
import { cellsAtMost } from "ink";
import { cellsOf, wordsIn, type DrawnRows } from "./drawn-text.js";

interface CellPoint {
  readonly row: number;
  readonly col: number;
}
export interface CellRange {
  readonly from: CellPoint;
  readonly to: CellPoint;
}

/** So many letters beside a place tell it from others where the same words stand. */
const BESIDE = 40;
/** Where only one end is known, or the words between the ends have changed, so many letters stand for it; fewer where these have changed. */
const ENOUGH = [24, 12, 6];

const bare = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");

interface Letters {
  readonly text: string;
  /** For each row the letters before it. */
  readonly begins: readonly number[];
}

function lettersOf(rows: DrawnRows): Letters {
  let text = "";
  const begins = rows.map((row) => {
    const before = text.length;
    text += wordsIn(row)
      .map((piece) => bare(piece.text))
      .join("");
    return before;
  });
  return { text, begins };
}

/** The letters before a cell; `isWith`: and in it. */
function lettersUpTo(
  rows: DrawnRows,
  { text, begins }: Letters,
  { row, col }: CellPoint,
  isWith: boolean,
): number {
  const before = begins[row];
  if (before === undefined) return row < 0 ? 0 : text.length;
  let count = before;
  for (const piece of wordsIn(rows[row])) {
    if (piece.x > col) break;
    const isWhole = piece.x + cellsAtMost(piece.text) <= col;
    const seen = isWhole
      ? piece.text
      : cellsOf(piece.text)
          .filter((cell) => (isWith ? piece.x + cell.at <= col : piece.x + cell.at < col))
          .map((cell) => cell.value)
          .join("");
    count += bare(seen).length;
  }
  return count;
}

interface RowCell {
  readonly value: string;
  readonly from: number;
  readonly to: number;
}
const cellsIn = (rows: DrawnRows, row: number): readonly RowCell[] =>
  wordsIn(rows[row]).flatMap((piece) =>
    cellsOf(piece.text).map(({ value, at, width }) => ({
      value,
      from: piece.x + at,
      to: piece.x + at + width - 1,
    })),
  );

interface Place {
  readonly row: number;
  readonly cells: readonly RowCell[];
  readonly index: number;
}

/** Where the letter with this number stands: its row, and its place among the cells of that row. */
function placeOf(rows: DrawnRows, { text, begins }: Letters, letter: number): Place | undefined {
  if (letter < 0 || letter >= text.length) return undefined;
  let [from, to] = [0, begins.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (begins[middle]! <= letter) from = middle + 1;
    else to = middle;
  }
  const row = from - 1;
  const cells = cellsIn(rows, row);
  let left = letter - begins[row]!;
  for (const [index, cell] of cells.entries()) {
    const count = bare(cell.value).length;
    if (left < count) return { row, cells, index };
    left -= count;
  }
  return undefined;
}

/** How many letters are the same, counted from these two places on. */
function alike(a: string, atA: number, b: string, atB: number, step: 1 | -1): number {
  let count = 0;
  while (count < BESIDE) {
    const [one, other] = [a[atA + step * count], b[atB + step * count]];
    if (one === undefined || one !== other) return count;
    count += 1;
  }
  return count;
}

/** The place in `text` where these letters of `old` stand now: where most is the same beside them, and then the nearest one. */
function findAgain(text: string, old: string, start: number, end: number): number | undefined {
  const wanted = old.slice(start, end);
  if (wanted === "") return undefined;
  let best: { readonly at: number; readonly same: number; readonly far: number } | undefined;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    const same =
      alike(old, start - 1, text, at - 1, -1) + alike(old, end, text, at + wanted.length, 1);
    const far = Math.abs(at - start);
    if (best === undefined || same > best.same || (same === best.same && far < best.far))
      best = { at, same, far };
  }
  return best?.at;
}

/** The cells after a place, or before it, from row to row. */
function* cellsBeside(rows: DrawnRows, place: Place, step: 1 | -1): Generator<Place> {
  let { row, cells, index } = place;
  for (;;) {
    index += step;
    while (index < 0 || index >= cells.length) {
      row += step;
      if (row < 0 || row >= rows.length) return;
      cells = cellsIn(rows, row);
      index = step === 1 ? 0 : cells.length - 1;
    }
    yield { row, cells, index };
  }
}

const isBlank = (cell: RowCell): boolean => cell.value.trim() === "";

/**
 * Where the mark ends in the new drawing: at its last letter, or at the signs behind it that were marked and still stand there. They can stand
 * in rows without any letter, as the brace that closes a piece of code does. `step` -1: the same for where it begins.
 */
function endOf(
  before: DrawnRows,
  old: Place | undefined,
  end: CellPoint,
  after: DrawnRows,
  now: Place | undefined,
  step: 1 | -1,
): CellPoint | undefined {
  if (old === undefined || now === undefined) return undefined;
  const signs: string[] = [];
  let lastRow = old.row;
  for (const { row, cells, index } of cellsBeside(before, old, step)) {
    const cell = cells[index]!;
    const isBeyond = step === 1 ? cell.from > end.col : cell.from < end.col;
    if ((row - end.row) * step > 0 || (row === end.row && isBeyond)) break;
    if (isBlank(cell)) continue;
    signs.push(cell.value);
    lastRow = row;
  }
  let last = now;
  let count = 0;
  for (const place of cellsBeside(after, now, step)) {
    if (count === signs.length) break;
    const cell = place.cells[place.index]!;
    if (isBlank(cell)) continue;
    if (cell.value !== signs[count]) break;
    count += 1;
    last = place;
  }
  const rest = step === 1 ? last.cells.slice(last.index + 1) : last.cells.slice(0, last.index);
  const isWholeRow =
    end.row !== lastRow || (step === 1 ? end.col >= Number.MAX_SAFE_INTEGER : end.col === 0);
  const edge = last.cells[last.index]!;
  if (isWholeRow && rest.every(isBlank))
    return { row: last.row, col: step === 1 ? Number.MAX_SAFE_INTEGER : 0 };
  return { row: last.row, col: step === 1 ? edge.to : edge.from };
}

/**
 * The same words in the new drawing, or undefined when they are not in it. Without `to` only the place where they begin is looked for, without
 * `from` only the one where they end.
 */
export function sameWords(
  before: DrawnRows,
  range: { readonly from?: CellPoint | undefined; readonly to?: CellPoint | undefined },
  after: DrawnRows,
): { readonly from?: CellPoint; readonly to?: CellPoint } | undefined {
  const [was, is] = [lettersOf(before), lettersOf(after)];
  const start = range.from === undefined ? 0 : lettersUpTo(before, was, range.from, false);
  const end = range.to === undefined ? was.text.length : lettersUpTo(before, was, range.to, true);
  if (end < start) return undefined;
  // Signs alone have no letters of their own: they are found between the letters beside them.
  const isSigns = end === start;
  const isWhole = range.from !== undefined && range.to !== undefined && !isSigns;
  const whole = isWhole ? findAgain(is.text, was.text, start, end) : undefined;
  let first = whole;
  let last = whole === undefined ? undefined : whole + end - start - 1;
  // Each end alone, by fewer and fewer letters: the words beside it can have changed as well.
  for (const letters of whole === undefined ? ENOUGH : []) {
    const count = isSigns ? letters : Math.min(letters, end - start);
    if (range.from !== undefined) first ??= findAgain(is.text, was.text, start, start + count);
    const at =
      range.to === undefined || last !== undefined
        ? undefined
        : findAgain(is.text, was.text, Math.max(0, end - count), end);
    if (at !== undefined) last = at + Math.min(count, end) - 1;
  }

  const letter = (at: number | undefined) =>
    at === undefined ? undefined : placeOf(after, is, at);
  const from =
    range.from && endOf(before, placeOf(before, was, start), range.from, after, letter(first), -1);
  const to =
    range.to && endOf(before, placeOf(before, was, end - 1), range.to, after, letter(last), 1);
  if ((range.from && !from) || (range.to && !to)) return undefined;
  if (
    from !== undefined &&
    to !== undefined &&
    (to.row < from.row || (to.row === from.row && to.col < from.col))
  )
    return undefined;
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

/** Whether the rows `from` to `to` look the same in both drawings. */
export function sameRows(before: DrawnRows, after: DrawnRows, from: number, to: number): boolean {
  for (let row = Math.max(0, from); row <= to; row += 1) {
    const [a, b] = [before[row], after[row]];
    if (a === undefined || b === undefined) {
      if (a !== b) return false;
      continue;
    }
    if (
      a.length !== b.length ||
      a.some((piece, at) => piece.x !== b[at]!.x || piece.text !== b[at]!.text)
    )
      return false;
  }
  return true;
}
