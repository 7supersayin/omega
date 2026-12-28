/**
 * Where the person writes: the lightest surface of the page with their name beside it, the messages that wait and their words. The one thing
 * that is useful now stands at the right end of their last row, so the box keeps its height when it begins to say something; only where the
 * words need that room it has a row of its own. Where no surface can be drawn the box is the one frame of the screen while it has the keys,
 * and a plain row behind the name of the person while a list or a question has them.
 */
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { cellWidth } from "../../../cell-width.js";
import { splitPastePlaceholders } from "../../paste-collapse.js";
import { FROM_COLUMNS, insideMargins, namesHang } from "../../page.js";
import { rolesOf, type TuiTheme } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { CardFrame } from "./CardFrame.js";
import { foldWords } from "./fold.js";
import { InMargin, YOU } from "./InMargin.js";
import { InWords, usePlace } from "./place.js";
import { Surface } from "./Surface.js";
import {
  asWords,
  toneColour,
  WordRun,
  wordsWidth,
  type Tone,
  type Word,
  type Wording,
} from "./Words.js";

/** The first row in the frame, where the name alone would not say what it is for. */
const YOU_WRITE = "You, write here";
/** The room of the name before the words, where it has none in the margin; below this width of the window the words need it. */
const [NAME_BEFORE, NAME_FROM] = [cellWidth(YOU) + 2, FROM_COLUMNS.nameInBox] as const;
/** Between when a message goes out and its words. */
const BESIDE_WHEN = 3;
/** Between the words and what is said at the right end of their row; the cursor needs one of these cells. */
const NOTE_APART = 3;

/** The cells that a row of the person's words has in a window of so many columns. The box and whoever breaks the words ask here, with the same `isNamed`. */
export function roomToWrite(theme: TuiTheme, columns: number, isNamed = false): number {
  const room = insideMargins(columns);
  const isFramed = rolesOf(theme).surface === undefined;
  // Where the window has no margins the two sides of the frame take cells of the words.
  if (isFramed) return room === columns ? room - 2 : room;
  return !isNamed || namesHang(columns) || columns < NAME_FROM ? room : room - NAME_BEFORE;
}

/** A message that waits: when it goes out, and its words in one line. */
export interface KeptMessage {
  readonly when: string;
  readonly words: string;
}

/** What fits of a row of parts: the last part goes first, a word is never cut in two. */
export function wholeParts(words: string, room: number): string {
  let shown = words;
  while (cellWidth(shown) > room && shown.includes(" · "))
    shown = shown.slice(0, shown.lastIndexOf(" · "));
  return shown;
}

/**
 * A pasted text is one word on a surface of its own. It is as wide as in the text: the brackets become its blanks. `piece` can be a part of
 * it, where the cursor stands on its first cell.
 */
export function pieceWords(piece: string, hasSurface: boolean): string {
  return hasSurface ? piece.replace(/^\[/u, " ").replace(/\]$/u, " ") : piece;
}

/** One line of words with its pieces, for the inside of a `<Text>`. */
export function WithPieces({ theme, words }: WithTheme & { readonly words: string }) {
  const { raised } = rolesOf(theme);
  return (
    <>
      {splitPastePlaceholders(words).map(({ text, isToken }, index) =>
        isToken ? (
          <Text
            key={index}
            bold
            color={toneColour(theme, "bright", "raised")}
            {...(raised === undefined ? {} : { backgroundColor: raised })}
          >
            {pieceWords(text, raised !== undefined)}
          </Text>
        ) : (
          <Text key={index} color={toneColour(theme, "text", "surface")}>
            {text}
          </Text>
        ),
      )}
    </>
  );
}

function Kept({ theme, kept }: WithTheme & { readonly kept: readonly KeptMessage[] }) {
  // One message alone reads as a sentence: `3 messages wait, next: and check the tax file`.
  const beside =
    Math.max(0, ...kept.filter(({ words }) => words !== "").map(({ when }) => cellWidth(when))) +
    (kept[0]!.when.endsWith(":") ? 1 : BESIDE_WHEN);
  return (
    <>
      {kept.map(({ when, words }, index) => (
        <Text key={index} wrap="truncate-end">
          <Text color={toneColour(theme, "muted", "surface")}>
            {when}
            {" ".repeat(words === "" ? 0 : beside - cellWidth(when))}
          </Text>
          <WithPieces theme={theme} words={words} />
        </Text>
      ))}
    </>
  );
}

