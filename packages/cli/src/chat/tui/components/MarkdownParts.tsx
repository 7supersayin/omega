import { Box } from "ink";
import { memo } from "react";
import {
  isMatchingFenceClose,
  isThematicBreak,
  parseFenceOpen,
  parseListItem,
  withEvenGaps,
  type FenceOpener,
} from "../markdown-format.js";
import { Markdown, type MarkdownProps } from "./Markdown.js";

/** Characters a part has at least. Fewer parts are less to lay out, smaller ones less to draw again. */
const PART_CHARACTERS = 1_500;
/** A text, or a part, that begins like this can be something else as a whole: a wrapped document or bare JSON. */
const WHOLE_ONLY = /^\s*(?:```|~~~|[{[])/u;

/** A point of a list, and no row of a table that begins like one. */
const isPoint = (line: string): boolean =>
  !line.includes("|") && !isThematicBreak(line) && parseListItem(line) !== null;

/** Words, and nothing that belongs to the line above or below it: no row of a table, no quote, no code, no formula. */
const isWords = (line: string): boolean => /^ {0,3}[\p{L}\p{N}*_"(]/u.test(line) && !line.includes("|") && !isThematicBreak(line) && parseListItem(line) === null;
/** A formula can begin here and end some lines below. */
const BEGINS_FORMULA = /^\s*(?:\$\$|\\\[)/u;

/**
 * Cuts text at empty lines outside of code, between two points of a list and between two lines of words, so that what is written already is drawn once and not again with every new
 * line. Markdown draws line by line, so the parts one below the other are the same rows. A part never changes while the
 * text grows, but the last one.
 */
export function markdownParts(text: string): readonly string[] {
  if (text.length < 2 * PART_CHARACTERS || WHOLE_ONLY.test(text)) return [text];
  const lines = withEvenGaps(text.split("\n"));
  const parts: string[] = [];
  let from = 0;
  let characters = 0;
  let fence: FenceOpener | null = null;
  let isInMath = false;
  let hasFormula = false;
  for (const [at, line] of lines.entries()) {
    characters += line.length + 1;
    if (fence !== null) {
      if (isMatchingFenceClose(line, fence)) fence = null;
      continue;
    }
    fence = parseFenceOpen(line);
    if (line.trim() === "$$" || /^\s*\\[[\]]\s*$/u.test(line)) isInMath = !isInMath;
    hasFormula ||= BEGINS_FORMULA.test(line);
    const next = lines[at + 1];
    if (characters < PART_CHARACTERS || isInMath || next === undefined) continue;
    // The next line counts only when it is finished: `- a` can still become a row of a table.
    const isInList = lines[at + 2] !== undefined && isPoint(line) && isPoint(next);
    const isInWords = lines[at + 2] !== undefined && !hasFormula && isWords(line) && isWords(next);
    if (!isInList && !isInWords && (line.trim() !== "" || next.trim() === "" || isThematicBreak(next) || WHOLE_ONLY.test(next))) continue;
    parts.push(lines.slice(from, at + 1).join("\n"));
    from = at + 1;
    characters = 0;
    hasFormula = false;
  }
  parts.push(lines.slice(from).join("\n"));
  return parts;
}

/** A long text that grows. */
export const MarkdownParts = memo(function MarkdownParts({ text, ...rest }: MarkdownProps) {
  return (
    <>
      {markdownParts(text).map((part, at, parts) => (
        // A cut is an empty line, or it is between two points of a list or two lines of words.
        <Box key={at} flexDirection="column" marginTop={parts[at - 1]?.endsWith("\n") === true ? 1 : 0}>
          <Markdown text={part} {...rest} />
        </Box>
      ))}
    </>
  );
});
