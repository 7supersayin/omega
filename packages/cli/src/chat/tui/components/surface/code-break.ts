/**
 * Where a line of code goes on in the next row. As few rows as possible; among those the breaks that tear least: outside of brackets before
 * inside, never between two brackets, never inside `(item) =>`, a text in quotes or `[item.id]`, never before a sign, and never between
 * `await` and what it waits for. Every place that shows code asks here, so a line looks the same in an answer, on a card and in a file.
 * For whole lines only: the breaks of a line that is still being written move while it grows.
 */
import { cellsAtMost } from "ink";
import { cellWidth, headOf, widthMayVary } from "../../../cell-width.js";

/** Kept in one row: the names before an arrow, a text in quotes, what stands between square brackets. */
const WHOLE = /\([\w\s,]*\)\s*=>|"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/gu;
/** No row begins with one of these. */
const SIGN = /[-+*/<>=!&|?:);,. ]/u;
/** Words that want the next one in the same row. */
const HOLDS = /\b(?:await|return|new|const|let|of|in|async|function|export|import|from|typeof) $/u;
/** A longer line is data: nobody reads it by its brackets. */
const LONGEST = 2_000;

/** Cells of a text by the count of Ink, in every terminal enough. */
const cellsOf = (text: string): number =>
  widthMayVary(text) ? cellsAtMost(text) : cellWidth(text);

interface Place {
  /** The row ends before this letter. */
  readonly at: number;
  /** How much a break here tears. */
  readonly price: number;
}

function placesOf(line: string): readonly Place[] {
  const shut = new Uint8Array(line.length + 1);
  for (const { 0: whole, index } of line.matchAll(WHOLE))
    shut.fill(1, index + 1, index + whole.length);
  const places: Place[] = [];
  const from = line.length - line.trimStart().length;
  let deep = 0;
  for (let at = 0; at < line.length; at += 1) {
    const before = line[at - 1];
    if (at > from && shut[at] === 0 && (before === " " || before === "(") && !SIGN.test(line[at]!))
      places.push({
        at,
        price:
          10 * Math.max(0, deep) +
          (before === " " && HOLDS.test(line.slice(Math.max(0, at - 12), at)) ? 6 : 0),
      });
    if ("([{".includes(line[at]!)) deep += 1;
    else if (")]}".includes(line[at]!)) deep -= 1;
  }
  return places;
}

/** The last places of the rows with the fewest rows, then the lowest price, then the fullest rows; undefined where one piece is longer than a row. */
function bestBreaks(line: string, room: number, later: number): readonly number[] | undefined {
  const places = [{ at: 0, price: 0 }, ...placesOf(line), { at: line.length, price: 0 }];
  const last = places.length - 1;
  const best: (
    | { readonly rows: number; readonly price: number; readonly next: number }
    | undefined
  )[] = [];
  best[last] = { rows: 0, price: 0, next: last };
  for (let from = last - 1; from >= 0; from -= 1) {
    const width = from === 0 ? room : later;
    for (let to = from + 1; to <= last; to += 1) {
      if (cellsOf(line.slice(places[from]!.at, places[to]!.at).trimEnd()) > width) break;
      const rest = best[to];
      if (rest === undefined) continue;
      const [rows, price] = [rest.rows + 1, rest.price + places[to]!.price];
      const now = best[from];
      if (now === undefined || rows < now.rows || (rows === now.rows && price <= now.price))
        best[from] = { rows, price, next: to };
    }
  }
  if (best[0] === undefined) return undefined;
  const ends: number[] = [];
  for (let at = best[0].next; ; at = best[at]!.next) {
    ends.push(places[at]!.at);
    if (at === last) return ends;
  }
}

/** The first row where a piece is longer than a row: behind a comma, a bracket that opens or a blank, or where the row is full. */
function fullRow(line: string, width: number): string {
  let head = headOf(line, width);
  while (head.length > 1 && cellsOf(head) > width) head = headOf(head, cellWidth(head) - 1);
  const breaksAt = (at: number): boolean =>
    " (,;".includes(line[at - 1]!) &&
    !"();".includes(line[at] ?? " ") &&
    line.slice(0, at).trim() !== "";
  let end = line[head.length] === " " ? head.length + 1 : head.length;
  while (end > head.length / 2 && !breaksAt(end)) end -= 1;
  return line.slice(0, end <= head.length / 2 ? Math.max(1, head.length) : end);
}

/** How far the rows after the first one are set in: two columns further than the line, and never past the middle. */
export const hangOf = (line: string, room: number): number =>
  Math.min(line.length - line.trimStart().length + 2, Math.floor(room / 2));

/**
 * A line of code in rows of at most `room` cells. The rows after the first one are {@link hangOf} narrower, for they are set in. Together
 * they are the line, letter for letter: a blank at the end of a row may stand outside of it, so draw each row without it.
 */
export function breakCode(line: string, room: number): readonly string[] {
  const width = Math.max(1, room);
  if (cellsOf(line.trimEnd()) <= width) return [line];
  const later = Math.max(1, width - hangOf(line, width));
  const rows: string[] = [];
  let rest = line;
  while (rest !== "") {
    const own = rows.length === 0 ? width : later;
    if (cellsOf(rest.trimEnd()) <= own) {
      rows.push(rest);
      break;
    }
    const ends = rest.length > LONGEST ? undefined : bestBreaks(rest, own, later);
    if (ends !== undefined) {
      let from = 0;
      for (const end of ends) {
        rows.push(rest.slice(from, end));
        from = end;
      }
      break;
    }
    const row = fullRow(rest, own);
    rows.push(row);
    rest = rest.slice(row.length);
  }
  return rows;
}
