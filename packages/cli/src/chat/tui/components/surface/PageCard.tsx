/**
 * The page of one thing: in its first row what it is and how it stands; what one wants to know, a quiet name and its value; what one can do
 * with it, the most useful first and marked, what ends or removes it last. The answer of a command that only prints is the same page without
 * anything to choose. It stands above the message box. No row says only that it closes the page: Esc does.
 */
import { Text } from "ink";
import { cellWidth } from "../../../cell-width.js";
import { isLowWindow, pageColumns } from "../../page.js";
import { rolesOf } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { WORDS_FROM } from "./ListRows.js";
import { FRAME_ROWS } from "./CardFrame.js";
import { foldWords } from "./fold.js";
import { HintRow } from "./HintRow.js";
import { foldKeys, keysOf } from "./keys.js";
import { ChosenRow, onPlate } from "./MarkedRow.js";
import { usePlace } from "./place.js";
import { endingAt, Row, type Piece } from "./Row.js";
import { STEP_COLUMNS } from "./StepRow.js";
import { Surface } from "./Surface.js";
import { asWords, wordsWidth, type Word, type Wording } from "./Words.js";
import { foldLine } from "./YouBlock.js";

/** What one wants to know: a sentence or a value, or what a program printed (`Output`), its newest line last. */
export type Fact = { readonly name: string } & (
  | { readonly value: Wording; readonly lines?: undefined }
  | { readonly value?: undefined; readonly lines: readonly string[] }
);

export interface Way {
  readonly name: string;
  /** Quiet, behind it. It goes in a window of less than 80 columns. */
  readonly more?: string | undefined;
}

export interface PageCardProps extends WithTheme {
  readonly columns?: number | undefined;
  readonly rows?: number | undefined;
  /** The rows that the whole card may take; of what a program printed the oldest lines go first. */
  readonly room?: number | undefined;
  /** Before the title, in the column of the names: `Running`, `Failed`. */
  readonly state?: Word | undefined;
  readonly title: string;
  /** Behind the title: `for 35m`. In a narrow window at the right edge. */
  readonly how?: string | undefined;
  /** Whole sentences below the title. */
  readonly says?: readonly Wording[];
  readonly facts?: readonly Fact[];
  readonly ways?: readonly Way[];
  /** Undefined while the keys are not here. */
  readonly marked?: number | undefined;
  /** {@link keysOf}. Without ways only `Esc back` stands there. */
  readonly keys?: readonly string[] | undefined;
}

export function PageCard({ theme, columns, rows, room = Infinity, ...page }: PageCardProps) {
  return (
    <Surface
      theme={theme}
      columns={columns}
      isTight={isLowWindow(rows)}
      hasEdges
      hasKeys
      hasGap={false}
    >
      <InsidePage
        theme={theme}
        isLow={isLowWindow(rows)}
        room={room - (rolesOf(theme).hasSurfaces ? 2 : FRAME_ROWS)}
        {...page}
      />
    </Surface>
  );
}

/** The least lines of a program that stand on a page. */
const FEWEST_LINES = 1;

