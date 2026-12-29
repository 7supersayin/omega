/**
 * The team as one table (pure), the same in the chat and on the board: who, how it stands, what it does, what it last said, its time and
 * its tokens. Here stand the columns and the words of a row; how a row looks is only named (`look`), the parts of components/surface/ draw it.
 */
import { cells, fit, fitPath, type Row, type Tone } from "./team-cells.js";
import type { TeamMessage, TeamParty } from "./team-feed.js";
import { othersIn, type TeamAct } from "./team-list.js";
import {
  endsIn,
  filesOf,
  hasBegun,
  longWaitOf,
  QUIET_AFTER_MS,
  stateOf,
  taskApart,
  timeOfHelper,
  tryName,
  waitWords,
  type HelperState,
  type LongWait,
  type TeamBoardModel,
  type TeamHelper,
  type TeamStep,
  type TeamTokens,
} from "./team-rows.js";
import {
  AGENT,
  countOf,
  firstSentence,
  plainNumber,
  teamClock,
  tokenCount,
  withoutSigns,
} from "./team-words.js";

/** What a row of the screen is; without a look it is a plain row on the surface. */
export interface RowLook {
  readonly kind: /** The head of the whole: bold, on the raised surface. */
    | "title"
    /** The head of what waits for your answer. */
    | "question"
    /** The head of one page, or of an opened one of the team. */
    | "head"
    /** The heads of the columns. */
    | "columns"
    | "surface"
    /** Where the keys are. */
    | "marked"
    /** A further row of the same choice. */
    | "marked too"
    /** The keys that work here. */
    | "hint"
    /** What you write: the one warm row. */
    | "yours"
    /** Words beside the surfaces, on the page. */
    | "beside"
    /** Nothing: the page below everything. */
    | "page";
  /** The sign of Omega in front, in the colour of this job. */
  readonly star?: "omega" | "waits";
  /** A true amount, drawn behind the words. */
  readonly bar?: { readonly share: number; readonly cells: number };
}

/** One row of the screen, with what a click on it hits. */
export interface Laid {
  readonly row: Row;
  readonly look?: RowLook;
  readonly key?: string;
  readonly act?: TeamAct;
  /** The number of a message. */
  readonly no?: number;
}

export const AIR: Laid = { row: [] };
export const PAGE: Laid = { row: [], look: { kind: "page" } };

/** Words at a column, counted from where the words of a surface begin. */
export interface At {
  readonly at: number;
  readonly text: string;
  readonly tone?: Tone | undefined;
  readonly bold?: boolean | undefined;
}

/** The pieces as one row of at most `room` cells; one that is too long ends before the next. */
export function lay(pieces: readonly At[], room: number): Row {
  const said = pieces.filter(({ at, text }) => text !== "" && at < room);
  const row: { text: string; tone?: Tone; bold?: boolean }[] = [];
  let used = 0;
  said.forEach(({ at, text, tone, bold }, index) => {
    if (at > used) row.push({ text: " ".repeat(at - used) });
    used = Math.max(used, at);
    const next = said[index + 1]?.at;
    const shown = fit(text, Math.max(0, (next === undefined ? room : next - 1) - used));
    if (shown === "") return;
    row.push({
      text: shown,
      ...(tone === undefined ? {} : { tone }),
      ...(bold === undefined ? {} : { bold }),
    });
    used += cells(shown);
  });
  return row;
}

/** `text` so that it ends at column `end`. */
export const endAt = (end: number, text: string, tone: Tone = "soft"): At => ({
  at: Math.max(0, end - cells(text)),
  text,
  tone,
});

/** Where each column begins or ends; undefined where the window has no room for it. */
export interface TableColumns {
  readonly room: number;
  readonly state: number;
  readonly what: number;
  /** One column of words says what it does or found; from this width on there are two. */
  readonly said: number | undefined;
  readonly timeEnds: number | undefined;
  readonly tokensEnd: number | undefined;
}

