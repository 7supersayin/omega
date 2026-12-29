/**
 * The message box as a test finds it in a frame: on a surface with "You" beside it in the margin, where there is one, or inside a thin
 * frame whose first row says "You, write here" where the background of the terminal is not known. What it says about a key stands at the right end of
 * the last row, or in a row of its own, and is no part of the message.
 */
import { cellWidth } from "../cell-width.js";

/** The first row inside the frame. */
const FRAMED_HEAD = /^ *│ *You, write here *│\s*$/u;
const UPPER_EDGE = /^ *▄+\s*$/u;
const LOWER_EDGE = /^ *▀+\s*$/u;
const NOTE = /^(?:Up: |Enter: |Ctrl\+|Esc |Cleared|The pasted text|It goes out in full|looks like a key)| · (?:Enter|Esc|Ctrl\+)/u;
const HINTS =
  /^(?:What should we do\?|First connect a model: \/login|First choose a model: \/model|Finish the sign-in in the browser(?: · Esc stops)?|Your answer|Write here(?:, it goes out after this)?)/u;

const plainRows = (frame: string): readonly string[] =>
  frame.replace(/\u001b\[[0-9;]*m/gu, "").split("\n");
const lastRow = (rows: readonly string[], head: RegExp): number =>
  rows.map((row) => head.test(row)).lastIndexOf(true);

interface Box {
  /** The number of its first row of words in the frame. */
  readonly at: number;
  readonly words: readonly string[];
  readonly note: string;
}

function boxIn(frame: string): Box | undefined {
  const rows = plainRows(frame);
  const framed = lastRow(rows, FRAMED_HEAD);
  if (framed >= 0) {
    const end = rows.findIndex((row, index) => index > framed && /^ *└/u.test(row));
    const pad = rows[framed]!.indexOf("You") - rows[framed]!.indexOf("│") - 1;
    const inside = rows.slice(framed + 1, end).map((row) => row.replace(/^ *│/u, "").slice(pad));
    // What stands at the right edge of the words is no word of the person.
    return withNote(framed + 1, inside.map((row) => row.replace(/ *│\s*$/u, "")), inside.some((row) => new RegExp(`\\S {${pad}}│\\s*$`, "u").test(row)));
  }
  return onSurface(rows);
}

function withNote(at: number, words: readonly string[], reachesTheEdge: boolean): Box {
  const last = words.at(-1) ?? "";
  const beside = reachesTheEdge ? /^(.*?) {3,}(\S.*)$/u.exec(last) : null;
  if (beside !== null) return { at, words: [...words.slice(0, -1), beside[1]!], note: beside[2]! };
  return words.length > 1 && NOTE.test(last) ? { at, words: words.slice(0, -1), note: last } : { at, words, note: "" };
}

/** The box on its surface: between two half rows, the words in their column, and what it says at the right end of the last one. */
function onSurface(rows: readonly string[]): Box | undefined {
  const end = lastRow(rows, LOWER_EDGE);
  const begin = lastRow(rows.slice(0, Math.max(0, end)), UPPER_EDGE);
  if (begin < 0) return undefined;
  const inside = rows.slice(begin + 1, end);
  // A list or a question that has taken its place.
  if (inside.some((row) => /^ *(?:You +)?(?:❯|◆) /u.test(row))) return undefined;
  const left = rows[end]!.indexOf("▀");
  const width = rows[end]!.trim().length;
  const pad = width >= 60 ? 3 : width >= 40 ? 2 : 0;
  const words = inside.map((row) => row.slice(left + pad).trimEnd());
  return withNote(begin + 1, words, cellWidth(words.at(-1) ?? "") === width - 2 * pad);
}

/** What a person has typed, without the caret. Empty when there is no box, or only its grey words. */
export function messageBoxText(frame: string): string {
  const rows = boxIn(frame)?.words ?? [];
  // The messages that wait stand above it.
  const waiting = rows.findIndex((row) => !/^(?:goes out next {3}|then {3}|from last time {3}|and \d+ more|\d+ messages wait, next:)/u.test(row));
  const own = waiting > 0 && rows[waiting]?.trim() === "" ? waiting + 1 : Math.max(0, waiting);
  const text = rows
    .slice(own)
    // On a surface a pasted text has blanks where its brackets are.
    .map((row) => row.replaceAll("▍", "").replace(/ (\d[\d,]* pasted (?:lines|letters)(?: #\d+)?)(?: |$)/gu, "[$1]").trimEnd())
    .join("\n")
    .trimEnd();
  return HINTS.test(text.trimStart()) ? "" : text;
}

/** The first row of the words, with the caret in it. */
export const messageBoxRow = (frame: string): string => boxIn(frame)?.words[0]?.trimEnd() ?? "";

/** The same row as it was written, with its colours. */
export const paintedBoxRow = (frame: string): string => frame.split("\n")[boxIn(frame)?.at ?? -1] ?? "";

/** The place of the first row of words among the rows of a screen; -1 without a box. */
export const messageBoxAt = (rows: readonly string[]): number => boxIn(rows.join("\n"))?.at ?? -1;

/** What the last row of the box says. */
export const messageBoxNote = (frame: string): string => boxIn(frame)?.note ?? "";

const WAITING = "(?: *(?:(?:goes out next|then|from last time) {3}.*|and \\d+ more *|\\d+ messages wait, next: .*)\\n)";
const BESIDE = "(?: *You +)?";
const NOTHING = " *▍? *(?:Write here(?:, it goes out after this)?)? *";
const BOTTOM_ROWS = " *(?:asks |edits |only plans|rarely asks|read only|reading your|starting)";
/**
 * The message box while Omega works and nothing is typed, also with messages that wait in it. Not the words of an idle chat. In a frame,
 * or between the two edges of its surface, with the rows at the bottom of the chat below it.
 */
export const EMPTY_WHILE_IT_WORKS = new RegExp(
  [
    `│ *You, write here *│ *\\n *│${NOTHING}(?: {12,}\\S[^\\n]*)?│ *$`,
    `^ *▄+ *\\n(?:${BESIDE}${WAITING}+(?: *\\n)?)?${BESIDE}${NOTHING}(?: {12,}(?!You )\\S[^\\n]*)? *\\n *▀+ *\\n${BOTTOM_ROWS}`,
  ].join("|"),
  "mu",
);
