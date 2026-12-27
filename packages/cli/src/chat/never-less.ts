/** The same as in secret-text-values.ts of @omega/core, for the steps of the chat around it. */
import { regExpMatchAll } from "../own-fields.js";

const ANY_WORD = /[\p{L}\p{N}_]+/gu;
function wordsOf(text: string): ReadonlyMap<string, number> {
  const words = new Map<string, number>();
  for (const { 0: word } of regExpMatchAll(text, ANY_WORD))
    words.set(word, (words.get(word) ?? 0) + 1);
  return words;
}

/**
 * `whole`, in which each secret in quotes is masked to its end, unless it shows a word of `text` that `plain` hides, the text after the
 * rules alone. Quotes can be broken or cut off, and then the line stays as the rules leave it. It has to stand around all the steps
 * that make a text: one step can take the name of a secret that a later one would have known.
 */
export function neverLess(
  text: string,
  plain: string,
  whole: string,
  maskLine: (line: string) => string,
): string {
  if (whole === plain) return plain;
  const all = wordsOf(text);
  const left = wordsOf(plain);
  const showsMore = (masked: string): boolean => {
    for (const [word, count] of wordsOf(masked)) {
      const known = left.get(word) ?? 0;
      if (count > known && word !== "redacted" && (all.get(word) ?? 0) > known) return true;
    }
    return false;
  };
  if (!showsMore(whole)) return whole;
  const lines = text.split("\n");
  if (lines.length === 1) return plain;
  const byLine = lines.map(maskLine).join("\n");
  return showsMore(byLine) ? plain : byLine;
}
