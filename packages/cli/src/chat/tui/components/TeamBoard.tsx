/** The team board on the screen: prints the rows that `team-draw.ts` makes and hands keys and clicks to `team-keys.ts`. */
import { Box, Text, useInput } from "ink";
import { useContext, useEffect, useReducer, useRef } from "react";
import type { WithTheme } from "../types.js";
import { DEFAULT_MOTION_LEVEL, subscribeMotion, type MotionLevel } from "../motion.js";
import {
  backOnPage,
  clickJobPage,
  clickWay,
  drawJobPage,
  isPageOnTop,
  pressJobPage,
  wayBeyond,
  wheelJobPage,
  type PageFrame,
  type PageScreen,
} from "../job-page.js";
import { parseMouseEvent } from "../mouse.js";
import { insideMargins } from "../page.js";
import { KeepsPaste, usePickerInput } from "../picker-input.js";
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
import type { TeamBoardHandle, TeamPlace } from "../use-team-board.js";
import {
  clickTeam,
  pressTeam,
  wheelTeam,
  type TeamEffect,
  type TeamKey,
  type TeamPress,
} from "../team-keys.js";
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

const CLOSES: ReadonlySet<TeamEffect["kind"]> = new Set(["close", "question", "again", "task"]);
/** A little less than the second after which everything is drawn anew. */
const SAME_FOR_MS = 900;