function InsidePage({
  theme,
  isLow,
  room,
  state,
  title,
  how,
  says = [],
  facts = [],
  ways = [],
  marked,
  keys = keysOf({ moves: ways.length > 0 }),
}: Omit<PageCardProps, "rows" | "columns"> & { readonly isLow: boolean; readonly room: number }) {
  const place = usePlace(undefined);
  const cells = place.room;
  const isWide = place.columns >= WORDS_FROM;
  const valueAt = Math.min(
    Math.floor(cells / 2),
    Math.max(STEP_COLUMNS.thing, ...facts.map(({ name }) => cellWidth(name) + 2)),
  );
  const titleAt = state === undefined ? 0 : Math.max(valueAt, cellWidth(state.text) + 2);
  // What stands behind the title and behind a way shares one column.
  const behind = Math.min(
    Math.floor(cells / 2),
    Math.max(36, titleAt + cellWidth(title) + 3, ...ways.map(({ name }) => cellWidth(name) + 3)),
  );
  const howAt =
    how === undefined
      ? cells
      : isWide && behind >= titleAt + cellWidth(title) + 2 && behind + cellWidth(how) <= cells
        ? behind
        : endingAt(how, cells);
  // Where both have no room in one row, how it stands is told below.
  const isHowBeside = how !== undefined && titleAt + cellWidth(title) + 2 <= howAt;
  const titles: readonly Wording[] = [
    ...foldWords(title, Math.max(8, cells - titleAt)),
    ...(how === undefined || isHowBeside
      ? []
      : [[{ text: how, tone: "text" as const, bold: false }]]),
  ];
  const said = says.flatMap((words) => foldWords(words, pageColumns(cells)));
  const hint = foldKeys(keys, cells);
  const valueRoom = Math.max(8, cells - valueAt);
  const laid = facts.map((fact) => ({
    names: foldWords(fact.name, valueAt - 1),
    isPrinted: fact.lines !== undefined,
    // Of a line that a program printed all rows stand there or none.
    lines: fact.lines?.map((line) => foldLine(line, valueRoom)) ?? [],
    rows:
      fact.lines !== undefined
        ? fact.lines.flatMap((line) => foldLine(line, valueRoom))
        : foldWords(fact.value, Math.min(valueRoom, pageColumns(cells))),
  }));
  const isAiry = !isLow;
  const gapsOf = (airy: boolean): number =>
    !airy
      ? 0
      : (said.length > 0 ? 1 : 0) +
        (facts.length > 0 ? 1 : 0) +
        laid.filter(({ isPrinted }, at) => at > 0 && isPrinted).length +
        (ways.length > 0 ? 1 : 0) +
        1;
  const fixed =
    titles.length +
    said.length +
    ways.length +
    hint.length +
    laid.reduce(
      (sum, { names, rows, isPrinted }) =>
        sum + (isPrinted ? 0 : Math.max(names.length, rows.length)),
      0,
    );
  const printed = laid.reduce((sum, { rows, isPrinted }) => sum + (isPrinted ? rows.length : 0), 0);
  const hasAir = isAiry && fixed + gapsOf(true) + Math.min(printed, FEWEST_LINES) <= room;
  let tooMany = Math.max(0, fixed + printed + gapsOf(hasAir) - room);
  const shown = laid.map(
    (
      fact,
    ): {
      readonly names: readonly Wording[];
      readonly isPrinted: boolean;
      readonly rows: readonly Wording[];
    } => {
      if (!fact.isPrinted || tooMany <= 0) return fact;
      let gone = 0;
      for (const line of fact.lines.slice(0, -FEWEST_LINES)) {
        if (tooMany <= 0) break;
        gone += line.length;
        tooMany -= line.length;
      }
      return { ...fact, rows: fact.rows.slice(gone) };
    },
  );
  const gap = hasAir ? <Text> </Text> : null;
  return (
    <>
      {titles.map((words, at) => (
        <Row
          key={at}
          theme={theme}
          pieces={[
            ...(at === 0 && state !== undefined
              ? [
                  {
                    at: 0,
                    words: [
                      {
                        ...state,
                        tone: state.tone ?? ("bright" as const),
                        bold: state.bold ?? true,
                      },
                    ],
                  },
                ]
              : []),
            { at: titleAt, words, tone: "bright", bold: true },
            ...(at === 0 && isHowBeside ? [{ at: howAt, words: how, tone: "text" as const }] : []),
          ]}
        />
      ))}
      {said.length > 0 ? gap : null}
      {said.map((words, at) => (
        <Row key={at} theme={theme} pieces={[{ at: 0, words, tone: "text" }]} />
      ))}
      {facts.length > 0 ? gap : null}
      {shown.flatMap(({ names, rows, isPrinted }, index) => [
        ...(isPrinted && index > 0 && hasAir ? [<Text key={`${index} gap`}> </Text>] : []),
        ...Array.from({ length: Math.max(names.length, rows.length) }, (_, at) => (
          <Row
            key={`${index} ${at}`}
            theme={theme}
            pieces={[
              { at: 0, words: names[at] ?? "", tone: "muted" as const },
              {
                at: valueAt,
                words: rows[at] ?? "",
                tone: isPrinted ? ("muted" as const) : ("text" as const),
              },
            ]}
          />
        )),
      ])}
      <WayRows
        theme={theme}
        ways={isWide ? ways : ways.map(({ name }) => ({ name }))}
        marked={marked}
        moreAt={behind}
        gap={gap}
      />
      {gap}
      <HintRow theme={theme} hints={keys} />
    </>
  );
}

/** What one can do, one row each; a row that is too long goes on below. */
export function WayRows({
  theme,
  ways,
  marked,
  moreAt,
  gap = null,
}: WithTheme & {
  readonly ways: readonly Way[];
  readonly marked: number | undefined;
  readonly moreAt: number;
  /** Above them, where there are any. */
  readonly gap?: React.ReactNode;
}) {
  const place = usePlace(undefined);
  const cells = place.room;
  if (ways.length === 0) return null;
  return (
    <>
      {gap}
      {ways.flatMap(({ name, more }, index) => {
        const isMarked = index === marked;
        const hasMore =
          more !== undefined &&
          more !== "" &&
          (place.columns >= WORDS_FROM || moreAt + cellWidth(more) <= cells);
        const names = foldWords(name, hasMore ? moreAt - 2 : cells);
        const mean = hasMore ? foldWords(more, Math.max(8, cells - moreAt)) : [];
        return Array.from({ length: Math.max(names.length, mean.length) }, (_, at) => {
          const pieces: Piece[] = [
            ...(names[at] === undefined
              ? []
              : [
                  {
                    at: 0,
                    words: names[at],
                    tone: isMarked ? ("plateInk" as const) : ("text" as const),
                    bold: isMarked ? true : undefined,
                  },
                ]),
            ...(mean[at] === undefined
              ? []
              : [
                  {
                    at: moreAt,
                    words: isMarked ? onPlate(theme, mean[at]) : mean[at],
                    tone: isMarked ? ("plateInkQuiet" as const) : ("muted" as const),
                  },
                ]),
          ];
          return (
            <ChosenRow
              key={`${index} ${at}`}
              theme={theme}
              pieces={pieces}
              isMarked={isMarked}
              isFirst={at === 0}
            />
          );
        });
      })}
    </>
  );
}

/** For whoever lays rows of ways out beside a page: the column behind the longest name. */
export const behindWays = (ways: readonly Way[]): number =>
  Math.max(0, ...ways.map(({ name }) => wordsWidth(asWords(name)))) + 4;
