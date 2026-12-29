/**
 * What the chat says of its agents all the time (pure): whether some work, what stands above the message box, the question of the first Esc.
 * The board and its pages are drawn elsewhere (`team-draw.ts`, `job-page.ts`) and are not a part of the start of the chat.
 */
import { numbersOf, paceWords, whyFewer, wishWords } from "../swarm-numbers.js";
import { cells, fit, fitRow, type Row } from "./team-cells.js";
import { countsOf } from "./team-table.js";
import { teamRow } from "./error-safety.js";
import type { TeamInRun } from "./run-state.js";
import { type TeamMessage } from "./team-feed.js";
import { countWords } from "./team-list.js";
import {
  goesOnAlone,
  hasBegun,
  longWaitOfAll,
  stateOf,
  timeOfHelper,
  waitWords,
  type TeamBoardModel,
  type TeamCounts,
  type TeamHelper,
} from "./team-rows.js";
import { AGENT, countOf, doingNow, plainNumber, teamClock } from "./team-words.js";
import type { TeamView } from "./team-draw.js";

export const FIRST_VIEW: TeamView = {
  shows: "team",
  half: "team",
  chosen: "",
  open: new Set(),
  sort: "who works for whom",
  filter: undefined,
  search: "",
  wide: false,
  all: false,
  keysShown: false,
  seen: 0,
};

export const SMALL_COLUMNS = 60;

/** With more helpers than this the messages show what matters, and tasks and plain results are a number. */
export const LARGE_TEAM = 12;

/** All tasks of the team, once it is known that some have not begun: `212 done` alone sounds like nearly everything. */
export function tasksOf(
  { toBegin }: TeamBoardModel,
  { all, notBegun }: TeamCounts,
): number | undefined {
  return toBegin + notBegun === 0 ? undefined : all + toBegin;
}

/**
 * The numbers of the whole team. What was never begun is said, or a team that was cut off looks nearly finished; where not
 * all of them fit it stands right behind the done ones.
 */
export function standing(
  board: TeamBoardModel,
  counts: TeamCounts,
  soFar: boolean,
  narrow = false,
): readonly string[] {
  const { toBegin } = board;
  const rest = notBegunOf(board, counts);
  const words = countWords({ ...counts, notBegun: rest }, soFar, tasksOf(board, counts));
  if (narrow && rest > 0) words.splice(counts.needsYou > 0 ? 2 : 1, 0, ...words.splice(-1));
  return board.endedAt !== undefined || toBegin === 0
    ? words
    : [...words, `${plainNumber(toBegin)} to come`];
}

/** Tasks that nobody began and nobody will: those nobody had, once the team has ended, and those that were stopped before their turn. */
export function notBegunOf({ toBegin, endedAt }: TeamBoardModel, { notBegun }: TeamCounts): number {
  return endedAt === undefined ? notBegun : notBegun + toBegin;
}

/** Its message is over, or it never had one, and background tasks still work. */
export function goesOn(board: TeamBoardModel): boolean {
  return board.over !== undefined && board.endedAt === undefined;
}

/** It worked, or was to, and there is no result of it. */
export function gaveNothing({ end }: TeamHelper): boolean {
  return end !== "done" && end !== "unconfirmed" && end !== "could not" && end !== "not begun";
}

/** Helpers that have not ended; `of the message` leaves out those that work in the background and outlive it. */
export function openHelpers(
  board: TeamBoardModel,
  which: "all" | "of the message" = "all",
): number {
  let open = 0;
  for (const helper of board.current())
    if (helper.end === undefined && (which === "all" || !goesOnAlone(helper))) open += 1;
  return open;
}

/** Helpers that work now on other boards than this one. */
export function openElsewhere(boards: readonly TeamBoardModel[], board: TeamBoardModel): number {
  return boards
    .filter((one) => one !== board && one.endedAt === undefined)
    .reduce((sum, one) => sum + openHelpers(one), 0);
}

/** Whether `helper` is a background task itself, not one of the helpers it put to work. */
export function isBackgroundTask(helper: TeamHelper): boolean {
  return helper.lane !== undefined && helper.lane === helper.memberId;
}

/** What the first Esc in the chat asks while helpers work. */
export function stopRow(board: TeamBoardModel, columns: number): Row {
  const open = openHelpers(board, "of the message");
  const them = open === 1 ? "It" : "They";
  const long = `${stopQuestion(open)} ${them} cannot go on afterwards. Esc again stops ${open === 1 ? "it" : "them"}, any other key goes on`;
  return fitRow(
    [
      {
        text:
          cells(long) <= columns ? long : `${stopQuestion(open)} Esc again: yes, any other key: no`,
        tone: "need",
        bold: true,
      },
    ],
    columns,
    false,
  );
}