const LEAST_NAME = 9;
const STATE_CELLS = 11;
const WHAT_CELLS = 47;
const TOKEN_CELLS = 10;
const TWO_TEXTS_FROM = 132;
const TOKENS_FROM = 80;
const TIME_FROM = 50;

/** `room`: the cells between the words' edges. The columns go by all names, so that nothing moves when one leaves the list. */
export function tableColumns(
  room: number,
  names: Iterable<string>,
  hasTokens: boolean,
): TableColumns {
  const most = room < 50 ? 12 : room < 80 ? 16 : 24;
  let longest = LEAST_NAME;
  for (const name of names) {
    if (longest >= most) break;
    longest = Math.max(longest, cells(name));
  }
  const state = Math.min(longest, most) + 2;
  const what = state + STATE_CELLS;
  const showsTokens = hasTokens && room >= TOKENS_FROM;
  return {
    room,
    state,
    what,
    said: room >= TWO_TEXTS_FROM ? what + WHAT_CELLS : undefined,
    timeEnds: room < TIME_FROM ? undefined : showsTokens ? room - TOKEN_CELLS : room,
    tokensEnd: showsTokens ? room : undefined,
  };
}

/** The heads of the columns. */
export function headRow({ room, state, what, said, timeEnds, tokensEnd }: TableColumns): Laid {
  const head = (at: number, text: string): At => ({ at, text });
  return {
    look: { kind: "columns" },
    row: lay(
      [
        head(0, "Who"),
        head(state, "State"),
        head(what, "What"),
        ...(said === undefined ? [] : [head(said, "Last said")]),
        ...(timeEnds === undefined ? [] : [head(timeEnds - 4, "Time")]),
        ...(tokensEnd === undefined ? [] : [head(tokensEnd - 6, "Tokens")]),
      ],
      room,
    ),
  };
}

/** How it stands, in one word that is the same everywhere, and the job of its colour. */
const STATES: Readonly<Record<HelperState, readonly [word: string, tone: Tone]>> = {
  "needs you": ["asks you", "need"],
  working: ["working", "text"],
  waiting: ["waiting", "soft"],
  done: ["done", "good"],
  unconfirmed: ["done", "good"],
  "could not": ["not all", "held"],
  failed: ["failed", "bad"],
  stopped: ["stopped", "soft"],
  "no end": ["stopped", "soft"],
  "not begun": ["not begun", "soft"],
};
export const stateWord = (state: HelperState): readonly [word: string, tone: Tone] => STATES[state];

export const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** `Read src/tax.js`, `Running npm test`, `Changing src/mail.js failed`: a step as a person says it. */
export function stepSaid({ words, endedAt, ok }: TeamStep): string {
  const { doing, did, subject } = words;
  if (endedAt === undefined) return capital(`${doing} ${subject}`.trim());
  return ok === false
    ? `${capital(`${doing} ${subject}`.trim())} failed`
    : capital(`${did} ${subject}`.trim());
}

/** ` (cart.js too)`: another one changes the same file. Whoever reads the row wants to know that before the end. */
function alsoIn(board: TeamBoardModel, helper: TeamHelper, file: string): string {
  const others = othersIn(board, helper, file);
  return others.length === 0
    ? ""
    : ` (${others.length === 1 ? others[0]!.name : countOf(others.length, "other")} too)`;
}

/** `text` in at most `room` cells: of a path in it the end says more than the beginning, so the beginning goes first. */
export function withinRoom(text: string, room: number): string {
  const over = cells(text) - room;
  if (over <= 0) return text;
  const [path] = text
    .split(" ")
    .filter((word) => word.includes("/"))
    .sort((a, b) => cells(b) - cells(a));
  const left = path === undefined ? 0 : cells(path) - over;
  return path === undefined || left < LEAST_PATH
    ? fit(text, room)
    : text.replace(path, () => fitPath(path, left));
}
const LEAST_PATH = 12;

