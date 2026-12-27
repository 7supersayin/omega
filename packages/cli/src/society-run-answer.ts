/**
 * The answer of `omega society run` at a terminal: drawn as the line chat draws one, and no word is cut at the edge. In a pipe and
 * with `--json` it stays as it was written, and nothing of this is loaded.
 */
import { renderAssistant } from "./chat-render.js";
import { cellWidth } from "./chat/cell-width.js";
import { regExpExec, regExpReplace, regExpTest } from "./own-fields.js";

const SIGNS_OF_THE_TERMINAL = /\u001b(?:\[[0-9;]*m|\]8;;[^\u0007\u001b]*(?:\u0007|\u001b\\))/gu;
/** Code and tables: whoever copies such a line needs it whole. */
const KEEPS_ITS_FORM = /^\s*[│┌├└─]/u;
/** What the next rows of a paragraph stand under: its own first word, not its number or its dot. */
const BEFORE_THE_WORDS = /^\s*(?:(?:•|▏|\d+\.)\s+)?/u;

export function answerAtTerminal(answer: string, columns: number, isColoured: boolean): string {
  return renderAssistant(answer, { color: isColoured, width: columns, laidOut: true })
    .split("\n")
    .map((line) => atWords(line, columns))
    .join("\n");
}

const plain = (text: string): string => regExpReplace(text, SIGNS_OF_THE_TERMINAL, "");
const widthOf = (text: string): number => cellWidth(plain(text));

function atWords(line: string, columns: number): string {
  if (widthOf(line) <= columns || regExpTest(KEEPS_ITS_FORM, plain(line))) return line;
  const before = widthOf(regExpExec(BEFORE_THE_WORDS, plain(line))?.[0] ?? "");
  const indent = " ".repeat(before * 2 <= columns ? before : 0);
  const rows: string[] = [];
  let row = "";
  let used = 0;
  for (const word of line.split(/(?<= )/u)) {
    const width = widthOf(word);
    if (used > indent.length && used + widthOf(word.trimEnd()) > columns) {
      rows.push(row.trimEnd());
      [row, used] = [indent, indent.length];
    }
    row += word;
    used += width;
  }
  return [...rows, row].join("\n");
}