export function stopQuestion(open: number): string {
  return open === 1 ? "Stop the agent?" : `Stop all ${plainNumber(open)} agents?`;
}

/** Requests that the provider sent back and that are sent again. */
export interface TeamWait {
  readonly calls: number;
  readonly reason: string;
  readonly nextAtMs: number;
}

/** Of the helpers that ask the person, the one that has waited longest. */
export function firstToAsk(board: TeamBoardModel): TeamHelper | undefined {
  return [...board.current()]
    .filter((helper) => stateOf(helper) === "needs you")
    .sort((a, b) => (a.needs?.at ?? 0) - (b.needs?.at ?? 0))[0];
}

/** So many of them stand in the chat by name; the others are one sentence. */
export const BLOCK_ROWS = 5;

/** How many rows of the chat may name them in a window of this size; 0 where one row has to do for all. */
export function memberRoom({
  columns,
  rows,
}: {
  readonly columns: number;
  readonly rows: number;
}): number {
  const most = columns < SMALL_COLUMNS ? 0 : Math.min(BLOCK_ROWS + 1, rows - 18);
  return most < 2 ? 0 : most;
}

/** What the chat says of a team, beside other things it knows. */
export interface TeamNews {
  /** The newest thing one of them said. */
  readonly said?: TeamMessage | undefined;
  readonly wait?: TeamWait | undefined;
  /** Helpers of other teams of this chat that work too. */
  readonly others?: number;
  /** The answer stands there and nobody works any more; that the message is over is told a moment later. */
  readonly isOver?: boolean;
}

/** The same words as one of the rows above the input while Omega works (run-block.ts): how long it takes stands there already. */
export function teamInRun(
  board: TeamBoardModel,
  news: () => TeamNews,
  /** The question of the first Esc stands. */
  asks: boolean,
): TeamInRun {
  const asking: TeamHelper[] = [];
  let open = 0;
  let openOfMessage = 0;
  for (const helper of board.current()) {
    if (helper.needs !== undefined) asking.push(helper);
    if (helper.end !== undefined) continue;
    open += 1;
    if (!goesOnAlone(helper)) openOfMessage += 1;
  }
  return {
    words: (room) => {
      const [label, words] = chatWords(board, news(), Date.now(), room, false);
      return [label, words.map((piece) => piece.text).join("")];
    },
    headline: board.helpers.size === 0 ? undefined : () => headlineOf(board),
    trouble: () => {
      const { wait, others = 0 } = news();
      const now = Date.now();
      const silence = wait === undefined ? longWaitOfAll(board, now) : undefined;
      const parts = [
        ...(wait === undefined ? [] : [requestsWait(wait, now)]),
        ...(silence === undefined ? [] : [waitWords(silence)]),
        ...(others === 0 ? [] : [`${countOf(others, "other")} in the background`]),
      ];
      return parts.length === 0 ? undefined : parts.join(" · ");
    },
    atWork: open > 0,
    othersWork: open > asking.length,
    ended: endedWords(board.counts()),
    fewer: fewerWords(board),
    inHand: board.inHand,
    hasPlan: board.hasPlan,
    needYou: asking.length,
    asker: asking.length === 1 ? asking[0]?.name : undefined,
    asksFirst: openOfMessage > 0,
    asked: asks
      ? (room) =>
          stopRow(board, room)
            .map((piece) => piece.text)
            .join("")
      : undefined,
  };
}

/** Why fewer work than the person asked for; an ordinary team is not looked through for it. */
export const fewerWords = (board: TeamBoardModel): string | undefined =>
  board.wished === undefined && board.firstOf === undefined
    ? undefined
    : whyFewer(numbersOf(board));

/** Behind the number that there was, where the person asked for more. */
export const askedForMore = ({ wished, firstOf = 0 }: TeamBoardModel, all: number): string =>
  all < firstOf
    ? ` · the first ones of ${plainNumber(firstOf)}`
    : wished === undefined || all >= wished.count
      ? ""
      : ` · you asked for ${wishWords(wished)}`;

