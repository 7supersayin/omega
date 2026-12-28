/**
 * One choice of a question, whole: what is longer than the row goes on in the next one, and the plate lies under all of it. The plate is
 * there only while Enter takes the choice. Before that, and while the person writes, `❯` alone says where the mark will be.
 */
import type { WithTheme } from "../../types.js";
import { rolesOf } from "../../theme.js";
import { surfacePad } from "../../page.js";
import { MarkedRow } from "./MarkedRow.js";
import { usePlace } from "./place.js";
import { Row } from "./Row.js";

/** Where a window has no column beside the words, the mark needs two of theirs. */
export const choiceIndent = (columns: number): number => (surfacePad(columns) === 0 ? 2 : 0);

export function ChoiceRow({
  theme,
  columns,
  rows,
  isMarked,
  hasKeys = true,
  isQuiet = false,
  more,
  moreAt = 0,
}: WithTheme & {
  readonly columns?: number | undefined;
  /** The words, one piece for each row. */
  readonly rows: readonly string[];
  readonly isMarked: boolean;
  /** Enter takes the marked choice now. */
  readonly hasKeys?: boolean;
  /** All choices are quieter, for a question that takes no key for a while. */
  readonly isQuiet?: boolean;
  /** Second words in the first row, at a column. */
  readonly more?: string | undefined;
  readonly moreAt?: number | undefined;
}) {
  const place = usePlace(columns);
  const indent = choiceIndent(place.columns);
  const hasPlate = rolesOf(theme).plate !== undefined;
  return rows.map((words, index) => {
    const isFirst = index === 0;
    const at = isMarked && isFirst ? Math.max(0, indent - 1) : indent;
    if (isQuiet || (isMarked && !hasKeys))
      return (
        <Row
          key={index}
          theme={theme}
          columns={columns}
          {...(isMarked && isFirst ? { sign: { text: "❯", tone: "muted" } } : {})}
          pieces={[
            { at, words, tone: isQuiet ? "dim" : "text" },
            ...(isFirst && more !== undefined
              ? [
                  {
                    at: moreAt + at,
                    words: more,
                    tone: isQuiet ? ("dim" as const) : ("muted" as const),
                  },
                ]
              : []),
          ]}
        />
      );
    if (!isMarked || isFirst)
      return (
        <MarkedRow
          key={index}
          theme={theme}
          columns={columns}
          isMarked={isMarked}
          words={`${" ".repeat(at)}${words}`}
          {...(isFirst && more !== undefined ? { more, moreAt: moreAt + at } : {})}
        />
      );
    return (
      <Row
        key={index}
        theme={theme}
        columns={columns}
        fill={hasPlate ? "plate" : undefined}
        isReversed={!hasPlate}
        pieces={[{ at, words, tone: "plateInk", bold: true }]}
      />
    );
  });
}