const JUST_BEGUN = "Has just begun";
const BEGINS = "Begins: ";

/** What it does now, or did, or why it ended: a sentence of its own. */
export function whatOf(
  board: TeamBoardModel,
  helper: TeamHelper,
  now: number,
  room = Number.POSITIVE_INFINITY,
): string {
  const { tries } = helper;
  const again =
    tries === undefined
      ? ""
      : helper.end === undefined
        ? `, ${tryName(tries)}`
        : `, ${plainNumber(tries)} tries`;
  switch (stateOf(helper)) {
    case "needs you":
      return `Wants your yes for ${helper.needs?.what ?? "something"}`;
    case "waiting":
    case "working":
      return `${helper.paused === true ? "Stops before its next job. " : ""}${workOf(board, helper, now, room)}${again}`;
    case "done":
    case "unconfirmed":
      return didOf(board, helper) + again;
    default:
      return `${endOf(helper)}${again}`;
  }
}

/** For a narrow column; the page of the agent has all of it. */
function waitShort({ is, ms }: LongWait): string {
  const clock = teamClock(ms);
  return is === "not answered"
    ? `waits, ${clock}`
    : is === "checked"
      ? `Omega checks it · ${clock}`
      : `no word for ${clock}`;
}

function workOf(board: TeamBoardModel, helper: TeamHelper, now: number, room: number): string {
  const ends = endsIn(helper, now);
  const tail = ends === undefined ? "" : `, Omega ends it in ${teamClock(ends)}`;
  if (stateOf(helper) === "waiting") {
    if (helper.queued === true) return "Begins when it is its turn";
    if (helper.asks?.is === "in line") return `Waits until the provider takes more requests${tail}`;
    const [question] = helper.asking.values();
    return question === undefined
      ? `Waits${tail}`
      : `Waits ${teamClock(now - question.at)} for an answer of ${board.nameOf(question.to)}${tail}`;
  }
  const below = board.counts(board.current(helper.teams));
  const open = below.working + below.waiting + below.needsYou;
  if (open > 0)
    return `Waits for ${open === below.all ? "its" : `${plainNumber(open)} of its`} ${countOf(below.all, AGENT)}${tail}`;
  const quiet = now - helper.heardAt;
  const said = (one: TeamStep): string => stepSaid(one) + alsoIn(board, helper, one.words.subject);
  const step = helper.steps.find((one) => one.endedAt === undefined);
  if (step !== undefined)
    return `${said(step)}${quiet >= QUIET_AFTER_MS ? `, nothing heard for ${teamClock(quiet)}` : ""}${tail}`;
  const last = helper.steps.at(-1);
  // One that waits is not stuck, so the row says for what; in a narrow column that comes before its last step.
  const wait = longWaitOf(helper, now);
  if (wait !== undefined) {
    const forms = [
      ...(last === undefined ? [] : [`${said(last)}, ${waitWords(wait)}${tail}`]),
      `${capital(waitWords(wait))}${tail}`,
      capital(waitWords(wait)),
    ];
    return forms.find((form) => cells(form) <= room) ?? capital(waitShort(wait));
  }
  if (last !== undefined) return `${said(last)}, thinks${tail}`;
  // A chat that is sent the tree of the team only knows its newest words and no step.
  if (helper.says !== undefined) return capital(helper.says);
  return helper.task === "" ? `${JUST_BEGUN}${tail}` : `${BEGINS}${taskApart(helper)}${tail}`;
}

/** What it did, by its own steps: files first. */
function didOf(board: TeamBoardModel, helper: TeamHelper): string {
  const { changes, reads } = filesOf(helper);
  const and = (files: readonly string[]): string =>
    `${files[0]}${files.length > 1 ? ` and ${plainNumber(files.length - 1)} more` : ""}`;
  if (changes.length > 0) return `Changed ${and(changes)}${alsoIn(board, helper, changes[0]!)}`;
  if (reads.length > 0) return `Read ${and(reads)}`;
  return helper.stepCount > 0
    ? `Did ${countOf(helper.stepCount, "step")}`
    : "Answered without a step";
}

