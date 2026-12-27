/** The team in the chat, and the door to its board, which is loaded when the first agent begins (`TeamBoardScreen.tsx`). */
import { Box, Text, useInput } from "ink";
import { useEffect, useReducer } from "react";
import type { WithTheme } from "../types.js";
import { DEFAULT_MOTION_LEVEL, subscribeMotion, type MotionLevel } from "../motion.js";
import { insideMargins } from "../page.js";
import { laterScreen } from "../later-screen.js";
import type { Row, Tone } from "../team-cells.js";
import {
  openElsewhere,
  openHelpers,
  stopRow,
  teamAbove,
  teamBlock,
  teamChatRow,
  type TeamWait,
} from "../team-draw.js";
import type { TeamBoardHandle, TeamPlace } from "../use-team-board.js";
import type { TeamEffect } from "../team-keys.js";
import type { TeamBoardModel } from "../team-rows.js";
import { LaidRows } from "./surface/LaidRows.js";

export interface TeamBoardProps extends WithTheme {
  readonly board: TeamBoardModel;
  /** Outlives this component. */
  readonly view: Pick<TeamPlace, "current"> & Partial<TeamPlace>;
  /** Of the window. */
  readonly columns: number;
  readonly rows: number;
  /** The rows of the board when it does not have the whole window: it is always as high as this, and the message box stands below it. */
  readonly height?: number;
  /** Rows of the window above it. */
  readonly top?: number;
  readonly model?: string;
  readonly others: number;
  /** Helpers of other teams that work now. */
  readonly elsewhere: () => number;
  /** How much of its file is read, while that goes on. */
  readonly part: () => number | undefined;
  readonly controls: () => boolean;
  readonly motion?: MotionLevel;
  readonly onEffect: (effect: TeamEffect) => void;
}

function colorOf(theme: WithTheme["theme"], tone: Tone | undefined): string {
  switch (tone) {
    case "title":
      return theme.accent;
    case "soft":
      return theme.muted;
    case "need":
    case "held":
      return theme.warn;
    case "bad":
      return theme.danger;
    case "good":
      return theme.success;
    case "line":
      return theme.border;
    default:
      return theme.text;
  }
}

export function TeamRowText({ theme, row }: WithTheme & { readonly row: Row }) {
  // An empty row still takes its place.
  if (row.length === 0) return <Text> </Text>;
  return (
    <Text wrap="truncate-end">
      {row.map((piece, index) => (
        <Text key={index} color={colorOf(theme, piece.tone)} bold={piece.bold === true}>
          {piece.text}
        </Text>
      ))}
    </Text>
  );
}

/**
 * The team in the chat, from its first helper to the next message: a table that says who does what. Where the window has no room for it,
 * while something covers the chat, and once Omega has answered with what they found, one row says it.
 */
export function TeamChatLine({
  theme,
  team,
  columns,
  motion = DEFAULT_MOTION_LEVEL,
  wait,
  above,
  door,
  saidAbove,
  rows,
  isCovered,
}: WithTheme & {
  readonly team: TeamBoardHandle;
  readonly columns: number;
  readonly motion?: MotionLevel;
  readonly wait?: TeamWait;
  /** Rows of the team that stand above the input all the time; 0 for the one row only. */
  readonly above?: number;
  /** What opens the board: `Ctrl+O` or `/team`. */
  readonly door: string;
  /** The rows above the input say all this already. */
  readonly saidAbove: boolean;
  /** Of the window. */
  readonly rows: number;
  /** A list or a question stands in the chat, or it is read aloud: no table then. */
  readonly isCovered: boolean;
}) {
  const [, draw] = useReducer((drawn: number) => drawn + 1, 0);
  const { boards } = team;
  const board = boards.inRow;
  const works = boards.running !== undefined;
  useEffect(
    () =>
      subscribeMotion({
        level: motion,
        baseMs: 1000,
        essential: true,
        active: works,
        onTick: draw,
      }),
    [motion, works],
  );
  const asks = team.stopAsked();
  useInput(
    (_, key) => {
      if (!key.escape) team.dropStop();
    },
    { isActive: asks },
  );
  const whole = works && above !== undefined && above > 0;
  if (board === undefined || !board.exists) return null;
  const now = Date.now();
  // What came after the answer is not in it: these rows stay until the next message.
  const isOver =
    board.endedAt === undefined
      ? team.hasAnswered() && openHelpers(board) === 0
      : !board.answeredBefore;
  const table = isCovered || whole || isOver ? [] : teamBlock(board, now, { columns, rows }, door);
  // Words on the page, between the same edges as everything else in the chat.
  const beside = (row: Row) => <LaidRows theme={theme} columns={columns} rows={[row]} looks={[{ kind: "beside" }]} />;
  const room = insideMargins(columns);
  if (table.length > 0)
    return (
      <Box marginTop={1} flexDirection="column">
        <LaidRows theme={theme} columns={columns} rows={table.map(({ row }) => row)} looks={table.map(({ look }) => look)} />
        {asks && !saidAbove ? <Box marginTop={1}>{beside(stopRow(board, room))}</Box> : null}
      </Box>
    );
  if (saidAbove && !whole) return null;
  if (asks)
    return (
      <Box marginTop={1}>
        {beside(stopRow(board, room))}
      </Box>
    );
  return (
    <Box marginTop={1} flexDirection="column">
      {whole
        ? teamAbove(board, now, columns, above).map((row, index) => (
            <TeamRowText key={index} theme={theme} row={row} />
          ))
        : null}
      {beside(
        teamChatRow(
          board,
          {
            said: works ? boards.sentence(board, now) : undefined,
            others: openElsewhere(boards.boards, board),
            wait,
            isOver,
          },
          now,
          room,
          door,
        ),
      )}
    </Box>
  );
}

const teamPages = laterScreen(() =>
  import("./TeamBoardScreen.js").then(({ TeamBoardScreen }) => TeamBoardScreen),
);
export const loadTeamPages = (): void => void teamPages.load();

/** The pages of the jobs, and the board below them. It has its height from the first picture on, so nothing below it moves. */
export function TeamBoard(props: TeamBoardProps) {
  const { rows, height } = props;
  return (
    <Box flexDirection="column" height={Math.max(4, height ?? rows - 1)} overflow="hidden">
      <teamPages.Screen {...props} />
    </Box>
  );
}
