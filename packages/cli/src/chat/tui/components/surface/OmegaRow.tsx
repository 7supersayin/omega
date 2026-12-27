/**
 * `◆ Omega`: from here on Omega speaks, until the next block of the person. It stands once in a turn: in a wide window in the margin, beside
 * the first thing that Omega shows, in a narrower one above it. It has no time beside it. The star here is still, and it comes when the turn
 * is finished: while Omega works the star is beside the live row and nowhere else.
 */
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { namesHang } from "../../page.js";
import type { WithTheme } from "../../types.js";
import { InMargin, OMEGA_STAR } from "./InMargin.js";
import { usePlace } from "./place.js";
import { Row } from "./Row.js";
import type { Tone } from "./Words.js";

export interface OmegaRowProps extends WithTheme {
  readonly columns?: number | undefined;
  /** Another one who speaks: a member of the team. */
  readonly name?: string;
  readonly tone?: Tone;
  readonly hasStar?: boolean;
}

/** The name in a row of its own. */
export function OmegaRow({
  theme,
  columns,
  name = "Omega",
  tone = "accent",
  hasStar = true,
}: OmegaRowProps) {
  return (
    <Row
      theme={theme}
      columns={columns}
      {...(hasStar ? { sign: { text: OMEGA_STAR, tone, bold: true } } : {})}
      pieces={[{ at: 0, words: name, tone, bold: true }]}
    />
  );
}

/** The rows that {@link OmegaPart} adds to what stands in it. */
export const omegaRows = (columns: number, isApart: boolean): number =>
  namesHang(columns) ? 0 : isApart ? 2 : 1;

/** What Omega does and says in one turn, or its first piece, with the name beside or above it. */
export function OmegaPart({
  isApart = false,
  wordsAt = 0,
  children,
  ...row
}: OmegaRowProps & {
  /** It begins with a surface: an empty row below the name, where the name has a row of its own. */
  readonly isApart?: boolean;
  /** The rows before the first words in it: 1 where it begins with the edge of a surface. */
  readonly wordsAt?: number;
  readonly children?: ReactNode;
}) {
  const place = usePlace(row.columns);
  const { theme, name = "Omega", tone = "accent", hasStar = true } = row;
  if (place.hangs)
    return (
      <InMargin
        theme={theme}
        columns={row.columns}
        words={hasStar ? `${OMEGA_STAR} ${name}` : name}
        tone={tone}
        wordsAt={wordsAt}
      >
        {children}
      </InMargin>
    );
  return (
    <Box flexDirection="column" flexShrink={0}>
      <OmegaRow {...row} />
      {isApart ? <Text> </Text> : null}
      {children}
    </Box>
  );
}
