/**
 * The one form of every list that has the keys to itself: a head with its title and how many there are, the lines to choose from, and one
 * quiet row with the keys. The marked line is a plate from edge to edge with `❯` before it, and the choice of now says "now" at the right.
 */
import { Box, Text, useStdout } from "ink";
import type { ReactNode } from "react";
import { cellWidth, cutToCells } from "../../cell-width.js";
import { insideMargins, isLowWindow } from "../page.js";
import { rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import { foldLine } from "./surface/YouBlock.js";
import { foundWords } from "./found-words.js";
import { ListCard } from "./surface/ListCard.js";
import { MarkedRow } from "./surface/MarkedRow.js";
import { usePlace } from "./surface/place.js";
import { SIGN_BEFORE } from "./surface/Row.js";
import type { Tone, Wording } from "./surface/Words.js";

/** The cells for text inside the frame in a window of `columns`. */
export const insideFrame = (columns: number): number => Math.max(8, insideMargins(columns));

/** The empty rows that a window has room for, for who counts what is left for the lines. */
export const airRows = (rows: number | undefined): 0 | 2 =>
  rows !== undefined && !isLowWindow(rows) ? 2 : 0;

export interface ListFrameProps extends WithTheme {
  readonly title: string;
  /** What is typed to search the list: it stands behind the title, so no line moves for it. */
  readonly typed?: string | undefined;
  /** At the right of the title: `1 to 10 of 62`, `3 found`. */
  readonly note?: Wording | undefined;
  /** Below the title: what must be known before one chooses. */
  readonly head?: ReactNode;
  /** The lines, mostly {@link ListRow}s. */
  readonly children: ReactNode;
  /** The last row: the keys, or why the last one did nothing. */
  readonly foot: ReactNode;
  readonly isWarning?: boolean;
  /** Of the window; without them the terminal is asked. */
  readonly columns?: number | undefined;
  readonly rows?: number | undefined;
}

export function ListFrame({
  theme,
  title,
  typed,
  note,
  head,
  children,
  foot,
  isWarning = false,
  columns,
  rows,
}: ListFrameProps) {
  const { stdout } = useStdout();
  const high = rows ?? stdout?.rows;
  return (
    <Box flexDirection="column" flexShrink={0} marginTop={1}>
      <ListCard
        theme={theme}
        columns={columns ?? stdout?.columns ?? 80}
        rows={high}
        title={title}
        typed={typed}
        note={note}
        tone={isWarning ? "waits" : undefined}
        head={head}
        foot={foot}
      >
        {children}
      </ListCard>
    </Box>
  );
}

/** A quiet sentence below the title, told whole in as many rows as it needs. */
export function ListNote({ theme, children }: WithTheme & { readonly children: string }) {
  const place = usePlace(undefined);
  return (
    <>
      {foldLine(children, Math.max(1, place.width - 2 * place.pad)).map((line, at) => (
        <Text key={at} color={rolesOf(theme).muted}>
          {line}
        </Text>
      ))}
    </>
  );
}

export interface ListRowProps extends WithTheme {
  readonly isMarked: boolean;
  /** This is what holds at the moment. */
  readonly isNow?: boolean;
  readonly words: string;
  /** Beside the words, quiet. */
  readonly more?: ReactNode;
  readonly moreTone?: Tone;
  /** What is searched for: its letters are marked in the words and beside them. */
  readonly typed?: string;
}

const NOW = "now";

/** One line of a list. The word "now" is never cut away. */
export function ListRow({
  theme,
  isMarked,
  isNow = false,
  words,
  more,
  moreTone = "muted",
  typed = "",
}: ListRowProps) {
  const place = usePlace(undefined);
  const room = place.width - 2 * place.pad - (isNow ? NOW.length + 2 : 0);
  const named = cutToCells(words, room);
  if (more !== undefined && typeof more !== "string")
    return <DrawnRow theme={theme} isMarked={isMarked} isNow={isNow} words={named} more={more} />;
  const at = cellWidth(named) + 2;
  return (
    <MarkedRow
      theme={theme}
      isMarked={isMarked}
      words={foundWords(named, typed)}
      {...(more === undefined || more === "" || at >= room
        ? {}
        : { more: foundWords(cutToCells(more, room - at), typed, moreTone), moreAt: at })}
      {...(isNow ? { right: NOW } : {})}
    />
  );
}

/** The same row where something stands beside the words that has colours of its own, such as the samples of a theme. */
function DrawnRow({
  theme,
  isMarked,
  isNow,
  words,
  more,
}: ListRowProps & { readonly more: ReactNode }) {
  const place = usePlace(undefined);
  const { plate, plateInk, plateInkQuiet, text, muted, accent } = rolesOf(theme);
  const before = Math.max(0, place.pad - SIGN_BEFORE);
  const hasPlate = isMarked && plate !== undefined;
  // Without a sign it begins at its words, as Row does: nothing is written over the side of a frame.
  const signCells = isMarked ? 0 : place.pad;
  return (
    <Box
      marginLeft={place.left + signCells}
      width={place.width - signCells}
      height={1}
      {...(hasPlate ? { backgroundColor: plate } : {})}
    >
      <Box flexShrink={0}>
        <Text bold={isMarked} color={hasPlate ? plateInk : text}>
          {isMarked ? (
            <Text color={accent}>{`${" ".repeat(before)}❯`.padEnd(place.pad)}</Text>
          ) : null}
          {isMarked && !hasPlate ? <Text inverse>{words}</Text> : words}
        </Text>
      </Box>
      <Box flexGrow={1} flexShrink={1}>
        <Text wrap="truncate-end" color={hasPlate ? plateInkQuiet : muted}>
          {"  "}
          {more}
        </Text>
      </Box>
      <Box flexShrink={0} paddingRight={place.pad}>
        <Text color={hasPlate ? plateInkQuiet : muted}>{isNow ? `  ${NOW}` : ""}</Text>
      </Box>
    </Box>
  );
}
