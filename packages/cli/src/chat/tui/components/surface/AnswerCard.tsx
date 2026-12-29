/**
 * What a command answers when that is more than two rows: its title, and below it the rows as they came, on one surface. A heading is
 * bright, a name quiet, its value easy to read, and what one can type is blue. Every command that only prints has this one form.
 */
import { cellWidth } from "../../../cell-width.js";
import { wrapReceiptLine } from "../../receipt-layout.js";
import type { WithTheme } from "../../types.js";
import { withCommands } from "./commands-in-words.js";
import { usePlace } from "./place.js";
import { RaisedRow } from "./RaisedRow.js";
import { Row } from "./Row.js";
import { Surface } from "./Surface.js";
import type { Tone, Word } from "./Words.js";
import { foldLine } from "./YouBlock.js";

const SIGNS: Readonly<Record<string, Tone>> = {
  "✓": "good",
  "✗": "bad",
  "✘": "bad",
  "⚠": "waits",
  "▲": "waits",
  "!": "waits",
};
/** Two blanks or more end the name of a row, or a colon behind one or two words. */
const NAME = /^(\s*)(?:(\S.*?)(\s{2,}:?\s*)|([\p{L}][\p{L}-]*(?: [\p{L}-]+)?)(: ))(\S.*)$/u;
const WIDEST_HEADING = 60;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** A line over rows that are set in further. What one can type is no heading. */
const isHeading = (line: string, next: string | undefined): boolean =>
  line.trim() !== "" &&
  next !== undefined &&
  !/^\s*(?:omega |\/)/u.test(line) &&
  indentOf(next) > indentOf(line) &&
  !NAME.test(line) &&
  !/[.!?]$/u.test(line) &&
  cellWidth(line) <= WIDEST_HEADING;

/** One row in its colours. */
export function answerRow(row: string, isFirst: boolean): readonly (string | Word)[] {
  const sign = /^(\s*)([✓✗✘⚠▲!])\uFE0F?(?=\s)/u.exec(row);
  if (sign !== null)
    return [
      sign[1]!,
      { text: sign[2]!, tone: SIGNS[sign[2]!]!, bold: true },
      ...withCommands(row.slice(sign[0].length)),
    ];
  const named = isFirst ? NAME.exec(row) : null;
  if (named === null) return withCommands(row);
  const [, blanks = "", wide, gapAfter, short = "", colon = "", value = ""] = named;
  const [name, gap] = [wide ?? short, gapAfter ?? colon];
  return [
    blanks,
    ...withCommands(name).map((word) =>
      typeof word === "string" ? { text: word, tone: "muted" as const } : word,
    ),
    gap,
    ...withCommands(value),
  ];
}

/** A tab has no width of its own, so it would tear a hole into the surface: blanks up to the next eighth column. */
const withoutTabs = (line: string): string =>
  line.split("\t").reduce((row, part) => `${row}${" ".repeat(8 - (cellWidth(row) % 8))}${part}`);

export interface AnswerCardProps extends WithTheme {
  readonly columns?: number | undefined;
  readonly title?: string | undefined;
  /** The rows as the command wrote them. */
  readonly lines: readonly string[];
  /** Of callers that still give it: the card has no empty rows inside in any window. */
  readonly isLow?: boolean;
  /** What a program printed: every row as it is, in one colour. */
  readonly isPlain?: boolean;
  /** How a program ended, and what becomes of its output: one more row in quiet words, red when it failed. */
  readonly ended?:
    | { readonly how: string; readonly hasFailed: boolean; readonly more: string }
    | undefined;
}

export function AnswerCard({
  theme,
  columns,
  title,
  lines,
  isPlain = false,
  ended,
}: AnswerCardProps) {
  const place = usePlace(columns);
  const room = place.room;
  const rows = lines.map(withoutTabs).flatMap((line, at) => {
    const heads =
      !isPlain &&
      isHeading(
        line,
        lines.slice(at + 1).find((other) => other.trim() !== ""),
      );
    return wrapReceiptLine(line, room).map((row, index) => ({
      words: isPlain
        ? row
        : heads
          ? [{ text: row, tone: "ice" as const, bold: true }]
          : answerRow(row, index === 0),
    }));
  });
  return (
    <Surface
      theme={theme}
      columns={columns}
      isTight
      {...(title === undefined
        ? {}
        : { head: <RaisedRow theme={theme} columns={columns} title={title} /> })}
    >
      {rows.map(({ words }, index) => (
        <Row key={index} theme={theme} pieces={[{ at: 0, words }]} />
      ))}
      {ended === undefined
        ? null
        : foldLine([ended.how, ended.more].filter((part) => part !== "").join(" · "), room).map(
            (row, index) => (
              <Row
                key={`ended ${index}`}
                theme={theme}
                pieces={[
                  {
                    at: 0,
                    tone: "muted",
                    words:
                      index === 0 && ended.how !== "" && row.startsWith(ended.how)
                        ? [
                            { text: ended.how, tone: ended.hasFailed ? "bad" : "muted" },
                            row.slice(ended.how.length),
                          ]
                        : row,
                  },
                ]}
              />
            ),
          )}
    </Surface>
  );
}