export interface WriteBoxProps extends WithTheme {
  /** Of the window. */
  readonly columns?: number | undefined;
  /** A window with few rows: no empty rows inside. */
  readonly isLow?: boolean;
  readonly kept?: readonly KeptMessage[];
  /** Where the names have no margin the one of the person stands before the words, `You  why is ...`. */
  readonly isNamed?: boolean;
  /** False while a list, a page or a question has the keys: then the box has no frame where no surface can be drawn. */
  readonly hasKeys?: boolean;
  /** What has just happened, in place of the note: {@link justDone}. */
  readonly said?: Wording | undefined;
  /** What is useful now. */
  readonly note?: string | undefined;
  readonly noteTone?: Tone;
  /** Behind it. */
  readonly right?: string | undefined;
  /** The cells that the last row of the words takes. */
  readonly lastCells?: number;
  /** The rows with the words. */
  readonly children?: ReactNode;
}

/** `Copied 3 lines` at the right end of the box: the first word white, what follows quiet. What did not work begins with a red word. */
export function justDone(sentence: string, hasFailed = false): Wording {
  const word =
    (hasFailed ? /^(?:Not )?\S+/u : /^\S+/u).exec(sentence)?.[0].replace(/[:,.]$/u, "") ?? "";
  return [
    { text: word, tone: hasFailed ? "bad" : "bright", bold: true },
    { text: sentence.slice(word.length), tone: "muted" },
  ];
}

export function WriteBox({
  theme,
  columns,
  isLow = false,
  isNamed: wantsName = false,
  hasKeys = true,
  kept = [],
  said: done,
  note = "",
  noteTone = "dim",
  right,
  lastCells = 0,
  children,
}: WriteBoxProps) {
  const place = usePlace(columns);
  const hasSurface = rolesOf(theme).surface !== undefined;
  const isFramed = !hasSurface && hasKeys;
  /** The name stands before the words. */
  const isNamed =
    !isFramed && place.columns >= NAME_FROM && (!hasSurface || (wantsName && !place.hangs));
  const whole = hasSurface || !isFramed ? place.room : roomToWrite(theme, place.columns);
  const room = Math.max(1, whole - (isNamed ? NAME_BEFORE : 0));
  const words =
    done !== undefined
      ? ""
      : wholeParts(note, right === undefined ? room : room - cellWidth(right) - 2);
  const waiting = kept.length === 0 ? null : <Kept theme={theme} kept={kept} />;
  const says: readonly Word[] = [
    ...(done === undefined ? [] : asWords(done)),
    ...(words === "" ? [] : [{ text: words, tone: noteTone }]),
    ...(right === undefined || right === ""
      ? []
      : [
          {
            text: `${words === "" && done === undefined ? "" : "   "}${right}`,
            tone: "dim" as const,
          },
        ]),
  ];
  const cells = wordsWidth(says);
  const isBeside = cells > 0 && lastCells + NOTE_APART + cells <= room;
  const saying =
    cells === 0 ? null : (
      <Text wrap="truncate-end">
        <WordRun theme={theme} words={says} on="box" />
      </Text>
    );
  const inside = (
    <>
      {waiting}
      {waiting === null || isLow ? null : <Text> </Text>}
      <Box flexDirection="column">
        {children}
        {isBeside ? (
          <Box
            position="absolute"
            width={room}
            height="100%"
            flexDirection="column"
            justifyContent="flex-end"
            alignItems="flex-end"
          >
            <Box width={cells}>{saying}</Box>
          </Box>
        ) : null}
      </Box>
      {isBeside || cells === 0
        ? null
        : cells <= room
          ? saying
          : // Whole, also where it takes two rows for a moment.
            foldWords(says, room).map((row, at) => (
              <Text key={at} wrap="truncate-end">
                <WordRun theme={theme} words={row} on="box" />
              </Text>
            ))}
    </>
  );
  if (isFramed)
    return (
      <Box flexDirection="column" width="100%" overflowX="hidden">
        <CardFrame theme={theme} columns={place.columns} title={YOU_WRITE}>
          {inside}
        </CardFrame>
      </Box>
    );
  const named = isNamed ? (
    <Box flexShrink={0}>
      <Box flexShrink={0} width={NAME_BEFORE}>
        <Text wrap="truncate-end" bold color={toneColour(theme, "you", "box")}>
          {YOU}
        </Text>
      </Box>
      <Box flexDirection="column" flexShrink={0} width={room}>
        {inside}
      </Box>
    </Box>
  ) : (
    <InMargin theme={theme} words={YOU} tone="you">
      {inside}
    </InMargin>
  );
  return (
    // A window that has just become narrower shows this for one picture before it is laid out anew: cut, not wrapped.
    <Box flexDirection="column" width="100%" overflowX="hidden">
      {hasSurface ? (
        <Surface theme={theme} columns={columns} fill="box" isTight={isLow} hasEdges>
          {named}
        </Surface>
      ) : (
        <Box marginLeft={place.left + place.pad} width={whole}>
          <InWords columns={place.columns}>{named}</InWords>
        </Box>
      )}
    </Box>
  );
}
