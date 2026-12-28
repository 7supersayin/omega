/**
 * What of a long file goes along with a message of the chat: its start and its end, because the head of a table and the fault
 * at the end of a log stand there. The model reads which lines it has and that the rest is on the disk, and the person reads
 * the same in one sentence. A file that is not long goes along whole, in the same words as ever.
 */
import type { LocalSandbox } from "@omega/core";

const FIRST_LINES = 100;
const LAST_LINES = 300;
/** A few lines more go along as well: to say what is missing would cost as much as they do. */
const WHOLE_LINES = 450;
/** Lines can be very long, so the bytes count too: about 30,000 tokens at most for one file. */
const FIRST_BYTES = 30_000;
const LAST_BYTES = 90_000;
/** Most files are smaller than the first of these. Nothing larger than the second is read to its end. */
const READ_AT_FIRST = 1_000_000;
const READ_AT_MOST = 64_000_000;
const LINE_BREAK = 10;

export interface GivenText {
  /** The text, or its parts with a line between them that says what is missing. */
  readonly text: string;
  /** Left out for a whole file. */
  readonly cut?: {
    /** For the model: "lines 1 to 100 and 4701 to 5000 of 5000". */
    readonly shown: string;
    /** For the person, behind the name of the file. */
    readonly said: string;
  };
}

/** Reads through the sandbox of the chat, so what is closed to it stays closed. */
export async function givenText(sandbox: LocalSandbox, file: string): Promise<GivenText> {
  let bytes = await sandbox.readFileBytes(file, READ_AT_FIRST + 1);
  if (bytes.byteLength > READ_AT_FIRST) bytes = await sandbox.readFileBytes(file, READ_AT_MOST + 1);
  return bytes.byteLength > READ_AT_MOST ? onlyTheStart(bytes) : startAndEnd(bytes);
}

export function startAndEnd(bytes: Uint8Array): GivenText {
  const all = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = all.length;
  const lines = linesIn(all);
  if (lines <= WHOLE_LINES && size <= FIRST_BYTES + LAST_BYTES)
    return { text: all.toString("utf8") };
  const first = startOf(all, FIRST_LINES, FIRST_BYTES);
  const last = endOf(all, first.end);
  if (last.start <= first.end) return { text: all.toString("utf8") };

  const isCutInLine = first.lines === 0 || last.lines === 0;
  const from = lines - last.lines + 1;
  const missing = isCutInLine
    ? `${sizeOf(last.start - first.end)} here, out of the middle of long lines`
    : `lines ${first.lines + 1} to ${from - 1} here`;
  const text = [
    all.toString("utf8", 0, first.end),
    first.lines === 0 ? "\n" : "",
    `[Omega left out ${missing}. The file on the disk has them: read or search it there.]\n`,
    all.toString("utf8", last.start),
  ].join("");
  return {
    text,
    cut: isCutInLine
      ? {
          shown: `the first ${sizeOf(first.end)} and the last ${sizeOf(size - last.start)} of ${sizeOf(size)}`,
          said: `is ${sizeOf(size)} long. Omega gets its start and its end, and can look up the rest.`,
        }
      : {
          shown: `lines 1 to ${first.lines} and ${from} to ${lines} of ${lines}`,
          said: `has ${many(lines)} lines. Omega gets the first ${many(first.lines)} and the last ${many(last.lines)}, and can look up the rest.`,
        },
  };
}

/** So large that nobody waits for its end. It is said that the end is missing: in a log the fault often stands there. */
function onlyTheStart(bytes: Uint8Array): GivenText {
  const all = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = startOf(all, FIRST_LINES + LAST_LINES, FIRST_BYTES + LAST_BYTES);
  const what = start.lines === 0 ? `the first ${sizeOf(start.end)}` : `lines 1 to ${start.lines}`;
  const limit = sizeOf(READ_AT_MOST);
  return {
    text: `${all.toString("utf8", 0, start.end)}\n[Omega left out all that follows, also the end. The file on the disk has it: read its end or search it there.]\n`,
    cut: {
      shown: `${what}. The file is larger than ${limit}, and its end is not here`,
      said: `is larger than ${limit}. Omega gets only its start, not its end, and can look up the rest.`,
    },
  };
}

function linesIn(all: Buffer): number {
  let breaks = 0;
  for (let at = 0; at < all.length; at += 1) if (all[at] === LINE_BREAK) breaks += 1;
  return breaks + (all.length > 0 && all.at(-1) !== LINE_BREAK ? 1 : 0);
}

/** Whole lines from the start; not one when the first is longer than `mostBytes`, and then a part of it. */
function startOf(
  all: Buffer,
  mostLines: number,
  mostBytes: number,
): { readonly end: number; readonly lines: number } {
  let end = 0;
  let lines = 0;
  for (let at = 0; at < Math.min(mostBytes, all.length) && lines < mostLines; at += 1) {
    if (all[at] !== LINE_BREAK) continue;
    end = at + 1;
    lines += 1;
  }
  if (lines > 0) return { end, lines };
  end = Math.min(mostBytes, all.length);
  while (end > 0 && isInsideSign(all, end)) end -= 1;
  return { end, lines };
}

/** The same from the end, behind `from`. */
function endOf(all: Buffer, from: number): { readonly start: number; readonly lines: number } {
  const earliest = Math.max(from, all.length - LAST_BYTES);
  let start = all.length;
  let lines = 0;
  for (let at = all.length - 2; at >= earliest - 1 && at >= 0 && lines < LAST_LINES; at -= 1) {
    if (all[at] !== LINE_BREAK) continue;
    start = at + 1;
    lines += 1;
  }
  if (lines > 0) return { start, lines };
  start = earliest;
  while (start < all.length && isInsideSign(all, start)) start += 1;
  return { start, lines };
}

/** Whether a cut before the byte `at` would tear a letter of several bytes apart. */
const isInsideSign = (all: Buffer, at: number): boolean =>
  at < all.length && (all[at]! & 0b1100_0000) === 0b1000_0000;

const many = (count: number): string => count.toLocaleString("en-US");

function sizeOf(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1_000))} kB`;
  return `${Number((bytes / 1_000_000).toFixed(1))} MB`;
}
