/**
 * The keys that work here, in one quiet row at the end of a surface: `Up and Down move · Enter chooses · Esc back`. Never cut: what has no
 * room goes on in the next row, broken between two keys.
 */
import type { WithTheme } from "../../types.js";
import { foldKeys } from "./keys.js";
import { usePlace } from "./place.js";
import { Row } from "./Row.js";

export function HintRow({
  theme,
  columns,
  hints,
  short,
  isQuiet = false,
}: WithTheme & {
  readonly columns?: number | undefined;
  readonly hints: readonly string[];
  /** The same in fewer words, for a window where the others do not fit. */
  readonly short?: readonly string[] | undefined;
  /** No key counts yet: the names of the keys are not brighter than the rest. */
  readonly isQuiet?: boolean;
}) {
  const place = usePlace(columns);
  const room = place.room;
  const whole = foldKeys(hints, room);
  return (short !== undefined && whole.length > 1 ? foldKeys(short, room) : whole).map(
    (words, index) => (
      <Row
        key={index}
        theme={theme}
        columns={columns}
        pieces={[{ at: 0, words, tone: isQuiet ? "muted" : "dim" }]}
      />
    ),
  );
}
