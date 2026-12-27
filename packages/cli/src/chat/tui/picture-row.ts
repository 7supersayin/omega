/**
 * A picture in an answer as one honest row of words: what it shows and which file, or that the file is not there. For every terminal that draws no
 * pictures, and for every picture that cannot be shown. It opens nothing and looks at nothing.
 */
import { cellWidth, cutToCells, headOf, lettersOf, tailOf } from "../cell-width.js";
import { sanitizeExternalTerminalText } from "../terminal-text-sanitizer.js";

/** A longer description or path keeps this much of its start and end; no row is as wide. */
const WORDS_KEPT = 1_024;
/** Below so many cells for both only the file is named; below the second number the file alone stands there. */
const BOTH_FROM = 12;
const WORD_FROM = 16;

/** What is known of the file of a picture: nothing, or that it is not there. */
export type PictureFact = "gone" | undefined;

/** File size in kB or MB (GUIDE.md W13: never raw B or KiB). */
export function formatPictureSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 kB";
  if (bytes < 10_000) return `${Math.max(0.1, Math.round(bytes / 100) / 10).toFixed(1)} kB`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1_000)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Crisp dimensions and optional file size, e.g. `1280×800 · 47 kB`. */
export function pictureMeta(head: { readonly width: number; readonly height: number; readonly size?: number }): string {
  const dims = `${head.width}×${head.height}`;
  return head.size !== undefined && head.size > 0 ? `${dims} · ${formatPictureSize(head.size)}` : dims;
}

/**
 * A picture in one row of words, at most `width` cells: `Picture: Sales last week · out/sales.png`, or `There is no file out/sales.png.` when
 * somebody has looked and it is not there. The file keeps its start and its end. Both come from the model: they are only words here.
 */
export function pictureRow(title: string, file: string, width: number, fact?: PictureFact, meta?: string): string {
  const room = Math.max(1, Math.floor(width));
  const written = pictureWords(file).trim();
  const data = /^data:[^,]*/iu.exec(written);
  const where = data === null ? written : `${middleOut(data[0], 40)},…`;
  if (room < WORD_FROM) return middleOut(where, room);
  if (fact === "gone") {
    const words = "There is no file ";
    const space = room - cellWidth(words) - 1;
    // A narrow row says what counts, not half a name.
    if (space < BOTH_FROM) return cutToCells(`Not there: ${middleOut(where, room - 11)}`, room);
    return `${words}${middleOut(where, space)}.`;
  }
  const tail = meta !== undefined && meta !== "" ? ` · ${pictureWords(meta).trim()}` : "";
  const tailWidth = cellWidth(tail);
  const name = pictureWords(title).replace(/\s+/gu, " ").trim();
  const free = room - cellWidth("Picture:  · ");
  if (name === "" || free < BOTH_FROM) {
    const pathRoom = room - cellWidth("Picture: ");
    if (tail !== "" && pathRoom - tailWidth >= BOTH_FROM)
      return `Picture: ${middleOut(where, pathRoom - tailWidth)}${tail}`;
    return `Picture: ${middleOut(where, pathRoom)}`;
  }
  const suffix = tail !== "" && free - tailWidth >= BOTH_FROM ? tail : "";
  const bodyRoom = free - cellWidth(suffix);
  const shown = cutToCells(name, Math.max(Math.floor(bodyRoom / 2), bodyRoom - cellWidth(where)));
  return `Picture: ${shown} · ${middleOut(where, bodyRoom - cellWidth(shown))}${suffix}`;
}

/** Text without control signs and without signs that nobody sees or that turn it round, on one line. */
export function pictureWords(text: string): string {
  const kept =
    text.length <= 2 * WORDS_KEPT
      ? text
      : `${text.slice(0, WORDS_KEPT)}…${text.slice(-WORDS_KEPT)}`;
  return sanitizeExternalTerminalText(kept)
    .replace(/[\t\n]/gu, " ")
    .replace(/\p{Co}\p{M}*|[\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "");
}

/** `text` in at most `width` cells, cut in the middle: a third for its start, the rest for its end. */
function middleOut(text: string, width: number): string {
  if (cellWidth(text) <= width) return text;
  if (width <= 1 || lettersOf(text).length < 3) return "…";
  const head = headOf(text, Math.floor((width - 1) / 3));
  return `${head}…${tailOf(text, width - 1 - cellWidth(head))}`;
}