export function TeamBoard({
  theme,
  board,
  view,
  columns,
  rows,
  height,
  top = 0,
  model,
  others,
  elsewhere,
  part,
  controls,
  motion = DEFAULT_MOTION_LEVEL,
  onEffect,
}: TeamBoardProps) {
  const [, draw] = useReducer((drawn: number) => drawn + 1, 0);
  const keepsPaste = useContext(KeepsPaste);
  const high = Math.max(4, height ?? rows - 1);
  /** The page of a job, or what was opened from it; undefined while the board has none. */
  const page = (now = Date.now()): PageScreen | undefined => {
    const { current: { page: open }, jobs } = view;
    return open === undefined || jobs === undefined
      ? undefined
      : {
          view: { ...view.current, page: open },
          jobs,
          columns,
          rows,
          height: high,
          now,
          model,
          controls: controls(),
          takesWords: keepsPaste !== undefined,
        };
  };
  const boardOf = ({ view: { page: open }, jobs }: PageScreen): TeamBoardModel | undefined =>
    open.at.is === "everything" ? undefined : jobs.board(open.at.of);
  const screen = (paper = page()): TeamScreen => ({
    board: (paper === undefined ? undefined : boardOf(paper)) ?? board,
    part: part(),
    view: view.current,
    ...(paper === undefined ? {} : { way: wayBeyond(paper.view, paper) }),
    columns,
    rows,
    height,
    now: Date.now(),
    others,
    elsewhere: elsewhere(),
    controls: controls(),
    ...(model !== undefined ? { model } : {}),
  });
  const works = board.endedAt === undefined || view.jobs?.now().jobs.some(({ endedAt }) => endedAt === undefined) === true;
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

  /** The page as it was drawn last, and what it was drawn from. */
  const last = useRef<{ readonly stamp: readonly unknown[]; readonly at: number; readonly frame: PageFrame }>(undefined);
  const drawPage = (paper: PageScreen): PageFrame => {
    // Who needs you, who failed and what has ended is seen at once; all other numbers and words change together, once a second.
    const { numbers } = paper.jobs.now().sum;
    const stamp = [
      view.current,
      numbers.needsYou,
      paper.jobs.omegaAsks(),
      numbers.failed,
      numbers.all === numbers.done + numbers.failed + numbers.stopped,
      columns,
      rows,
      high,
      paper.controls,
    ];
    const known = last.current;
    if (
      known !== undefined &&
      paper.now - known.at < SAME_FOR_MS &&
      paper.now >= known.at &&
      known.stamp.every((one, index) => one === stamp[index])
    )
      return known.frame;
    const frame = drawJobPage(paper);
    const { page: open } = view.current;
    if (open !== undefined && open.marked === undefined && frame.marked !== undefined) {
      // From now on the mark stays where it is, whoever comes above it.
      view.current = { ...view.current, page: { ...open, marked: frame.marked } };
      stamp[0] = view.current;
    }
    last.current = { stamp, at: paper.now, frame };
    return frame;
  };

  const take = ({ view: next, effect }: TeamPress): "closed" | undefined => {
    const before = view.current.page?.at;
    view.current = backOnPage(next);
    draw();
    if (effect === undefined) {
      if (view.current.page?.at !== before) onEffect({ kind: "page" });
      return undefined;
    }
    // The words stand in the message box once the page is closed.
    if (effect.kind === "again") keepsPaste?.(effect.text);
    onEffect(effect);
    return CLOSES.has(effect.kind) ? "closed" : undefined;
  };
  const press = (ch: string, key: TeamKey): TeamPress => {
    const paper = page();
    if (paper === undefined) return pressTeam(screen(), ch, key);
    if (isPageOnTop(view.current) && view.current.input === undefined) return pressJobPage(paper, ch, key);
    // On what was opened from a page no letter is a key, but where one writes or answers.
    const isAsked = view.current.input !== undefined || view.current.question !== undefined;
    const isLetter = ch !== "" && key.ctrl !== true && key.escape !== true && key.return !== true;
    return isLetter && !isAsked && ch !== "c" ? { view: view.current } : pressTeam(screen(paper), ch, key);
  };
  const click = (at: { readonly row: number; readonly col: number }): TeamPress => {
    const paper = page();
    if (paper === undefined) return clickTeam(screen(), at);
    if (isPageOnTop(view.current)) return clickJobPage(paper, drawPage(paper), at);
    const inside = screen(paper);
    if (view.current.question !== undefined || view.current.input !== undefined) return { view: view.current };
    const { way } = drawTeam(inside);
    return (way === undefined ? undefined : clickWay(paper, way, at)) ?? clickTeam(inside, at);
  };
  const wheel = (by: 1 | -1): TeamPress => {
    const paper = page();
    return paper !== undefined && isPageOnTop(view.current)
      ? wheelJobPage(paper, by)
      : wheelTeam(screen(paper), by);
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
              ? click({ row: mouse.row - top, col: mouse.col })
              : { view: view.current }
            : wheel(mouse.kind === "wheel-up" ? -1 : 1),
        );
        return undefined;
      }
      if (readSpent.current && !key.escape) return "drop";
      // No row has an Alt key: an arrow with Alt is an Esc and the arrow after it, that came in one read. The Esc counts.
      if (key.meta && !key.escape && (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow))
        key = { ...key, meta: false, upArrow: false, downArrow: false, leftArrow: false, rightArrow: false, escape: true };
      if (key.escape) {
        readSpent.current = true;
        queueMicrotask(() => {
          readSpent.current = false;
        });
      }
      const typing = view.current.input !== undefined;
      if (typing) return take(press(ch, key));
      // A pasted text is for no key of the board, and neither is a word: only letters that come alone are.
      const letters = Array.from(ch);
      if (pasted) {
        take({ view: { ...view.current, notice: "Your paste is kept for your message." } });
        return "for-message";
      }
      if (view.current.page !== undefined && isPageOnTop(view.current)) return take(press(ch, key));
      if (letters.length > 3) return "drop";
      if (letters.length < 2) return take(press(ch, key));
      for (const letter of letters) if (take(press(letter, {})) === "closed") return "closed";
      return undefined;
    },
    { breaksAreText: () => view.current.input !== undefined },
  );

  const paper = page();
  const { rows: drawn, looks } =
    paper !== undefined && isPageOnTop(view.current) ? drawPage(paper) : drawTeam(screen(paper));
  return (
    <Box flexDirection="column" height={high} overflow="hidden">
      {looks === undefined ? (
        drawn.map((row, index) => <TeamRowText key={index} theme={theme} row={row} />)
      ) : (
        <LaidRows theme={theme} columns={columns} rows={drawn} looks={looks} hasKeys />
      )}
    </Box>
  );
}
