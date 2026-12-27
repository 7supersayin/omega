/** The last row of a page: the keys at the left, and at its end what Omega does meanwhile. */
import { Box, Text } from "ink";
import { cellWidth } from "../../cell-width.js";
import { surfaceEdge, surfacePad, surfaceWidth } from "../page.js";
import type { WithTheme } from "../types.js";
import type { WorkNow } from "./work-now.js";

/** Where the page stands: its surface is as wide as every other one in the chat, and its words begin in the same column. */
export function placeOfPage(columns: number): {
  readonly edge: number;
  readonly width: number;
  readonly pad: number;
  /** The cells for words. */
  readonly inside: number;
} {
  const width = Math.max(16, surfaceWidth(columns));
  const pad = Math.max(1, surfacePad(columns));
  return { edge: surfaceEdge(columns), width, pad, inside: width - 2 * pad };
}

/** Room for the keys. What Omega does has its place beside them (58 cells) where that is possible, and in a narrow window a short word. */
export const cellsForKeys = (inside: number, work: WorkNow | undefined): number =>
  work === undefined || inside < 56 ? inside : inside - 2 - Math.max(15, Math.min(40, inside - 60));

export function LastRow({
  theme,
  inside,
  pad,
  keys,
  work,
  fill,
}: WithTheme & {
  /** The cells between its two margins. */
  readonly inside: number;
  readonly pad: number;
  readonly keys: string;
  readonly work: WorkNow | undefined;
  readonly fill: string | undefined;
}) {
  const free = inside - cellWidth(keys);
  const words = work?.forms.find((form) => cellWidth(form) <= free - 2);
  return (
    <Box
      paddingX={pad}
      width={inside + 2 * pad}
      {...(fill === undefined ? {} : { backgroundColor: fill })}
    >
      <Text color={theme.muted} wrap="truncate-end">
        {keys}
        {work === undefined || words === undefined ? null : (
          <Text color={theme[work.tone]}>
            {" ".repeat(free - cellWidth(words))}
            {words}
          </Text>
        )}
      </Text>
    </Box>
  );
}
