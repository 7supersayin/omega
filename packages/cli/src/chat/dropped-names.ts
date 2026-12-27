/**
 * The names of files that a terminal writes when files are dropped onto it, and what it makes of a text that was only pasted.
 *
 * Every terminal writes a dropped name in its own way: `\ ` for a blank, quotes, `'it'\''s.png'`, plain blanks, `file:///...%20`,
 * one per line. A paste that is nothing but names of files that are there is such a drop, in whatever spelling. Everything
 * else that was pasted is a text, and a text is no file: a log or an article that names a picture of this computer says
 * something about it and does not give it (pasted-names.ts).
 */
import { closeSync, constants, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { typedPlace } from "./home-path.js";
import { placeElsewhere } from "./other-computer.js";
import { isAtHand } from "./place-at-hand.js";

export interface NamedFile {
  readonly kind: "file" | "url";
  readonly value: string;
  /** Where it stands in the text, with its quotes. */
  readonly start: number;
  readonly end: number;
  /** Spelled as versions before did not know it. Such a name is never one on another computer, so it brings no new question. */
  readonly isLoose?: true;
  /** A picture by its first bytes, though its name does not say so. */
  readonly isPicture?: true;
}

export type IsThere = (file: Pick<NamedFile, "kind" | "value">) => boolean;

/** What can go along by its name alone. */
export interface KindsOfName {
  readonly isWanted: (name: string) => boolean;
  readonly isPictureAddress: (address: string) => boolean;
}
const EVERY_KIND: KindsOfName = { isWanted: () => true, isPictureAddress: () => false };

/** A name with more words than that is none. */
const MOST_WORDS = 40;
/** So often the disk is asked for one paste, and so often in vain. */
const MOST_LOOKS = 2_000;
const MOST_MISSES = 300;
/** In a longer paste only names that can go along are looked for: nobody drops hundreds of other files. */
const LONGEST_DROP = 20_000;
/** So many files are opened to see whether they are pictures under another name. */
const MOST_OPENED = 20;

/** A place on the disk by its beginning. A name without one, such as `logo.png`, is a word like others. */
export const isRooted = (name: string): boolean =>
  /^(?:\.{1,2}[\\/]|~[\\/]|[\\/]|[A-Za-z]:[\\/])/u.test(name);
const isOfWindows = (name: string): boolean => /^(?:[A-Za-z]:|~)\\|^\\\\/u.test(name);

/**
 * The files of a drop, or undefined when `piece` is a text. The window waits for the answer, so a disk that can keep it waiting is
 * asked only for names that can go along, as in every version before.
 */
export function droppedNames(
  piece: string,
  isThere: IsThere,
  { isWanted, isPictureAddress }: KindsOfName = EVERY_KIND,
): readonly NamedFile[] | undefined {
  let looks = 0;
  let misses = 0;
  const unasked = new Set<string>();
  const isOne = (file: NamedFile): boolean => {
    if (looks >= MOST_LOOKS || misses >= MOST_MISSES) return false;
    looks += 1;
    if (file.kind === "url") return isPictureAddress(file.value);
    if (!isWanted(file.value)) {
      if (piece.length > LONGEST_DROP) return false;
      if (!isElsewhere(file.value) && !isAtHand(onDisk(file.value))) {
        unasked.add(file.value);
        return true;
      }
    }
    const isFound = isThereNow(file, isThere);
    if (!isFound) misses += 1;
    return isFound;
  };
  const namesFrom = (line: string, from: number): NamedFile[] | undefined => {
    const at = from + (/^\s*/u.exec(line.slice(from))?.[0].length ?? 0);
    if (at >= line.length) return [];
    const names = [...namesAt(line, at)];
    const isFirst = (name: NamedFile): boolean => name.kind === "url" || isWanted(name.value);
    // `my shot two.png` is one name, so nobody asks for a file `my` first.
    for (const name of [...names.filter(isFirst), ...names.filter((one) => !isFirst(one))]) {
      if (!isOne(name)) continue;
      const others = namesFrom(line, name.end);
      if (others !== undefined) return [name, ...others];
    }
    return undefined;
  };
  const found: NamedFile[] = [];
  let start = 0;
  for (const line of piece.split("\n")) {
    const names = namesFrom(line, 0);
    if (names === undefined) return undefined;
    found.push(...names.map((one) => ({ ...one, start: one.start + start, end: one.end + start })));
    start += line.length + 1;
  }
  if (found.length === 0) return undefined;
  if (unasked.size > 0) {
    // A disk that has answered for one file answers for those beside it. Without one there is nothing to give.
    const folders = new Set(
      found.flatMap(({ kind, value }) =>
        kind === "file" && isWanted(value) ? [path.dirname(onDisk(value))] : [],
      ),
    );
    if (folders.size === 0) return undefined;
    for (const file of found)
      if (unasked.has(file.value) && folders.has(path.dirname(onDisk(file.value))))
        if (!isThereNow(file, isThere)) return undefined;
  }
  let opened = 0;
  return found.map((file) => {
    if (file.kind === "url" || isWanted(file.value) || unasked.has(file.value)) return file;
    opened += 1;
    return opened <= MOST_OPENED && beginsLikePicture(file.value)
      ? { ...file, isPicture: true as const }
      : file;
  });
}

/**
 * A file that somebody names at `at` in what they typed: a drop in a terminal that does not tell a paste from typing. The words
 * behind it are no part of the name, so it has to end as `isWanted` says and to be there.
 */
export function namedAt(
  text: string,
  at: number,
  isWanted: (name: string) => boolean,
  isThere: IsThere,
): NamedFile | undefined {
  const lineEnd = text.indexOf("\n", at);
  const line = text.slice(at, lineEnd < 0 ? undefined : lineEnd);
  for (const name of namesAt(line, 0, true))
    if (name.kind === "file" && isWanted(name.value) && isThereNow(name, isThere))
      return { ...name, start: at, end: at + name.end };
  return undefined;
}

const isThereNow = (name: NamedFile, isThere: IsThere): boolean =>
  !(name.isLoose === true && isElsewhere(name.value)) && isThere(name);

/** Whether a name leads to another computer, by its letters and its links. Nobody signs in there for that. */
const isElsewhere = (name: string): boolean => placeElsewhere(onDisk(name)) !== undefined;
const onDisk = (name: string): string => path.resolve(typedPlace(name));

/** What can be a name at `at` of a line, the shortest first: a plain blank can belong to the name or end it. */
function* namesAt(line: string, at: number, isInProse = false): Generator<NamedFile> {
  const rest = line.slice(at);
  if (/^["']/u.test(rest)) {
    // `'my shot.png', please`: in a sentence its signs stand behind the quote.
    const inside = isInProse
      ? /^(["'])([^\n]{1,300}?)\1(?=[.,;:!?)\]}]+(?:\s|$))/u.exec(rest)
      : undefined;
    const word = inside ? { value: inside[2]!, length: inside[0].length } : quotedWord(rest);
    if (word !== undefined && isRooted(word.value))
      yield { kind: "file", value: word.value, start: at, end: at + word.length };
    return;
  }
  // In a sentence a point or a question mark behind the name belongs to the sentence.
  const named = (written: string): string =>
    isInProse ? written.replace(/[.,;:!?)\]}'"]+$/u, "") : written;
  const address = named(/^(?:file|https?):\S+/iu.exec(rest)?.[0] ?? "");
  if (address !== "") {
    const end = at + address.length;
    if (/^http/iu.test(address)) yield { kind: "url", value: address, start: at, end };
    const file = /^file:/iu.test(address) ? fileOfAddress(address) : undefined;
    if (file !== undefined) yield { kind: "file", value: file, start: at, end, isLoose: true };
    return;
  }
  if (!isRooted(rest)) return;
  const isWindows = isOfWindows(rest);
  // A blank behind `\` belongs to the name in any case.
  const word = isWindows ? /\s*\S+/gu : /\s*(?:\\[\s\S]|[^\s\\])+\\?/gu;
  let words = 0;
  for (const { 0: found, index } of rest.matchAll(word)) {
    words += 1;
    // The next name of a row begins here.
    if (words > MOST_WORDS || (words > 1 && isRooted(found.trimStart()))) return;
    const written = named(rest.slice(0, index + found.length));
    const value = isWindows ? written : written.replace(/\\([\s\S])/gu, "$1");
    const end = at + written.length;
    yield { kind: "file", value, start: at, end, ...(words > 1 ? { isLoose: true } : {}) };
  }
}

/** `'it'\''s here.png'`: one word of a shell that begins with a quote. Undefined when a quote stays open. */
function quotedWord(text: string): { readonly value: string; readonly length: number } | undefined {
  let value = "";
  let at = 0;
  while (at < text.length && !/\s/u.test(text[at]!)) {
    const sign = text[at]!;
    if (sign === '"' || sign === "'") {
      const isWindows = isOfWindows(text.slice(at + 1)) || (value !== "" && isOfWindows(value));
      let end = at + 1;
      while (end < text.length && text[end] !== sign) {
        const isEscape =
          sign === '"' && !isWindows && text[end] === "\\" && /["\\$`]/u.test(text[end + 1] ?? "");
        if (isEscape) end += 1;
        value += text[end];
        end += 1;
      }
      if (end >= text.length) return undefined;
      at = end + 1;
    } else {
      if (sign === "\\" && at + 1 < text.length) at += 1;
      value += text[at];
      at += 1;
    }
  }
  return { value, length: at };
}

/** The file of `file:///srv/my%20pics/a.png`, undefined when it is no address of one. */
function fileOfAddress(address: string): string | undefined {
  try {
    return fileURLToPath(address);
  } catch {
    return undefined;
  }
}

/** Whether a file of this computer is a picture by its first bytes, whatever it is called. */
export function beginsLikePicture(file: string): boolean {
  if (isElsewhere(file)) return false;
  const place = onDisk(file);
  let handle: number | undefined;
  try {
    if (!statSync(place).isFile()) return false; // a device can do something when it is opened
    handle = openSync(place, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const bytes = Buffer.alloc(12);
    readSync(handle, bytes, 0, bytes.length, 0);
    const start = bytes.toString("latin1");
    return /^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF[\s\S]{4}WEBP)/u.test(start);
  } catch {
    return false;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}
