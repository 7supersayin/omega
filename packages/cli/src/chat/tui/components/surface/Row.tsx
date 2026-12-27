/**
 * One row of the look, laid out cell by cell: words at their columns, the rest filled up to both edges. All parts of one row are made
 * with it. It is one text for Ink, so it costs as little as a plain line.
 */
import { Box, Text } from "ink";
import { cellWidth } from "../../../cell-width.js";
import type { WithTheme } from "../../types.js";
import { fillOf, usePlace, type Fill } from "./place.js";
import { rolesOf } from "../../theme.js";
import {
  asWords,
  cutWords,
  keyed,
  toneColour,
  wordsWidth,
  type Tone,
  type Word,
  type Wording,
} from "./Words.js";

/** The sign of the marked row stands so many columns before the words; the star, too, where it has no margin to stand in. */
export const SIGN_BEFORE = 2;

/** Words at a column, counted from where the words of a surface begin. */
export interface Piece {
  readonly at: number;
  readonly words: Wording;
  readonly tone?: Tone | undefined;
  readonly bold?: boolean | undefined;
}

/** The pieces as one run of words with blanks between them; a piece that is too long ends before the next one. */
export function layRow(pieces: readonly Piece[], room: number): readonly Word[] {
  const out: Word[] = [];
  let at = 0;
  pieces.forEach((piece, index) => {
    if (piece.at >= room || wordsWidth(piece.words) === 0) return;
    if (piece.at > at) out.push({ text: " ".repeat(piece.at - at) });
    at = Math.max(at, piece.at);
    const next = pieces.slice(index + 1).find(({ words }) => wordsWidth(words) > 0);
    const end = next === undefined || next.at >= room ? room : next.at - 1;
    for (const word of cutWords(piece.words, Math.max(0, end - at))) {
      const laid = { ...word, tone: word.tone ?? piece.tone, bold: word.bold ?? piece.bold };
      out.push(...(laid.tone === "dim" ? keyed(laid) : [laid]));
      at += cellWidth(word.text);
    }
  });
  return out;
}

export function Row({
  theme,
  columns,
  fill,
  sign,
  pieces,
  isReversed = false,
}: WithTheme & {
  readonly columns?: number | undefined;
  readonly fill?: Fill | undefined;
  /** Two columns before the words. */
  readonly sign?: Word | undefined;
  readonly pieces: readonly Piece[];
  /** Foreground and background change places, from the sign to the right edge: the marked row where no surface can be drawn. */
  readonly isReversed?: boolean;
}) {
  const place = usePlace(columns);
  const { left, width, pad, room } = place;
  const colour = fillOf(rolesOf(theme), fill);
  const words = layRow(pieces, room);
  const isWhole = colour !== undefined || isReversed;
  const used = words.reduce((cells, { text }) => cells + cellWidth(text), 0);
  const on = fill ?? place.on;
  // Said again at each word: a text inside a text takes the fill of the box around both.
  const fillProps = colour === undefined ? {} : { backgroundColor: colour };
  const run = words.map((word, index) => (
    <Text
      key={index}
      color={toneColour(theme, word.tone ?? "text", on)}
      bold={word.bold === true}
      italic={word.tone === "aside"}
      underline={word.underline === true}
      {...fillProps}
    >
      {word.text}
    </Text>
  ));
  // Without a fill the row begins at its words: nothing is written over the side of a frame, and what is copied has no blanks before it.
  if (!isWhole && sign === undefined)
    return (
      <Box marginLeft={left + pad} width={room}>
        <Text wrap="truncate-end">{run.length === 0 ? " " : run}</Text>
      </Box>
    );
  const signCells = sign === undefined ? 0 : cellWidth(sign.text);
  const before = " ".repeat(Math.max(0, pad - SIGN_BEFORE));
  const lead = " ".repeat(Math.max(0, pad - before.length - signCells));
  const end = Math.max(0, width - Math.max(pad, signCells) - used);
  const signText =
    sign === undefined ? null : (
      <Text
        color={toneColour(theme, sign.tone ?? "text", on)}
        bold={sign.bold === true}
        {...fillProps}
      >
        {sign.text}
      </Text>
    );
  return (
    <Box marginLeft={left} width={width}>
      <Text wrap="truncate-end" inverse={isReversed} {...fillProps}>
        {before}
        {signText}
        {lead}
        {run}
        {isWhole ? " ".repeat(end) : ""}
      </Text>
    </Box>
  );
}

/** Where words begin so that they end at the right edge of the words. */
export const endingAt = (words: Wording, column: number): number =>
  column - wordsWidth(asWords(words));
