/**
 * Which names in a message stand there because a text was pasted into it.
 *
 * Each paste is judged once, as it arrived (dropped-names.ts): names of files that are there and nothing else are a drop, and
 * everything else is a text. A text stays one however it is changed in the message box afterwards, so its names are found again
 * by their number and by the words around them. What cannot be told apart counts as pasted: then the person reads that the file
 * stayed behind and how to give it, and never finds out later that one went along.
 */
import type { Message } from "@omega/core";
import { isRooted, type NamedFile } from "./dropped-names.js";

/** A paste as it arrived. */
export interface Paste {
  readonly text: string;
  /** The files that it names, when it is nothing but such names. Undefined for a text. */
  readonly names?: readonly NamedFile[];
  /**
   * It was pasted for a message before this one. `source`: this one was made from that message, by Up or a second sending, so it
   * stands here as well. `other`: perhaps.
   */
  readonly isOf?: "source" | "other";
}

/** What of a message was pasted with a text. */
export interface PastedPieces {
  /** Whether the name from `start` to `end` was. `isDropped`: the same file was dropped too. */
  readonly holds: (start: number, end: number, isDropped?: boolean) => boolean;
  /** Whether `at` lies in a text that stands there as it was pasted. */
  readonly isInText: (at: number) => boolean;
}

interface Span {
  readonly start: number;
  readonly end: number;
}
interface ChangedText {
  readonly text: string;
  /**
   * `new` and `source`: pasted for this message and not found in it as it was, so what is left of it stands there changed.
   * `other`: perhaps. `whole`: it stands there as it was, and perhaps a second time, changed.
   */
  readonly kind: "new" | "source" | "other" | "whole";
}

/** Shorter pieces are found everywhere. */
const SHORTEST_PASTE = 4;
/** So many words on each side of a name are compared, and so far away at most. */
const WORDS_AROUND = 8;
const REACH = 400;
/** So many letters of a name can be others, and it is still that name. */
const SMALL_CHANGE = 4;
/** One name is looked for in so many places. */
const MOST_PLACES = 200;
/** Behind so many different names, a message with a changed text in it is a log, and nobody has typed the others. */
const MOST_NAMES = 64;

/** A paste without the line breaks of other systems and without what stands around it. */
export const tidyPaste = (text: string): string => text.replace(/\r\n?/gu, "\n").trim();

export function pastedIn(message: string, pastes: readonly Paste[]): PastedPieces {
  const texts = new Map<string, "new" | "source" | "other">();
  for (const { text, names, isOf } of pastes)
    if (names === undefined && text.length >= SHORTEST_PASTE && /[\\/]/u.test(text))
      texts.set(text, isOf ?? "new");
  if (texts.size === 0) return { holds: () => false, isInText: () => false };

  let wholes: Span[] | undefined;
  const changed: ChangedText[] = [];
  /** Not before the first question: most messages name no file. */
  const standing = (): readonly Span[] => {
    if (wholes !== undefined) return wholes;
    wholes = [];
    for (const [text, kind] of texts) {
      const places = placesOf(message, text);
      wholes.push(...places.map((start) => ({ start, end: start + text.length })));
      changed.push({ text, kind: places.length > 0 ? "whole" : kind });
    }
    return wholes;
  };

  const judged = new Map<string, ReadonlyMap<number, boolean>>();
  const holds = (start: number, end: number, isDropped = false): boolean => {
    if (standing().some((one) => start >= one.start && end <= one.end)) return true;
    const written = message.slice(start, end);
    let places = judged.get(written);
    if (places === undefined) {
      if (judged.size >= MOST_NAMES)
        return !isDropped && changed.some(({ kind }) => kind === "new" || kind === "source");
      places = judge(message, written, standing(), changed);
      judged.set(written, places);
    }
    const isSure = places.get(start);
    return isSure === true || (isSure === false && !isDropped);
  };
  return { holds, isInText: (at) => standing().some(({ start, end }) => at >= start && at < end) };
}

/**
 * The places of one name in the message that come from a changed text. True: words around it say so too. False: only the number
 * says so, because the name was pasted as often as it stands there.
 */
