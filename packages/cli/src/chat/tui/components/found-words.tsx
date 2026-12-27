/**
 * One way to search, wherever something is looked for: the same line for what is typed, the same letters marked, and the same words when
 * nothing is found. Typing searches at once, Backspace takes a letter back, Esc ends the search and then the list.
 */
import { Text } from "ink";
import type { ReactNode } from "react";
import { cellWidth } from "../../cell-width.js";
import type { TuiTheme } from "../theme.js";
import type { WithTheme } from "../types.js";
import type { Tone, Word } from "./surface/Words.js";

/** Stands where the typed words will stand. */
export const TYPE_TO_SEARCH = "Type to search";

/** Longer words are cut here, so that what to do now stays on the row. */
const SHOWN_LETTERS = 40;

/** The most that stands before the first found letter of a long line. */
const LETTERS_BEFORE = 20;

/** Says what was looked for, and what helps. Shorter forms for a narrow window. `escEnds`: Esc closes all of it, not only the search. */
export function nothingFound(typed: string, columns = 80, escEnds = false): string {
  const letters = [...typed.trim()];
  const words =
    letters.length > SHOWN_LETTERS
      ? `${letters.slice(0, SHOWN_LETTERS).join("")}…`
      : letters.join("");
  const found = `Nothing found for "${words}".`;
  const forms = escEnds
    ? [`${found} Try other words.`]
    : [`${found} Try other words, or press Esc to see all again.`, `${found} Esc shows all again.`];
  return forms.find((form) => cellWidth(form) <= columns) ?? found;
}

/** The letters of `text` that a search for `typed` found, by their place: all that was typed as it stands, else each word of it. */
export function hitsIn(text: string, typed: string): readonly number[] {
  const whole = typed.trim();
  if (whole === "") return [];
  const letters = [...text].map((letter) => letter.toLowerCase());
  const placesOf = (words: string): readonly number[] => {
    const wanted = [...words].map((letter) => letter.toLowerCase());
    const hits: number[] = [];
    for (let from = 0; from + wanted.length <= letters.length; from += 1) {
      if (wanted.every((letter, at) => letters[from + at] === letter))
        hits.push(...wanted.map((_, at) => from + at));
    }
    return hits;
  };
  const together = placesOf(whole);
  return [...new Set(together.length > 0 ? together : whole.split(/\s+/u).flatMap(placesOf))];
}

/** A long line begins shortly before the first found letter when that would stand behind its end. */
export function aroundHit(text: string, typed: string, room: number): string {
  const first = hitsIn(text, typed)[0];
  if (first === undefined || first + [...typed.trim()].length < room || cellWidth(text) <= room)
    return text;
  const before = Math.min(LETTERS_BEFORE, Math.floor(room / 3), first);
  return `…${[...text].slice(first - before).join("")}`;
}

/**
 * The text of a row with the characters the query matched marked: bold and underlined in the bright
 * accent, so the highlight still reads on a terminal without color (NO_COLOR keeps bold and underline).
 * The plain text is unchanged — only its styling differs.
 */
export function highlightMatches(
  text: string,
  positions: readonly number[],
  theme: TuiTheme,
): ReactNode {
  if (positions.length === 0) {
    return text;
  }
  const hit = new Set(positions);
  const parts: ReactNode[] = [];
  let run = "";
  let runHit = false;
  const flush = (): void => {
    if (run.length === 0) {
      return;
    }
    parts.push(
      runHit ? (
        <Text key={parts.length} bold underline color={theme.accentBright}>
          {run}
        </Text>
      ) : (
        run
      ),
    );
    run = "";
  };
  [...text].forEach((char, index) => {
    const isHit = hit.has(index);
    if (isHit !== runHit) {
      flush();
      runHit = isHit;
    }
    run += char;
  });
  flush();
  return parts;
}

/** The same for a row that is laid out from words with their jobs: the found letters are bright and bold. */
export function foundRuns(text: string, hits: readonly number[], tone?: Tone): readonly Word[] {
  const hit = new Set(hits);
  const runs: { text: string; isHit: boolean }[] = [];
  [...text].forEach((letter, at) => {
    const last = runs.at(-1);
    if (last?.isHit === hit.has(at)) last.text += letter;
    else runs.push({ text: letter, isHit: hit.has(at) });
  });
  return runs.map(({ text: run, isHit }) =>
    isHit
      ? { text: run, tone: "bright", bold: true }
      : tone === undefined
        ? { text: run }
        : { text: run, tone },
  );
}

export const foundWords = (text: string, typed: string, tone?: Tone): readonly Word[] =>
  foundRuns(text, hitsIn(text, typed), tone);

/** `text` with the found letters marked. */
export function Found({
  theme,
  text,
  typed,
}: WithTheme & { readonly text: string; readonly typed: string }) {
  return <>{highlightMatches(text, hitsIn(text, typed), theme)}</>;
}

export interface SearchLineProps extends WithTheme {
  readonly typed: string;
  /** How many were found; undefined while that is not known, or stands elsewhere. */
  readonly count?: number | undefined;
  /** More may still be found. */
  readonly looking?: boolean;
}

/** `Search: price▏ · 4 found`, or how to begin. */
export function SearchLine({ theme, typed, count, looking = false }: SearchLineProps) {
  if (typed === "") return <Text color={theme.dim}>{TYPE_TO_SEARCH}</Text>;
  return (
    <Text wrap="truncate-start">
      <Text color={theme.text}>{`Search: ${typed}▏`}</Text>
      {count === undefined ? null : (
        <Text
          color={theme.muted}
        >{` · ${count.toLocaleString("en-US")} found${looking ? ", still looking" : ""}`}</Text>
      )}
    </Text>
  );
}
