/**
 * What the person said: a block of its own with their name before the words, in a wide window beside the block, in the margin.
 * Bright is what they wrote first; what follows after an empty line, mostly something pasted, is a step quieter. Where no surface can be
 * drawn the words are bold behind their name, and the name is reversed: nothing that Omega writes can be. No frame stands there, for the one
 * frame of a screen belongs to what has the keys.
 */
import { Box, Text } from "ink";
import { memo } from "react";
import { cellWidth, headOf } from "../../../cell-width.js";
import { bidiVisualText } from "../../bidi.js";
import { rolesOf } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { AirRow } from "./AirRow.js";
import { InMargin, YOU } from "./InMargin.js";
import { fillOf, usePlace, type Fill } from "./place.js";
import { endingAt, Row, type Piece } from "./Row.js";
import { toneColour, wordsWidth, type Wording } from "./Words.js";

/** One line as it was written, its blanks kept. A line that is too long goes on in the next row, as far in as it began. */
export function foldLine(line: string, room: number): readonly string[] {
  const rows: string[] = [];
  const blanks = Math.min(line.length - line.trimStart().length, Math.floor(room / 2));
  let rest = line;
  while (cellWidth(rest) > room) {
    const head = headOf(rest, room);
    const isBetweenWords = rest[head.length] === " ";
    const at = isBetweenWords ? head.length : head.lastIndexOf(" ");
    const cut = at > blanks ? at : Math.max(1, head.length);
    rows.push(rest.slice(0, cut));
    rest = " ".repeat(blanks) + rest.slice(cut).trimStart();
  }
  return [...rows, rest];
}

/** What they wrote first, and what follows after the first empty line. */
export function firstPart(text: string): readonly [string, string | undefined] {
  const lines = text.split("\n");
  const begins = lines.findIndex((line) => line.trim() !== "");
  const ends = lines.findIndex((line, index) => index > begins && line.trim() === "");
  return begins < 0 || ends < 0
    ? [text, undefined]
    : [lines.slice(0, ends).join("\n"), lines.slice(ends).join("\n")];
}

const fold = (text: string, room: number): string =>
  text
    .split("\n")
    .flatMap((line) => foldLine(line.replaceAll("\t", "    ").trimEnd(), room))
    .join("\n");

/** The room of the name before the words, where it has none in the margin. */
const NAME_BEFORE = cellWidth(YOU) + 2;

/**
 * The person's message as one row, their name and its first words: the one that stays at the top while one scrolls. `right`: at the right
 * edge, or, `isRightBeside`, two columns after the words; it goes when there is no room.
 */
export function YouRow({
  theme,
  columns,
  fill = "youBand",
  words,
  right,
  isRightBeside = false,
}: WithTheme & {
  readonly columns?: number | undefined;
  readonly fill?: Fill;
  readonly words: Wording;
  readonly right?: Wording | undefined;
  readonly isRightBeside?: boolean;
}) {
  const place = usePlace(columns);
  const at = place.hangs ? 0 : NAME_BEFORE;
  const room = place.room;
  const pieces: Piece[] = [
    ...(place.hangs ? [] : [{ at: 0, words: YOU, tone: "you", bold: true } as const]),
    { at, words, tone: "bright" },
  ];
  const cells = right === undefined ? 0 : wordsWidth(right);
  if (right !== undefined && at + 12 + cells <= room)
    pieces.push({
      at: isRightBeside
        ? Math.min(at + wordsWidth(words) + 2, room - cells)
        : endingAt(right, room),
      words: right,
      tone: "dim",
    });
  return (
    <InMargin theme={theme} columns={columns} words={YOU} tone="you">
      <Row theme={theme} columns={columns} fill={fill} pieces={pieces} />
    </InMargin>
  );
}

export interface YouBlockProps extends WithTheme {
  readonly columns?: number | undefined;
  readonly text: string;
  /** Not shown: nobody needs a time beside every message. Older callers still give it. */
  readonly time?: string | undefined;
  /** A window with few rows: no air inside. */
  readonly isLow?: boolean;
  /** Its first moment, or the moment one was brought to it: a little lighter. */
  readonly isNew?: boolean;
  /** For a chat that is read aloud: the name stands in the sentence. */
  readonly saysWho?: boolean;
  /** Quiet inline status right beside or below the words while waiting, steering, or returned to the box. */
  readonly note?: string | undefined;
}

export const YouBlock = memo(function YouBlock({
  theme,
  columns,
  text,
  isLow = false,
  isNew = false,
  saysWho = false,
  note,
}: YouBlockProps) {
  const place = usePlace(columns);
  const fill = isNew ? "youLanding" : "youBand";
  const colour = fillOf(rolesOf(theme), fill);
  const hasBand = colour !== undefined;
  const on = hasBand ? fill : undefined;
  const isNamed = !saysWho && (!place.hangs || !hasBand);
  const room = place.room - (isNamed ? NAME_BEFORE : 0);
  const [first, more] = firstPart(bidiVisualText(saysWho ? `${YOU}: ${text}` : text));
  const foldedFirst = fold(first, room) || " ";
  const inlineNote =
    note !== undefined &&
    more === undefined &&
    !foldedFirst.includes("\n") &&
    cellWidth(foldedFirst) + 2 + cellWidth(note) <= room;
  const words = (
    <Box flexDirection="column" width={room} flexShrink={0}>
      {inlineNote ? (
        <Box width={room} flexShrink={0}>
          <Text bold={!hasBand} color={toneColour(theme, "bright", on)}>
            {foldedFirst}
          </Text>
          <Box flexShrink={0} paddingLeft={2}>
            <Text color={toneColour(theme, "muted", on)}>{note}</Text>
          </Box>
        </Box>
      ) : (
        <Text bold={!hasBand} color={toneColour(theme, "bright", on)}>
          {foldedFirst}
        </Text>
      )}
      {more === undefined ? null : (
        <Text color={toneColour(theme, "text", on)}>{fold(more, room)}</Text>
      )}
      {note !== undefined && !inlineNote ? (
        <Text color={toneColour(theme, "muted", on)}>{note}</Text>
      ) : null}
    </Box>
  );
  // Nobody wants a frame read aloud.
  if (!hasBand && saysWho) return <Box marginLeft={place.left + place.pad}>{words}</Box>;
  // The name and the words are never one text: only the words are copied.
  const block = (
    <Box
      flexShrink={0}
      marginLeft={place.left}
      width={place.width}
      paddingX={place.pad}
      {...(hasBand ? { backgroundColor: colour } : {})}
    >
      {isNamed ? (
        <Box flexShrink={0} width={NAME_BEFORE}>
          <Text wrap="truncate-end" bold inverse={!hasBand} color={toneColour(theme, "you", on)}>
            {YOU}
          </Text>
        </Box>
      ) : null}
      {words}
    </Box>
  );
  if (!hasBand) return block;
  const hasAir = !isLow && !saysWho; // the signs of the edges are not read aloud
  return (
    <Box flexDirection="column" flexShrink={0}>
      {hasAir ? <AirRow theme={theme} place={place} fill={fill} isUpper /> : null}
      <InMargin theme={theme} columns={columns} words={saysWho ? "" : YOU} tone="you">
        {block}
      </InMargin>
      {hasAir ? <AirRow theme={theme} place={place} fill={fill} /> : null}
    </Box>
  );
});