function judge(
  message: string,
  written: string,
  wholes: readonly Span[],
  changed: readonly ChangedText[],
): ReadonlyMap<number, boolean> {
  const around: { readonly words: Around; readonly kind: ChangedText["kind"] | "renamed" }[] = [];
  let pasted = 0;
  for (const { text, kind } of changed) {
    const places = placesOf(text, written);
    if (kind === "new" || kind === "source") pasted += places.length;
    for (const [nth, at] of places.entries())
      around.push({
        words: wordsAround(text, at, at + written.length, ...between(places, nth, written)),
        kind,
      });
    // A letter of the name itself was changed.
    if (places.length === 0 && kind === "new")
      for (const { start, end } of namesWrittenIn(text))
        if (isNearly(text.slice(start, end), written))
          around.push({ words: wordsAround(text, start, end), kind: "renamed" });
  }
  if (around.length === 0) return new Map();

  const all = placesOf(message, written);
  const found = all
    .map((at, nth) => {
      const end = at + written.length;
      const [from = 0, to = message.length] = between(all, nth, written);
      // The words of a text that stands there as it was belong to that text.
      const here = wordsAround(
        message,
        at,
        end,
        Math.max(
          from,
          ...wholes.filter((one) => one.start < at).map((one) => Math.min(one.end, at)),
        ),
        Math.min(
          to,
          ...wholes.filter((one) => one.end > end).map((one) => Math.max(one.start, end)),
        ),
      );
      let most = 0;
      let isAlike = false;
      for (const { words, kind } of around) {
        const alike = alikeWords(here.before, words.before) + alikeWords(here.behind, words.behind);
        const pastedWords = words.before.length + words.behind.length;
        most = Math.max(most, alike);
        // A text that is counted already can stand there once more. Somebody who types uses a word or two of it by chance.
        const least = kind === "other" || kind === "renamed" ? 1 : 3;
        if (alike >= least && alike * 2 >= pastedWords) isAlike = true;
      }
      return { at, most, isAlike };
    })
    .filter(({ at }) => !wholes.some(({ start, end }) => at >= start && at + written.length <= end))
    .sort((one, other) => other.most - one.most);
  return new Map(
    found.flatMap(({ at, most, isAlike }, nth): readonly (readonly [number, boolean])[] =>
      isAlike || nth < pasted ? [[at, isAlike || most > 0]] : [],
    ),
  );
}

/** From the end of the same name before the `nth` place to its start behind it: the words beyond belong to those. */
const between = (
  places: readonly number[],
  nth: number,
  name: string,
): [from: number | undefined, to: number | undefined] => [
  nth === 0 ? undefined : places[nth - 1]! + name.length,
  places[nth + 1],
];

interface Around {
  readonly before: readonly string[];
  readonly behind: readonly string[];
}