/** `4 agents work, 36 done, 160 to come`: only who works now is counted as at work. Once all have ended Omega goes on with what they found. */
export function headlineOf(board: TeamBoardModel): string {
  const counts = board.counts();
  const all = counts.all + board.toBegin;
  const ended = countsOf({ ...counts, needsYou: 0, working: 0, waiting: 0 }).map(
    ({ words }) => words,
  );
  if (openHelpers(board) + board.toBegin === 0) {
    const how =
      counts.done === all && all > 1 ? `All ${plainNumber(all)} are done` : ended.join(", ");
    return `${how}. Putting it together`;
  }
  const [only] = all === 1 ? [...board.current()] : [];
  const { working, needsYou, waiting } = counts;
  if (only !== undefined) {
    const does = working > 0 ? "works on it" : needsYou > 0 ? "needs you" : "waits for its turn";
    return [`${only.name} ${does}`, ...ended].join(", ");
  }
  const say = (many: number, one: string, more: string): string[] =>
    many === 0 ? [] : [`${plainNumber(many)} ${many === 1 ? one : more}`];
  const works = working === 1 ? "works" : "work";
  const parts = [
    ...(working === 0
      ? []
      : [`${countOf(working, AGENT)} ${works}${working === all ? " on it" : ""}`]),
    ...say(needsYou, "needs you", "need you"),
    ...(working + needsYou === 0
      ? waiting === 0
        ? ["The next agents begin"]
        : [
            `${countOf(waiting, AGENT)} ${waiting === 1 ? "waits for its turn" : "wait for their turn"}`,
          ]
      : say(waiting, "waits", "wait")),
  ];
  return [
    ...parts,
    ...ended,
    ...(board.toBegin === 0 ? [] : [`${plainNumber(board.toBegin)} to come`]),
  ].join(", ");
}

/** `3 requests wait: the provider has too many, next try in 12s`. */
export function requestsWait(wait: TeamWait, now: number): string {
  return `${countOf(wait.calls, "request")} ${wait.calls === 1 ? "waits" : "wait"}: ${wait.reason}, next try in ${teamClock(Math.max(1_000, wait.nextAtMs - now))}`;
}

/** `6 agents done, 1 failed`. */
export function endedWords({
  done,
  couldNot,
  failed,
  stopped,
  notBegun,
}: TeamCounts): string | undefined {
  const parts = (
    [
      [done, "done"],
      [couldNot, "could not do all of it"],
      [failed, "failed"],
      [stopped, "stopped"],
      [notBegun, "not begun"],
    ] as const
  ).filter(([many]) => many > 0);
  return (
    parts
      .map(
        ([many, word], index) =>
          `${plainNumber(many)}${index > 0 ? "" : many === 1 ? " agent" : " agents"} ${word}`,
      )
      .join(", ") || undefined
  );
}

