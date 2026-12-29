/**
 * The rows above the message box while a sign-in waits in the browser: whose turn it is, for how long, how to stop it, and what helps when
 * no page came. The message box below stays free.
 */
import { Box, Text } from "ink";
import { useEffect, useState } from "react";
import { DEFAULT_MOTION_LEVEL, type MotionLevel, subscribeMotion } from "../motion.js";
import type { PendingLoginView } from "../pending-login.js";
import { formatTurnDuration } from "../turn-summary.js";
import { insideMargins } from "../page.js";
import type { WithTheme } from "../types.js";

export interface SignInWaitProps extends WithTheme {
  readonly view: PendingLoginView;
  /** Whether a browser opened here; undefined while there is no link that could be copied. */
  readonly isOpened?: boolean | undefined;
  /** Nobody can be reached: when it tries again by itself. */
  readonly nextTryAt?: number | undefined;
  /** What became of the last thing that was asked for in the list under Down. */
  readonly note?: string | undefined;
  /** Vim mode keeps Esc for the message box. */
  readonly escStops: boolean;
  readonly columns: number;
  readonly motion?: MotionLevel;
  readonly now?: () => number;
}

export function SignInWait({
  theme,
  view,
  isOpened,
  nextTryAt,
  note,
  escStops,
  columns,
  motion = DEFAULT_MOTION_LEVEL,
  now = Date.now,
}: SignInWaitProps) {
  const [at, setAt] = useState(now);
  useEffect(
    () =>
      subscribeMotion({
        level: motion,
        baseMs: 1_000,
        essential: true,
        onTick: () => setAt(now()),
      }),
    [motion, now],
  );
  const width = insideMargins(columns);
  /** The first one that fits. */
  const fitting = (...forms: readonly string[]): string =>
    forms.find((form) => form.length <= width) ?? forms.at(-1)!;
  const stops = escStops ? "Esc stops" : "/login cancel stops";
  const waited = formatTurnDuration(Math.max(0, at - view.startedAtMs));
  const why = isOpened === true ? "No page?" : "No browser opened here.";
  const help = fitting(
    `${why} Down: copy the link, or sign in with a code.`,
    "No page? Down: copy the link, or use a code.",
    "No page? Press Down.",
  );
  if (nextTryAt !== undefined) {
    const left = Math.max(0, Math.ceil((nextTryAt - at) / 1_000));
    return (
      <Text color={theme.warn} wrap="truncate-end">
        {`No connection to ${view.label} · ${left > 0 ? `next try in ${left}s` : "trying again"} · ${stops}`}
      </Text>
    );
  }
  return (
    <Box flexDirection="column">
      <Text color={theme.warn} wrap="truncate-end">
        {fitting(
          `Your turn: sign in to ${view.label} in the browser · ${waited} · ${stops}`,
          `Sign in to ${view.label} in the browser · ${waited} · ${stops}`,
          `Sign in to ${view.label} in the browser · ${stops}`,
          `Sign in to ${view.label} · ${stops}`,
        )}
      </Text>
      {isOpened === undefined ? null : (
        <Text color={theme.dim} wrap="truncate-end">
          {note === undefined ? help : `${note} Down: more ways.`}
        </Text>
      )}
    </Box>
  );
}
