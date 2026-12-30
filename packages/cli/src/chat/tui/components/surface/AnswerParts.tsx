/**
 * The parts of an answer: a block of code, a line of a change, a row of a table with links in its cells, and a word from
 * code inside a sentence. Edges, air and fills come from {@link Surface} and {@link tableLook}.
 */
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { cellWidth } from "../../../cell-width.js";
import type { LineRow } from "../../drawn-text.js";
import { rolesOf } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { fillOf, usePlace, type Fill } from "./place.js";
import type { SyntaxKind, SyntaxToken } from "../../syntax-highlight.js";
import { Surface } from "./Surface.js";
import { tableLook } from "./TableRow.js";
import { toneColour, type Tone } from "./Words.js";

/** The jobs of the words in an answer. A look that wants another one changes it here. */
export const ANSWER_TONES = {
  heading: "bright",
  /** The number or the sign before an entry of a list. */
  number: "muted",
  done: "good",
  /** A file or a page: a click opens it. */
  opens: "omega",
  quote: "muted",
} as const satisfies Readonly<Record<string, Tone>>;

/** The colours of code: the words of the language, what is called, words in quotes, numbers; remarks and signs are quiet. */
export const CODE_TONES: Readonly<Record<SyntaxKind, Tone>> = {
  plain: "text",
  keyword: "keyword",
  number: "number",
  function: "call",
  type: "text",
  builtin: "call",
  string: "quoted",
  comment: "punctuation",
  diffAdd: "good",
  diffDel: "bad",
  diffMeta: "muted",
};

/** Brackets, commas and other signs, with the blanks behind them. */
const SIGNS = /[{}()[\];,.:?=+\-*/<>!&|][{}()[\];,.:?=+\-*/<>!&|\s]*/gu;

/** A line of code in pieces of one tone each: the signs between its words are quiet. Words of no known language are only words. */
export const codePieces = (
  tokens: readonly SyntaxToken[],
  isKnown: boolean,
): readonly { readonly text: string; readonly tone: Tone }[] =>
  tokens.flatMap(({ text, kind }) => {
    if (kind !== "plain" || !isKnown) return [{ text, tone: CODE_TONES[kind] }];
    const pieces: { text: string; tone: Tone }[] = [];
    let at = 0;
    for (const { 0: sign, index } of text.matchAll(SIGNS)) {
      if (index > at) pieces.push({ text: text.slice(at, index), tone: "text" });
      pieces.push({ text: sign, tone: "punctuation" });
      at = index + sign.length;
    }
    if (at < text.length) pieces.push({ text: text.slice(at), tone: "text" });
    return pieces;
  });

const LABEL: LineRow = { notCopied: true };
/** The rows of a {@link CodeCard} above its lines when it names a file. The rows of a running answer are counted with it (live-viewport.ts). */
export const CODE_NAME_ROWS = 1;

/** Free between the first line of code and its language at the right. */
const LABEL_APART = 3;

/** The lines of a block of code on their surface, under the file name, or with a quiet language label at the right end of the first one. */
export function CodeCard({
  theme,
  file,
  label,
  firstCells = Infinity,
  isTight,
  children,
}: WithTheme & {
  readonly file: string | undefined;
  /** Readable language label shown softly when no file name is given and the block stands on a surface. It takes no row. */
  readonly label?: string | undefined;
  /** The cells that the first line takes: beside a long one there is no label. */
  readonly firstCells?: number;
  /** Without the empty rows above and below. */
  readonly isTight: boolean;
  readonly children: ReactNode;
}) {
  const { room } = usePlace(undefined);
  const isBeside =
    file === undefined &&
    label !== undefined &&
    rolesOf(theme).hasSurfaces &&
    firstCells + LABEL_APART + cellWidth(label) <= room;
  return (
    <Surface theme={theme} isTight={isTight}>
      {file === undefined ? null : (
        <Text bold color={toneColour(theme, "bright", "surface")} wrap="truncate-end">
          {file}
        </Text>
      )}
      {children}
      {isBeside ? (
        <Box position="absolute" width={room} justifyContent="flex-end" {...LABEL}>
          <Text color={toneColour(theme, "muted", "surface")}>{label}</Text>
        </Box>
      ) : null}
    </Surface>
  );
}

/** A row from edge to edge that holds more than plain words: links, marks, a line that goes on in the next row. */
export function FilledRow({
  theme,
  fill,
  children,
}: WithTheme & { readonly fill: Fill; readonly children: ReactNode }) {
  const { left, width, pad } = usePlace(undefined);
  const colour = fillOf(rolesOf(theme), fill);
  return (
    <Box
      flexShrink={0}
      marginLeft={left}
      width={width}
      paddingX={pad}
      {...(colour === undefined ? {} : { backgroundColor: colour })}
    >
      {children}
    </Box>
  );
}

/**
 * One row of a line that takes more of them. Where the line goes on, the layout says it with the blanks that the break left out, and it says
 * how far the rest is set in: so marked text is copied as one line (drawn-text.ts).
 */
export function RowOfLine({
  setIn,
  goesOnWith,
  children,
}: {
  readonly setIn: number;
  readonly goesOnWith?: string;
  readonly children: ReactNode;
}) {
  const said: LineRow = { setIn, ...(goesOnWith === undefined ? {} : { goesOnWith }) };
  return (
    <Box paddingLeft={setIn} {...said}>
      {children}
    </Box>
  );
}

/** A row of a table whose cells are drawn already: {@link TableRow} for cells with links and marks in them. `cells`: of the whole table. */
export function DrawnTableRow({
  theme,
  isHead,
  cells,
  children,
}: WithTheme & { readonly isHead: boolean; readonly cells: number; readonly children: ReactNode }) {
  const { left, pad } = usePlace(undefined);
  const colour = fillOf(rolesOf(theme), tableLook(isHead).fill);
  return (
    <Box
      flexShrink={0}
      marginLeft={left + pad}
      width={cells}
      {...(colour === undefined ? {} : { backgroundColor: colour })}
    >
      {children}
    </Box>
  );
}

/** How words are marked in an answer. */
export interface Marks {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly strikethrough?: boolean;
}

/**
 * The words of a text one by one, each with the blank behind it. Whatever has a colour or an address inside a sentence is drawn like this:
 * Ink breaks the rows between them, and neither a colour, a mark nor an address goes on over such a break.
 */
export const oneByOne = (text: string): readonly string[] => text.match(/\S+\s*|\s+/gu) ?? [text];

/** A word from code inside a sentence: in the colour of a file or a command, and bold where there is no colour. No sentence has a surface. */
export function CodeWord({
  theme,
  on,
  marks,
  children,
}: WithTheme & {
  readonly on: Fill | undefined;
  readonly marks?: Marks | undefined;
  readonly children: string;
}) {
  const roles = rolesOf(theme);
  if (!roles.hasColour) return <Text bold>{children}</Text>;
  const color = toneColour(theme, "omega", on);
  return (
    <>
      {oneByOne(children).map((word, index) => (
        <Text key={index} color={color} {...marks}>
          {word}
        </Text>
      ))}
    </>
  );
}
