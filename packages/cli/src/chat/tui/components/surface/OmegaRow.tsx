/**
 * `◆ Omega`: from here on Omega speaks, until the next block of the person. It stands once in a turn: in a wide window in the margin, beside
 * the first thing that Omega shows, in a narrower one only its star, and above it where not even that has a column. It has no time beside it. The star here is still, and it comes when the turn
 * is finished: while Omega works the star is beside the live row and nowhere else.
 */
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { namesHang, surfacePad } from "../../page.js";
import type { LineRow } from "../../drawn-text.js";
import type { WithTheme } from "../../types.js";
import { InMargin, OMEGA_STAR } from "./InMargin.js";
import { usePlace } from "./place.js";
import { Row } from "./Row.js";
import { toneColour, type Tone } from "./Words.js";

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

/** The star stands beside the words and is none of them: who marks the first line of an answer gets the line. */
const NOT_COPIED: LineRow = { notCopied: true };
/** The star has a free column before the words from this pad on; in a narrower window the name keeps a row of its own. */
const STAR_BEFORE = 2;

/** The rows that {@link OmegaPart} adds to what stands in it: none where the name or its star stands beside the first one. */
export const omegaRows = (columns: number, _isApart = false): number =>
  namesHang(columns) || surfacePad(columns) >= STAR_BEFORE ? 0 : 1;

/** What Omega does and says in one turn, or its first piece, with the name beside or above it. */
export function OmegaPart({
  isApart: _isApart = false,
  wordsAt = 0,
  children,
  ...row
}: OmegaRowProps & {
  /** It begins with a surface. The name takes no empty row for that any more; callers still say it. */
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
  // In an ordinary window the star alone stands before the first row, in the free columns there: whose words these are takes no row.
  if (place.pad >= STAR_BEFORE)
    return (
      <Box flexDirection="column" flexShrink={0}>
        {hasStar ? (
          <Box
            position="absolute"
            marginLeft={place.left + place.pad - STAR_BEFORE}
            marginTop={wordsAt}
            width={1}
            {...NOT_COPIED}
          >
            <Text wrap="truncate-end" bold color={toneColour(theme, tone, undefined)} backgroundColor="">
              {OMEGA_STAR}
            </Text>
          </Box>
        ) : null}
        {children}
      </Box>
    );
  return (
    <Box flexDirection="column" flexShrink={0}>
      <OmegaRow {...row} />
      {children}
    </Box>
  );
}
