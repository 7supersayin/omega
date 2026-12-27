/**
 * A card that has the keys, as every screen that asks for something: its title in the first row, the words and the rows below it, and at
 * the end the keys that work, or why the last one did nothing. The empty row above it is the caller's, as with every part.
 */
import { Box, Text, useStdout } from "ink";
import type { ReactNode } from "react";
import { isLowWindow } from "../../page.js";
import { foldWords } from "./fold.js";
import type { WithTheme } from "../../types.js";
import { HintRow } from "./HintRow.js";
import { usePlace } from "./place.js";
import { RaisedRow } from "./RaisedRow.js";
import { Surface } from "./Surface.js";
import { toneColour, WordRun, type Tone, type Wording } from "./Words.js";

export interface KeyCardProps extends WithTheme {
  readonly columns?: number | undefined;
  /** Of the window; without it the terminal is asked. A low one has no empty rows inside. */
  readonly rows?: number | undefined;
  /** Undefined only where a very low window needs the row for what the card says. */
  readonly title: string | undefined;
  /** `waits` for a question. */
  readonly tone?: Tone;
  /** At the right edge of the title. */
  readonly note?: string | undefined;
  /** None only where a very low window has no row for them and the card says them elsewhere. */
  readonly hints: readonly string[];
  /** The same in fewer words, for a narrow window. */
  readonly short?: readonly string[] | undefined;
  /** Why the last key did nothing: it stands in place of the keys. */
  readonly said?: string | undefined;
  /**
   * Half a row of air above and below in a low window, too. Off by itself: it takes two rows, and a card that counts its rows there has to
   * count them before it says so.
   */
  readonly hasEdges?: boolean;
  readonly children?: ReactNode;
}

/** Whether a card in this window goes without its empty rows. */
export function useIsLow(rows: number | undefined): boolean {
  const { stdout } = useStdout();
  return isLowWindow(rows ?? stdout?.rows);
}

export function KeyCard({
  theme,
  columns,
  rows,
  title,
  tone = "bright",
  note,
  hints,
  short,
  said,
  hasEdges = false,
  children,
}: KeyCardProps) {
  const isLow = useIsLow(rows);
  const head =
    title !== undefined ? (
      <RaisedRow
        theme={theme}
        columns={columns}
        title={title}
        tone={tone === "waits" ? "bright" : tone}
        asks={tone === "waits"}
        {...(note === undefined ? {} : { note })}
      />
    ) : undefined;
  return (
    <Surface
      theme={theme}
      columns={columns}
      hasKeys
      isTight={isLow}
      hasEdges={hasEdges || !isLow}
      {...(head === undefined ? {} : { head })}
    >
      {children}
      {isLow ? null : <Text> </Text>}
      {hints.length === 0 ? null : said === undefined ? (
        <HintRow theme={theme} hints={hints} short={short} />
      ) : (
        <Said theme={theme} words={said} tone="waits" />
      )}
    </Surface>
  );
}

/** Sentences on a surface: they fold and are never cut. */
export function Said({
  theme,
  words,
  tone = "text",
}: WithTheme & { readonly words: Wording; readonly tone?: Tone }) {
  const { on, room } = usePlace(undefined);
  const rows = foldWords(words, room);
  return (
    <Box flexDirection="column">
      {rows.map((row, index) => (
        <Text key={index} wrap="truncate-end" color={toneColour(theme, tone, on)}>
          {row.length === 0 ? " " : <WordRun theme={theme} words={row} tone={tone} on={on} />}
        </Text>
      ))}
    </Box>
  );
}

/** The one row of a card that is typed or pasted into: what stands in it, the thin cursor, and a hint while it is empty. */
export function FieldRow({
  theme,
  shown,
  hint,
  beside,
}: WithTheme & {
  /** Dots for a key: a field never shows one. */
  readonly shown: string;
  readonly hint?: string | undefined;
  /** What Omega reads out of it, behind the cursor. */
  readonly beside?: string | undefined;
}) {
  const { on } = usePlace(undefined);
  return (
    <Text wrap="truncate-start">
      <Text color={toneColour(theme, "bright", on)}>{shown}</Text>
      <Text color={toneColour(theme, "accent", on)}>▏</Text>
      {shown === "" && hint !== undefined ? (
        <Text color={toneColour(theme, "dim", on)}>{hint}</Text>
      ) : null}
      {beside === undefined ? null : (
        <Text color={toneColour(theme, "bright", on)} bold>
          {`  ${beside}`}
        </Text>
      )}
    </Text>
  );
}
