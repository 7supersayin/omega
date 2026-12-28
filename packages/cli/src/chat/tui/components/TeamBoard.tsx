/** The team board on the screen: prints the rows that `team-draw.ts` makes and hands keys and clicks to `team-keys.ts`. */
import { Box, Text, useInput } from "ink";
import { useEffect, useReducer, useRef } from "react";
import type { WithTheme } from "../types.js";
import { DEFAULT_MOTION_LEVEL, subscribeMotion, type MotionLevel } from "../motion.js";
import { parseMouseEvent } from "../mouse.js";
import { insideMargins } from "../page.js";
import { usePickerInput } from "../picker-input.js";
import type { Row, Tone } from "../team-cells.js";
import {
  drawTeam,
  openElsewhere,
  openHelpers,
  stopRow,
  teamAbove,
  teamBlock,
  teamChatRow,
  type TeamScreen,
  type TeamView,
  type TeamWait,
} from "../team-draw.js";
import type { TeamBoardHandle } from "../use-team-board.js";
import { clickTeam, pressTeam, wheelTeam, type TeamEffect, type TeamPress } from "../team-keys.js";
import type { TeamBoardModel } from "../team-rows.js";
import { LaidRows } from "./surface/LaidRows.js";

export interface TeamBoardProps extends WithTheme {
  readonly board: TeamBoardModel;
  /** Outlives this component. */
  readonly view: { current: TeamView };
  readonly columns: number;
  readonly rows: number;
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

export function TeamBoard({
  theme,
  board,
  view,
  columns,
  rows,
  model,
  others,
  elsewhere,
  part,
  controls,
  motion = DEFAULT_MOTION_LEVEL,
  onEffect,
}: TeamBoardProps) {
  const [, draw] = useReducer((drawn: number) => drawn + 1, 0);
  const screen = (): TeamScreen => ({
    board,
    part: part(),
    view: view.current,
    columns,
    rows,
    now: Date.now(),
    others,
    elsewhere: elsewhere(),
    controls: controls(),
    ...(model !== undefined ? { model } : {}),
  });
  const works = board.endedAt === undefined;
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

  const take = ({ view: next, effect }: TeamPress): "closed" | undefined => {
    view.current = next;
    draw();
    if (effect === undefined) return undefined;
    onEffect(effect);
    return effect.kind === "close" || effect.kind === "question" ? "closed" : undefined;
  };
  /** True for the rest of a read in which something was typed behind an Esc: it was meant for what the Esc closed. */
  const readSpent = useRef(false);
  usePickerInput(
    (ch, key, pasted) => {
      const mouse = parseMouseEvent(ch);
      if (mouse !== undefined) {
        take(
          mouse.kind === "click"
            ? mouse.button === "left"
              ? clickTeam(screen(), mouse)
              : { view: view.current }
            : wheelTeam(screen(), mouse.kind === "wheel-up" ? -1 : 1),
        );
        return undefined;
      }
      if (readSpent.current && !key.escape) return "drop";
      if (key.escape) {
        readSpent.current = true;
        queueMicrotask(() => {
          readSpent.current = false;
        });
      }
      const typing = view.current.input !== undefined;
      if (typing) return take(pressTeam(screen(), ch, key));
      // A pasted text is for no key of the board, and neither is a word: only letters that come alone are.
      const letters = Array.from(ch);
      if (pasted) {
        take({ view: { ...view.current, notice: "Your paste is kept for your message." } });
        return "for-message";
      }
      if (letters.length > 3) return "drop";
      if (letters.length < 2) return take(pressTeam(screen(), ch, key));
      for (const letter of letters)
        if (take(pressTeam(screen(), letter, {})) === "closed") return "closed";
      return undefined;
    },
    { breaksAreText: () => view.current.input !== undefined },
  );

  const { rows: drawn, looks } = drawTeam(screen());
  return (
    <Box flexDirection="column" height={Math.max(4, rows - 1)} overflow="hidden">
      {looks === undefined ? (
        drawn.map((row, index) => <TeamRowText key={index} theme={theme} row={row} />)
      ) : (
        <LaidRows theme={theme} columns={columns} rows={drawn} looks={looks} hasKeys />
      )}
    </Box>
  );
}
