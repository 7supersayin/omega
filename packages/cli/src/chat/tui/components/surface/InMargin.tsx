/**
 * The margin at the left says who: "You" beside the person's words, beside the message box and beside the marked answer of a question;
 * "◆ Omega" beside the first thing that Omega does or says; the star alone beside what happens now, and in amber beside a question. All of
 * them end two columns before the surfaces, and none takes a row. A window that has no such margin shows none of them here: there the
 * name stands before or above the words, and the star before them.
 */
import { Box, Text } from "ink";
import { createContext, type ReactNode } from "react";
import { cellWidth, cutToCells } from "../../../cell-width.js";
import { surfaceEdge } from "../../page.js";
import type { WithTheme } from "../../types.js";
import { usePlace } from "./place.js";
import { toneColour, type Tone } from "./Words.js";

export const OMEGA_STAR = "◆";
export const YOU = "You";

/** Inside the answers of a question: "You" stands beside the marked one, and nowhere while none is marked (MarkedRow.tsx). */
export const InAnswers = createContext(false);

/** Free between the margin and the surfaces. */
export const BEFORE_SURFACE = 2;
/** What the names may take at most, the star of Omega with them. */
const MOST = 8;

export interface InMarginProps extends WithTheme {
  readonly columns?: number | undefined;
  /** A name, the star, or both: `◆ Omega`. */
  readonly words: string;
  readonly tone: Tone;
  /** The rows before the first words of what it stands beside: 1 where that begins with the edge of a surface. */
  readonly wordsAt?: number;
  /** What it stands beside. */
  readonly children?: ReactNode;
}

export function InMargin({ theme, columns, words, tone, wordsAt = 0, children }: InMarginProps) {
  const place = usePlace(columns);
  if (!place.hangs || words === "") return <>{children}</>;
  // A margin that is too small for a whole name has its star, and nothing where that is beside the live row.
  const free = Math.min(MOST, Math.max(1, surfaceEdge(place.columns) - BEFORE_SURFACE));
  const fits = cellWidth(words) <= free;
  const shown = fits || free === MOST ? cutToCells(words, free) : words.startsWith(OMEGA_STAR) ? OMEGA_STAR : "";
  const cells = cellWidth(shown);
  if (cells === 0) return <>{children}</>;
  return (
    <Box flexDirection="column" flexShrink={0}>
      {/* It lies beside the words, so it takes no row. It says its own width: the layout knows none for what lies outside of its parent. */}
      <Box
        position="absolute"
        marginLeft={place.left - BEFORE_SURFACE - cells}
        marginTop={wordsAt}
        width={cells}
      >
        {/* The margin is the page: without this a text takes the fill of the surface that it belongs to. */}
        <Text
          wrap="truncate-end"
          bold
          color={toneColour(theme, tone, undefined)}
          backgroundColor=""
        >
          {shown}
        </Text>
      </Box>
      {children}
    </Box>
  );
}