/** The words beside a name, also those of other lines. Other names say nothing: a list of files is the same in many texts. */
function wordsAround(text: string, start: number, end: number, from = 0, to = text.length): Around {
  const wordsOf = (piece: string): readonly string[] =>
    piece.split(/\s+/u).filter((word) => word !== "" && !isRooted(word.replace(/^["'(]+/u, "")));
  return {
    before: wordsOf(text.slice(Math.max(from, start - REACH), start)).slice(-WORDS_AROUND),
    behind: wordsOf(text.slice(end, Math.min(to, end + REACH))).slice(0, WORDS_AROUND),
  };
}

/** How many of `pasted` still stand in `here`. A word from which letters were taken away is still that word. */
function alikeWords(here: readonly string[], pasted: readonly string[]): number {
  const left = here.map((word) => word.toLowerCase());
  let count = 0;
  for (const word of pasted.map((one) => one.toLowerCase())) {
    const at = left.findIndex(
      (one) => one === word || (one.length > 1 && (word.startsWith(one) || word.endsWith(one))),
    );
    if (at < 0) continue;
    left.splice(at, 1);
    count += 1;
  }
  return count;
}

/** Whether two names are the same but for a small piece. */
function isNearly(one: string, other: string): boolean {
  const most = Math.min(one.length, other.length);
  let front = 0;
  while (front < most && one[front] === other[front]) front += 1;
  let back = 0;
  while (back < most - front && one.at(-1 - back) === other.at(-1 - back)) back += 1;
  return Math.max(one.length, other.length) - front - back <= SMALL_CHANGE;
}

function placesOf(text: string, piece: string): readonly number[] {
  const places: number[] = [];
  if (piece === "") return places;
  for (
    let at = text.indexOf(piece);
    at >= 0 && places.length < MOST_PLACES;
    at = text.indexOf(piece, at + piece.length)
  )
    places.push(at);
  return places;
}

function namesWrittenIn(text: string): readonly Span[] {
  const names: Span[] = [];
  for (const { 0: word, index } of text.matchAll(
    /(?<!\S)["']?(?:~|\.{1,2}|[A-Za-z]:)?[\\/]\S+/gu,
  )) {
    if (names.length >= MOST_PLACES) break;
    names.push({ start: index, end: index + word.length });
  }
  return names;
}

/**
 * The words of a message without the names of files: in the saved chat those that went along are taken out, and a mark stands
 * behind it (image-input.ts).
 */
const withoutNames = (message: string): string =>
  message
    .replace(/\[\d+ (?:image )?attachments? (?:supplied|of this message)[^\]]*\]/gu, " ")
    .replace(/(?<!\S)(?:\S*[\\/]\S*|\S+\.[A-Za-z0-9]{2,4}["']?[.,;:!?)]*)(?!\S)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

/** The pastes of one chat window, each judged when it came. */
export interface PastesOfChat {
  /** All of `pasted` went into `message`. */
  readonly into: (message: string, pasted: readonly string[]) => void;
  /** Those of this message and of the messages it was made from, and all others before it. */
  readonly of: (message: string) => readonly Paste[];
  /** The messages of the person that `chat` had when the first one was sent here, and that `message` was made from. */
  readonly savedIn: (
    chat: string,
    history: readonly Message[],
    message: string,
  ) => () => readonly string[];
}

/** Whether a message is an earlier one in which something was changed: at least half of it is the same, from its start and from its end. */
function isMadeFrom(message: string, earlier: string): boolean {
  const least = Math.min(message.length, earlier.length);
  let front = 0;
  while (front < least && message[front] === earlier[front]) front += 1;
  let back = 0;
  while (back < least - front && message.at(-1 - back) === earlier.at(-1 - back)) back += 1;
  return (front + back) * 2 >= Math.max(message.length, earlier.length);
}

const MOST_PASTES = 200;
const MOST_MESSAGES = 100;
/** All pastes together, in letters. */
const MOST_LETTERS = 8_000_000;

export function pastesOfChat(judged: (text: string) => Paste): PastesOfChat {
  const pastes = new Map<string, Paste>();
  const messages = new Map<string, readonly string[]>();
  let letters = 0;
  let opened: { readonly chat: string; readonly rows: readonly string[] } | undefined;
  return {
    savedIn: (chat, history, message) => {
      if (opened?.chat !== chat)
        opened = {
          chat,
          rows: history.flatMap(({ role, content }) =>
            role === "user" && typeof content === "string" && /[\\/]/u.test(content)
              ? [content]
              : [],
          ),
        };
      const { rows } = opened;
      return () => {
        const words = withoutNames(message);
        return rows.filter((row) => isMadeFrom(words, withoutNames(row)));
      };
    },
    into: (message, pasted) => {
      const own = new Set(messages.get(message));
      for (const text of pasted.map(tidyPaste)) {
        if (pastes.has(text) || text === "") continue;
        pastes.set(text, judged(text));
        letters += text.length;
        own.add(text);
      }
      messages.delete(message);
      messages.set(message, [...own]);
      if (messages.size > MOST_MESSAGES) messages.delete(messages.keys().next().value!);
      for (const text of pastes.keys()) {
        if (own.has(text) || (pastes.size <= MOST_PASTES && letters <= MOST_LETTERS)) break;
        pastes.delete(text);
        letters -= text.length;
      }
    },
    of: (message) => {
      const own = new Set(messages.get(message));
      const source = new Set<string>();
      for (const [earlier, texts] of messages)
        if (texts.length > 0 && earlier !== message && isMadeFrom(message, earlier))
          for (const text of texts) if (!own.has(text)) source.add(text);
      // The next one can be made from this one.
      if (source.size > 0) messages.set(message, [...own, ...source]);
      return [...pastes.values()].map((paste) =>
        own.has(paste.text)
          ? paste
          : { ...paste, isOf: source.has(paste.text) ? ("source" as const) : ("other" as const) },
      );
    },
  };
}