/** Why it ended without a whole result. */
function endOf({ reason, end }: TeamHelper): string {
  if (reason?.startsWith("you stopped it") === true) return "Stopped by you";
  if (reason !== undefined && reason !== "") return capital(reason);
  return end === "not begun" ? "Nobody began it" : "It gave no reason";
}

const spoken = new WeakMap<
  TeamBoardModel,
  { readonly total: number; readonly of: ReadonlyMap<TeamParty, TeamMessage> }
>();
const sentences = new WeakMap<TeamMessage, string>();

/** The last thing it said, one sentence; empty while it has said nothing. */
export function saidOf(board: TeamBoardModel, helper: TeamHelper): string {
  if (helper.says !== undefined && helper.end === undefined)
    return helper.steps.length === 0 ? "" : helper.says;
  const { feed } = board;
  let known = spoken.get(board);
  if (known?.total !== feed.total) {
    const of = new Map<TeamParty, TeamMessage>();
    for (const message of feed.kept)
      if (message.text !== "" && message.kind !== "needs" && message.kind !== "tasks")
        of.set(message.from, message);
    spoken.set(board, (known = { total: feed.total, of }));
  }
  const message = known.of.get(helper.id);
  if (message === undefined) return helper.sentence ?? "";
  let sentence = sentences.get(message);
  if (sentence === undefined)
    sentences.set(message, (sentence = firstSentence(withoutSigns(message.text))));
  return sentence;
}

/** For a table with one column of words: what it does while it works, what it found when it is done, why when it failed. */
export function whatOrFound(
  board: TeamBoardModel,
  helper: TeamHelper,
  now: number,
  room?: number,
): string {
  const { end } = helper;
  const found =
    end === "done" || end === "unconfirmed" || end === "could not" ? (helper.sentence ?? "") : "";
  return found === "" ? whatOf(board, helper, now, room) : found;
}

/** `26k`; `over 26k` when some of it was not reported; nothing when none was. */
export function tokensShort({
  input,
  output,
  unknown,
}: Pick<TeamTokens, "input" | "output" | "unknown">): string {
  const sum = input + output;
  return sum === 0 ? "" : `${unknown > 0 ? "over " : ""}${tokenCount(sum)}`;
}

/** So many have two rows each, in a window of this height: what it does, and below it, quieter, what it said last or found. */
const ROOMY_MOST = 6;
const ROOMY_FROM_ROWS = 40;
export const isRoomy = (members: number, windowRows: number): boolean =>
  members <= ROOMY_MOST && windowRows >= ROOMY_FROM_ROWS;

/**
 * One of the team in two rows. Until it has said something its job stands in the second one, so both are there from the first picture on
 * and no name below it moves.
 */
export function memberRows(
  board: TeamBoardModel,
  helper: TeamHelper,
  now: number,
  columns: TableColumns,
): readonly [Row, Row] {
  const { room, what, timeEnds = room } = columns;
  const said = saidOf(board, helper);
  const second = said === "" ? taskApart(helper) : said;
  return [
    helperRow(board, helper, now, { ...columns, said: undefined }, { hasSecond: true }),
    lay(
      [{ at: what, text: fit(second, Math.min(room - what, timeEnds - what + 4)), tone: "soft" }],
      room,
    ),
  ];
}

