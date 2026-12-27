/**
 * What happens now: `◆ Running npm test · 12s · Esc stops`. The star stands in the margin, where the names are, and before the words where
 * there is no margin. It is the one thing that moves while something runs: it flows from ice over the accent to violet and back in 1.8
 * seconds. Only its cell is drawn again.
 */
import { useEffect, useReducer } from "react";
import { Box, Text } from "ink";
import { cellWidth } from "../../../cell-width.js";
import { subscribeMotion, type MotionLevel } from "../../motion.js";
import { rolesOf, type Roles } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { BEFORE_SURFACE, OMEGA_STAR } from "./InMargin.js";
import { usePlace } from "./place.js";
import { toneColour, WordRun, type Tone, type Wording } from "./Words.js";

export interface LiveRowProps extends WithTheme {
  readonly columns?: number | undefined;
  readonly words: Wording;
  /** How long it takes and which key stops it: quieter, behind the words. */
  readonly end?: string;
  readonly tone?: Tone;
  /** Without a star: it is the person's turn. */
  readonly rests?: boolean;
  readonly motion: MotionLevel;
  /** Other signs than the star (`/indicator`). */
  readonly signs?: readonly string[] | undefined;
}

/** The sign and one free cell. */
const STAR_CELLS = 2;

export function LiveRow({
  theme,
  columns,
  words,
  end = "",
  tone = "bright",
  rests = false,
  motion,
  signs,
}: LiveRowProps) {
  const { left, pad, room, hangs, on } = usePlace(columns);
  const inMargin = hangs && !rests;
  // Where no column is free before the words the star takes its own.
  const free = inMargin || rests ? 0 : Math.min(STAR_CELLS, pad);
  return (
    <Box flexDirection="column" flexShrink={0}>
      {inMargin ? (
        <Box position="absolute" marginLeft={left - BEFORE_SURFACE - 1} width={1}>
          <Text wrap="truncate-end">
            <LiveStar theme={theme} motion={motion} signs={signs} cells={1} />
          </Text>
        </Box>
      ) : null}
      <Box marginLeft={left + pad - free} width={room + free}>
        <Text wrap="truncate-end">
          {inMargin || rests ? null : (
            <LiveStar theme={theme} motion={motion} signs={signs} cells={STAR_CELLS} />
          )}
          <WordRun theme={theme} words={words} tone={tone} bold on={on} />
          <WordRun theme={theme} words={[{ text: end, tone: "dim" }]} on={on} />
        </Text>
      </Box>
    </Box>
  );
}

const STEP_MS = 150;
/** Twelve steps are a round of 1.8 seconds. */
const ROUND = 12;

/** One star, one cell. Where nothing may move it stands still in the accent. */
export function LiveStar({
  theme,
  motion,
  signs,
  cells = 2,
}: WithTheme & {
  readonly motion: MotionLevel;
  readonly signs?: readonly string[] | undefined;
  readonly cells?: number;
}) {
  const [at, next] = useReducer((step: number) => step + 1, 0);
  useEffect(() => subscribeMotion({ level: motion, baseMs: STEP_MS, onTick: next }), [motion]);
  const isStill = motion === "off";
  const sign =
    isStill || signs === undefined ? OMEGA_STAR : (signs[at % signs.length] ?? OMEGA_STAR);
  return (
    <Text
      color={
        isStill
          ? toneColour(theme, "accent", undefined)
          : flowing(rolesOf(theme), (at % ROUND) / ROUND)
      }
      bold
    >
      {sign + " ".repeat(Math.max(0, cells - cellWidth(sign)))}
    </Text>
  );
}

/** Ice, accent, violet, accent, ice: a colour between two of the palette's own, or the nearer one where the terminal has only names. */
function flowing(roles: Roles, share: number): string {
  const stops = [roles.star, roles.accent, roles.violet, roles.accent, roles.star];
  const at = share * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(at));
  const [from, to] = [stops[index]!, stops[index + 1]!];
  const part = at - index;
  const isValue = /^#[\da-f]{6}$/iu;
  if (!isValue.test(from) || !isValue.test(to)) return part < 0.5 ? from : to;
  const channel = (colour: string, place: number): number =>
    Number.parseInt(colour.slice(place, place + 2), 16);
  return `#${[1, 3, 5]
    .map((place) =>
      Math.round(channel(from, place) + (channel(to, place) - channel(from, place)) * part)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}
