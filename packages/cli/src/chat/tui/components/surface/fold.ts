/**
 * Sentences in rows of their own. Ink wraps a text only after the colours of the words in it were written, and then the rows after the
 * first have lost them, and the surface with them. A row that was folded here is a text of its own, so each says its colours again.
 */
import { cellWidth, headOf } from "../../../cell-width.js";
import { asWords, type Word, type Wording } from "./Words.js";

/** No last row is shorter where the one before it can give words away. */
const FEWEST_CELLS = 14;

interface Part extends Word {
  /** Cells of the blanks before it in its row. */
  readonly gap: number;
  readonly cells: number;
}

/** The words in rows of at most `room` cells: broken between words, and inside one only where it is longer than a row. */
export function foldWords(words: Wording, room: number): readonly (readonly Word[])[] {
  const width = Math.max(1, room);
  const rows: Part[][] = [[]];
  let used = 0;
  let gap = 0;
  const breakRow = (): void => {
    rows.push([]);
    used = 0;
    gap = 0;
  };
  const pieces = asWords(words).flatMap(({ text, ...look }) =>
    text.split(/(\n| +)/u).flatMap((piece) => (piece === "" ? [] : [{ look, piece }])),
  );
  const isWord = (at: number): boolean =>
    pieces[at] !== undefined && !/^[\n ]/u.test(pieces[at].piece);
  pieces.forEach(({ look, piece }, at) => {
    if (piece === "\n") {
      breakRow();
      return;
    }
    if (piece.startsWith(" ")) {
      gap += piece.length;
      return;
    }
    // A word can be made of parts with colours of their own: they stay together where a row can hold them.
    if (!isWord(at - 1) && isWord(at + 1)) {
      let cells = 0;
      for (let part = at; isWord(part); part += 1) cells += cellWidth(pieces[part]!.piece);
      if (used > 0 && cells <= width && used + gap + cells > width) breakRow();
    }
    let rest = piece;
    while (rest !== "") {
      const cells = cellWidth(rest);
      if (used > 0 && used + gap + cells > width) {
        breakRow();
        continue;
      }
      const part = cells > width ? headOf(rest, width) || rest : rest;
      rows.at(-1)!.push({ ...look, text: part, gap: used === 0 ? 0 : gap, cells: cellWidth(part) });
      used += (used === 0 ? 0 : gap) + cellWidth(part);
      gap = 0;
      rest = rest.slice(part.length);
      if (rest !== "") breakRow();
    }
  });
  balanceEnd(rows, width);
  return rows.map(joined);
}

/** Words that look the same are one again: so a hint is still a hint, and a row is a few texts and not one for each word. */
function joined(row: readonly Part[]): readonly Word[] {
  const out: {
    text: string;
    tone: Word["tone"];
    bold: Word["bold"];
    underline?: Word["underline"];
  }[] = [];
  for (const { text, tone, bold, underline, gap } of row) {
    const said = `${" ".repeat(gap)}${text}`;
    const last = out.at(-1);
    if (
      last !== undefined &&
      last.tone === tone &&
      last.bold === bold &&
      last.underline === underline
    )
      last.text += said;
    else out.push({ text: said, tone, bold, ...(underline === undefined ? {} : { underline }) });
  }
  return out;
}

const cellsOf = (row: readonly Part[]): number =>
  row.reduce((sum, { gap, cells }) => sum + gap + cells, 0);

/** The last row of a sentence is not a single short word. */
function balanceEnd(rows: Part[][], width: number): void {
  const last = rows.at(-1),
    before = rows.at(-2);
  if (last === undefined || before === undefined || last.length === 0) return;
  while (before.length > 2 && cellsOf(last) < Math.min(FEWEST_CELLS, width / 2)) {
    const moved = before.at(-1)!;
    // One that stands right behind another without a blank belongs to it.
    if (moved.gap === 0 || cellsOf(last) + 1 + moved.cells > width) return;
    // A long word would leave a hole in the row above.
    if (cellsOf(before) - moved.gap - moved.cells < cellsOf(last) + 1 + moved.cells) return;
    before.pop();
    last[0] = { ...last[0]!, gap: 1 };
    last.unshift({ ...moved, gap: 0 });
  }
}