/** `team` or `agent`, and what is said of it, for `room` cells; the end may be cut, the numbers stand first. */
export function chatWords(
  board: TeamBoardModel,
  { said, wait, others = 0, isOver = false }: TeamNews,
  now: number,
  room: number,
  timed: boolean,
): readonly [label: string, words: Row] {
  const counts = board.counts();
  const asks = board.omegaAsks !== undefined || counts.needsYou > 0;
  const behind = goesOn(board) ? " in the background" : "";
  const more = others === 0 ? "" : ` · ${plainNumber(others)} more in the background`;
  if (board.endedAt !== undefined || isOver) {
    const none = counts.failed + counts.stopped;
    // Red is for what failed, not for what you stopped yourself.
    const isYours = board.endedHow === "stopped by you" && counts.failed === 0;
    const tone = isYours ? "soft" : none > 0 ? "bad" : counts.couldNot > 0 ? "held" : "text";
    const stopped = board.endedHow === "stopped by you" ? "you stopped it · " : "";
    const why = ({ reason = "no result", tries }: TeamHelper): string =>
      `${tries === undefined ? "" : `${tries} tries, `}${reason.replace(/^(you stopped it), no end reported$/u, "$1")}`;
    const rest = notBegunOf(board, counts);
    const [only] = counts.all === 1 && rest === 0 ? [...board.current()] : [];
    if (only !== undefined) {
      const text = gaveNothing(only)
        ? `${only.name} gave no result: ${why(only)}`
        : only.end === "could not"
          ? `${only.name} could not do all of it: ${why(only)}`
          : `${only.name} is done · ${teamClock(timeOfHelper(only, now))}`;
      const asked = askedForMore(board, 1);
      return [AGENT, [{ text: cells(text + asked) <= room ? text + asked : text, tone }]];
    }
    const missing = [...board.current()]
      .filter((helper) => gaveNothing(helper) || helper.end === "could not")
      // Said once for all of them.
      .filter(({ reason }) => stopped === "" || reason?.startsWith("you stopped it") !== true)
      .map((helper) => `${helper.name}: ${why(helper)}`);
    const never = `${plainNumber(rest)} not begun`;
    const all = tasksOf(board, counts) ?? counts.all;
    // A helper with two tasks has two rows: then they are tasks, not so many helpers.
    const people = new Set(
      [...board.current()].map(({ team, memberId }) => `${team.id} ${memberId}`),
    ).size;
    const whole = `${stopped}${countOf(all, people === all ? AGENT : "task")}: ${plainNumber(counts.done)} done${counts.couldNot > 0 ? `, ${plainNumber(counts.couldNot)} could not do all of it` : ""}${none > 0 ? `, ${plainNumber(none)} gave no result` : ""}${rest > 0 ? `, ${never}` : ""}`;
    const some = `${plainNumber(counts.done)} of ${plainNumber(all)} done`;
    const numbers =
      rest === 0
        ? whole
        : ([whole, `${stopped}${some}, ${never}`, `${some}, ${never}`].find(
            (words) => cells(words) <= room,
          ) ?? `${never}, ${some}`);
    const missed = numbers === whole && missing.length > 0 ? ` · ${missing.join(" · ")}` : "";
    const asked = askedForMore(board, all);
    const pace = paceWords({ agents: people, mostAtOnce: board.mostAtOnce });
    const together = pace === undefined || rest > 0 ? "" : ` · ${pace}`;
    const words =
      cells(numbers + missed + together + asked) <= room
        ? numbers + missed + together + asked
        : cells(numbers + missed + asked) <= room
          ? numbers + missed + asked
          : cells(numbers + asked) <= room
            ? numbers + asked + missed
            : numbers + missed;
    return ["team", [{ text: words, tone }]];
  }
  const held = wait === undefined ? "" : ` · ${requestsWait(wait, now)}`;
  const time = teamClock(now - (board.formingAt ?? board.startedAt));
  const long = held === "" ? longWaitOfAll(board, now) : undefined;
  const silent = long === undefined ? "" : ` · ${waitWords(long)}`;
  if (counts.all === 0)
    return ["team", [{ text: `is being put together · ${time}${held}${silent}` }]];
  const asking = counts.needsYou === 0 ? undefined : firstToAsk(board);
  const [only] = counts.all === 1 ? [...board.current()] : [];
  if (only !== undefined) {
    const step = only.steps.find((one) => one.endedAt === undefined);
    const clock = hasBegun(only) ? ` · ${teamClock(timeOfHelper(only, now))}` : "";
    const says = (where: string): string =>
      `${only.name} ${stateOf(only) === "needs you" ? "needs you" : !hasBegun(only) ? `waits for its turn${where}` : only.end === undefined ? `works${where}` : stateOf(only)}${clock}`;
    // In a small window the place gives way to the time.
    const first = cells(says(behind)) <= room ? says(behind) : says("");
    const text = `${first}${step === undefined ? "" : ` · ${doingNow(step.words)}`}${held}${silent}${more}`;
    return [AGENT, [{ text, ...(asks ? { tone: "need" as const } : {}) }]];
  }
  // Who needs you stands first.
  const say = (narrow: boolean): string => standing(board, counts, false, narrow).join(", ");
  const counted = say(cells(say(false)) > room);
  const clock = timed ? ` · ${time}` : "";
  const where = cells(`${counted}${behind}${more}${clock}`) <= room ? behind : "";
  const numbers = `${counted}${where}${more}`;
  const quote =
    held !== ""
      ? held
      : asking !== undefined
        ? ` · ${asking.name} asks you`
        : silent !== ""
          ? silent
          : said === undefined || counts.all > LARGE_TEAM
            ? ""
            : ` · ${saidShort(board, said)}`;
  return [
    "team",
    [{ text: numbers, ...(asks ? { tone: "need" as const } : {}) }, { text: `${clock}${quote}` }],
  ];
}

export function saidShort(board: TeamBoardModel, message: TeamMessage): string {
  if (message.kind === "failed" || message.kind === "stopped")
    return `${board.nameOf(message.from)}: ${message.note ?? "failed"}`;
  const words = teamRow(message.text, 200);
  return message.kind === "result"
    ? `${board.nameOf(message.from)}: “${board.helper(message.from)?.sentence ?? words}”`
    : `${board.nameOf(message.from)} to ${board.nameOf(message.to[0] ?? "")}: “${words}”`;
}
