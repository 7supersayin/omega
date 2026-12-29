/**
 * One thin frame, closed all round, for terminals that show no surfaces. On the whole screen there is at most one, and it stands round what
 * has the keys: the message box, or a question, or a list. What it holds stands inside, the title and `❯` too, in the same columns that it
 * has on a surface; the marked row is reversed from side to side of it.
 */
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { frameSigns } from "../../../cell-width.js";
import type { WithTheme } from "../../types.js";
import { InWords, usePlace } from "./place.js";
import { WordRun, type Wording } from "./Words.js";

type Sides = Record<
  "topLeft" | "top" | "topRight" | "right" | "bottomRight" | "bottom" | "bottomLeft" | "left",
  string
>;
const known = new Map<string, Sides>();
/** One object for each sign: Ink takes a new one for a new style. */
function sidesOf(side: string): Sides {
  let sides = known.get(side);
  if (sides === undefined) {
    sides = {
      topLeft: side,
      top: side,
      topRight: side,
      right: side,
      bottomRight: side,
      bottom: side,
      bottomLeft: side,
      left: side,
    };
    known.set(side, sides);
  }
  return sides;
}

/** The rows that a frame adds to what stands in it. */
export const FRAME_ROWS = 2;

export function CardFrame({
  theme,
  columns,
  title,
  children,
}: WithTheme & {
  readonly columns?: number | undefined;
  /** Its first row, bold. A card gives its head as the first of `children` in place of this. */
  readonly title?: Wording;
  readonly children?: ReactNode;
}) {
  const place = usePlace(columns);
  const line = (from: string, to: string): string =>
    frameSigns(`${from}${"─".repeat(Math.max(0, place.width - 2))}${to}`);
  return (
    <Box flexDirection="column" flexShrink={0} marginLeft={place.left} width={place.width}>
      <Text wrap="truncate-end">{line("┌", "┐")}</Text>
      <Box
        flexDirection="column"
        borderStyle={sidesOf(frameSigns("│"))}
        borderTop={false}
        borderBottom={false}
        paddingLeft={place.pad === 0 ? 0 : 2}
        paddingRight={place.pad === 0 ? 0 : Math.max(0, place.width - 4 - place.room)}
      >
        <InWords columns={place.columns} isFramed>
          {title === undefined ? null : (
            <Text wrap="truncate-end">
              <WordRun theme={theme} words={title} bold on={undefined} />
            </Text>
          )}
          {children}
        </InWords>
      </Box>
      <Text wrap="truncate-end">{line("└", "┘")}</Text>
    </Box>
  );
}
