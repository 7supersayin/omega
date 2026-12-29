import { memo, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Box, Text } from "ink";
import type { MotionLevel } from "../motion.js";
import { insideMargins, namesHang } from "../page.js";
import type { BlockRow } from "../run-block.js";
import type { DownOffers } from "../run-state.js";
import type { RunTally } from "../run-status.js";
import { PLACED } from "../steps-place.js";
import { rolesOf, TUI_SPINNER_FRAMES } from "../theme.js";
import type { WithTheme } from "../types.js";
import { LiveRow } from "./surface/LiveRow.js";
import { InMargin, Row, StepRow, STEP_COLUMNS, Surface, usePlace, type Word, type Wording } from "./surface/index.js";

export interface RunStatusProps extends WithTheme {
  readonly tally: RunTally;
  readonly columns: number;
  readonly rows: number;
  /** `/access on`: the rows change every ten seconds. */
  readonly calm: boolean;
  readonly motion: MotionLevel;
  /** The signs of the moving mark (`/indicator`). */
  readonly frames?: readonly string[];
  /** Ctrl+O opens all steps; false when `/keymap` put another action on it. */
  readonly stepsKey: boolean;
  /** Esc closes something else first. */
  readonly escIsTaken: boolean;
  /** Omega has not spoken since the person's message: its name stands above the first step. */
  readonly beginsOmega?: boolean;
  /** What the first rows under Down do now. */
  readonly down?: DownOffers | undefined;
}

/**
 * The rows above the input while the agent works, rewritten in place. run-block.ts finds the words and how many rows there are; here
 * they get their parts of the look.
 */
export const RunStatus = memo(function RunStatus({
  theme,
  tally,
  columns,
  rows,
  calm,
  motion,
  frames = TUI_SPINNER_FRAMES,
  stepsKey,
  escIsTaken,
  beginsOmega = false,
  down,
}: RunStatusProps) {
  const view = useSyncExternalStore(tally.subscribe, tally.getSnapshot);
  // The star takes two columns of its own where no margin is free before the words.
  const forWords = insideMargins(columns) - (columns < 40 ? 2 : 0);
  // In a wide window the name stands beside the first row and takes none.
  const hangs = namesHang(columns);
  useEffect(
    () =>
      tally.fitTo({ columns: forWords, wide: columns, rows, calm, motion, key: stepsKey, escIsTaken, beginsOmega: beginsOmega && !hangs, down }),
    [tally, columns, forWords, rows, calm, motion, stepsKey, escIsTaken, beginsOmega, hangs, down],
  );
  if (view.rows.length === 0) return null;
  const { hasSurfaces } = rolesOf(theme);
  const drawn: ReactNode[] = [];
  /** So many of them are steps: all that stands above the live row. */
  let steps = 0;
  for (let at = 0; at < view.rows.length; at += 1) {
    const row = view.rows[at]!;
    if (row.first) steps = drawn.length;
    // The question that waits stands below and says it itself: no second row does.
    if (row.first && row.rests === true && row.warn) continue;
    if (row.first) {
      drawn.push(
        <LiveRow
          key={at}
          theme={theme}
          columns={columns}
          words={row.text.slice(0, row.text.length - (row.end ?? "").length)}
          {...(row.end === undefined ? {} : { end: row.end })}
          tone={row.warn ? "waits" : "bright"}
          rests={row.rests === true}
          isQuiet={row.isQuiet === true}
          motion={calm ? "off" : motion}
          {...(frames === TUI_SPINNER_FRAMES ? {} : { signs: frames })}
        />,
      );
      continue;
    }
    if (row.onCard !== true) {
      const line = <BlockLine key={at} theme={theme} columns={columns} row={row} />;
      drawn.push(row.isWritten === true ? <Box key={at} {...PLACED} flexDirection="column">{line}</Box> : line);
      continue;
    }
    const card = [row];
    while (view.rows[at + 1]?.onCard === true) card.push(view.rows[(at += 1)]!);
    // The empty rows at both ends are the edges of the surface. Where none can be drawn they are empty rows of the page: the block is as
    // high as the program counts it, and nothing moves when the card closes.
    drawn.push(
      <Surface key={at} theme={theme} columns={columns} isTight={row.look !== "air"}>
        {card.map((line, index) => (line.look === "air" && hasSurfaces ? null : <BlockLine key={index} theme={theme} row={line} />))}
      </Surface>,
    );
  }
  if (drawn.length === 0) return null;
  // While it works the star is beside the live row, and beside the name there is none. A row that only waits has no name.
  const [first] = view.rows;
  const isNamed = beginsOmega && hangs && first?.first === false && first.look !== "hint";
  const inMargin = (rowsOfIt: readonly ReactNode[]): ReactNode => (
    <InMargin theme={theme} columns={columns} words={isNamed ? "Omega" : ""} tone="accent" wordsAt={first?.look === "air" ? 1 : 0}>
      {rowsOfIt}
    </InMargin>
  );
  return (
    <Box marginTop={1} flexDirection="column">
      {steps === 0 ? inMargin(drawn) : <Box {...PLACED} flexDirection="column" flexShrink={0}>{inMargin(drawn.slice(0, steps))}</Box>}
      {steps === 0 ? null : drawn.slice(steps)}
    </Box>
  );
});

function Step({ theme, columns, row }: WithTheme & { readonly columns?: number; readonly row: BlockRow }) {
  const { kind, thing, result, time, share } = row.step!;
  return (
    <StepRow
      theme={theme}
      columns={columns}
      kind={kind}
      thing={thing}
      {...(result === undefined ? {} : { result })}
      {...(time === undefined ? {} : { time })}
      isNow={row.look === "now"}
      hasFailed={row.look === "failed"}
      {...(share === undefined ? {} : { done: { share } })}
    />
  );
}

/** One row of the page or of a card, without the live row. */
function BlockLine({ theme, columns, row }: WithTheme & { readonly columns?: number; readonly row: BlockRow }) {
  const at = (column: number, words: Wording, tone: Word["tone"], bold = false) => (
    <Row theme={theme} columns={columns} pieces={[{ at: column, words, tone, bold }]} />
  );
  const words = row.words ?? row.text;
  const place = usePlace(columns);
  switch (row.look) {
    case "step":
    case "now":
    case "failed":
      return <Step theme={theme} {...(columns === undefined ? {} : { columns })} row={row} />;
    case "name":
      return at(0, words, "accent", true);
    case "earlier":
      return at(0, words, "muted");
    case "output":
      // Below the name of the command.
      return at(place.columns >= 100 ? STEP_COLUMNS.thing : STEP_COLUMNS.thing - 1, outputWords(row.text), "muted");
    case "hint":
      return at(0, words, "dim");
    case "below":
      return at(0, row.mark === "✗" ? failedWords(row.text) : words, row.warn ? "waits" : "muted");
    case "air":
    case "room":
      return <Text> </Text>;
    default:
      return at(0, words, "text");
  }
}

/** A tick is green and a cross red, as the command means it. */
function outputWords(line: string): Wording {
  const sign = /^(\s*)([✓✔√]|[✗✘✖×])(?=\s)/u.exec(line);
  if (sign === null) return line;
  const [whole, before = "", mark = ""] = sign;
  return [before, { text: mark, tone: /[✓✔√]/u.test(mark) ? "good" : "bad" }, line.slice(whole.length)];
}

/** `npm test failed: …`: only the word is red. */
function failedWords(text: string): Wording {
  const at = text.indexOf(" failed");
  return at < 0 ? text : [text.slice(0, at + 1), { text: "failed", tone: "bad" }, text.slice(at + 7)];
}