/** One of the team in its row. `inset`: it works for the one above it. `hasSecond`: its words stand in a row below. */
export function helperRow(
  board: TeamBoardModel,
  helper: TeamHelper,
  now: number,
  columns: TableColumns,
  {
    inset = 0,
    isOpened = false,
    hasSecond = false,
  }: { readonly inset?: number; readonly isOpened?: boolean; readonly hasSecond?: boolean } = {},
): Row {
  const { room, state, what, said, timeEnds, tokensEnd } = columns;
  const at = stateOf(helper);
  const [word, tone] = STATES[at];
  const isLoud = at === "needs you";
  const end = timeEnds === undefined ? room : timeEnds - 9;
  const sentence = hasSecond
    ? whatOf(board, helper, now, end - what)
    : whatOrFound(board, helper, now, end - what);
  const does =
    hasSecond && sentence.startsWith(BEGINS) ? JUST_BEGUN : withinRoom(sentence, end - what);
  const last = hasSecond
    ? ""
    : helper.end === undefined || at === "failed"
      ? saidOf(board, helper)
      : "";
  const lastAt = what + cells(does) + 2;
  // What stands below an opened one is not said again in its row.
  const texts: readonly At[] = isOpened
    ? []
    : said === undefined
      ? [
          { at: what, text: does },
          // In one column its last words stand behind what it does, where a part of them has room.
          ...(last === "" || end - lastAt < LEAST_SAID
            ? []
            : [{ at: lastAt, text: last, tone: "soft" as const }]),
        ]
      : [
          {
            at: what,
            text: withinRoom(whatOf(board, helper, now, said - what - 2), said - what - 2),
          },
          { at: said, text: saidOf(board, helper), tone: "soft" },
        ];
  return lay(
    [
      { at: inset, text: helper.name, bold: true },
      { at: state, text: word, tone, bold: isLoud },
      ...texts,
      ...(timeEnds === undefined
        ? []
        : [endAt(timeEnds, hasBegun(helper) ? teamClock(timeOfHelper(helper, now)) : "")]),
      ...(tokensEnd === undefined || helper.tokens === undefined
        ? []
        : [endAt(tokensEnd, tokensShort(helper.tokens))]),
    ],
    room,
  );
}

const LEAST_SAID = 16;

/** How many of a list stand there by name at the end of a row: `Prices, Invoices and 33 more`. */
export function namesIn(helpers: readonly TeamHelper[], room: number): string {
  const names = helpers.map(({ name }) => name);
  for (let shown = Math.min(names.length, 12); shown > 0; shown -= 1) {
    const rest = names.length - shown;
    const words =
      rest > 0
        ? `${names.slice(0, shown).join(", ")} and ${plainNumber(rest)} more`
        : shown === 1
          ? names[0]!
          : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    if (cells(words) <= room) return words;
  }
  return "";
}

/** `3 working, 1 done`: the numbers of those that have no row of their own. */
export function restWords(
  board: TeamBoardModel,
  helpers: readonly TeamHelper[],
  toCome = 0,
): string {
  return countsOf(board.counts(helpers), toCome)
    .map(({ words }) => words)
    .join(", ");
}

/** Only what is not zero, in the order in which it matters to a person. */
export function countsOf(
  counts: ReturnType<TeamBoardModel["counts"]>,
  toCome = 0,
): readonly { readonly words: string; readonly tone: Tone; readonly bold?: true }[] {
  const say = (count: number, words: string, tone: Tone) =>
    count === 0 ? [] : [{ words: `${plainNumber(count)} ${words}`, tone }];
  return [
    ...say(counts.needsYou, counts.needsYou === 1 ? "asks you" : "ask you", "need").map((one) => ({
      ...one,
      bold: true as const,
    })),
    ...say(counts.failed, "failed", "bad"),
    ...say(counts.couldNot, "could not do all of it", "held"),
    ...say(counts.working, "working", "text"),
    ...say(counts.waiting, "waiting", "soft"),
    ...say(toCome, "to come", "soft"),
    ...say(counts.done, "done", "soft"),
    ...say(counts.stopped, "stopped", "soft"),
    ...say(counts.notBegun, "not begun", "soft"),
  ];
}
