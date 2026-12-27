/**
 * The right side of a wide window: every swarm, workflow, plan, agent and command of the chat by name, with who needs you
 * and what each agent does now. It is to look at and to click. The rows below the message box say all of it too, and the
 * keys begin there.
 *
 * It is painted into the finished picture as the very last thing, each row put to its own column: a part of the layout
 * beside the chat would be wiped by the rows that are painted over the chat (scroll-rows.ts), and laid out again for every
 * row that one scrolls. A painted row is kept until its words change, so for a scrolled row two strings are joined.
 */
import { stripVTControlCharacters } from "node:util";
import { cellWidth, cutToCells, widthMayVary } from "../cell-width.js";
import { sanitizeExternalTerminalText } from "../terminal-text-sanitizer.js";
import {
  type AgentState,
  agentNow,
  agentStateOf,
  type Job,
  type JobPage,
  type JobStep,
  type JobsNow,
  jobAt,
  jobStateWords,
  shortName,
  sumWords,
} from "./agent-groups.js";
import { bidiVisualText } from "./bidi.js";
import type { MouseButtonEvent } from "./mouse.js";
import { FROM_COLUMNS, FROM_ROWS, surfaceEdge, surfaceWidth, withoutMark } from "./page.js";
import { inColour } from "./scroll-rows.js";
import type { TeamHelper } from "./team-rows.js";
import { AGENT, countOf, plainNumber } from "./team-words.js";
import { rolesOf, type TuiTheme } from "./theme.js";

// ---- Where it stands

/** Free columns between the surfaces of the chat and this one. The scroll bar stands in the middle one. */
const APART = 3;
/** It grows with the window up to this width. */
const MOST_COLUMNS = 48;
/** Between its edges and its words. */
const PAD = 2;

/** The place of the right side in a window: its first column, counted from 0, and how wide it is. */
export interface SideRoom {
  readonly from: number;
  readonly columns: number;
}

/** Undefined in a window that has no room for it. The last column of the window stays empty. */
export function sideRoom(columns: number, rows: number): SideRoom | undefined {
  if (columns < FROM_COLUMNS.rightSide || rows < FROM_ROWS.airy) return undefined;
  const from = surfaceEdge(columns) + surfaceWidth(columns) + APART;
  return { from, columns: Math.min(columns - 1 - from, MOST_COLUMNS) };
}

/** Whether there is anything to list here. A command alone is named in the bottom row and opens nothing at the right. */
export const hasSideJobs = ({ jobs }: Pick<JobsNow, "jobs">): boolean =>
  jobs.some(({ kind }) => kind !== "command");

// ---- What stands in it

/** What a piece of text is, for its colour. */
type Look = "job" | "agent" | "soft" | "text" | AgentState;

interface Words {
  readonly text: string;
  readonly look: Look;
}

export interface SideRow {
  /** Empty for a row that only keeps two things apart. */
  readonly left: readonly Words[];
  /** So many columns before `left`. */
  readonly setIn?: number;
  /** What it does now, behind the name. */
  readonly does?: Words;
  /** At the right edge. */
  readonly right?: Words;
  /** What a click on it opens. */
  readonly opens?: JobPage;
}

const EMPTY: SideRow = { left: [] };
/** Agents and steps stand below their job, set in by so much. */
const SET_IN = 2;
/** From so many agents on, those that wait and those that are done are one row each. */
const MANY = 8;

/** How long a name may be, and in which column what the agent does begins; a longer name pushes that along. */
const namesIn = (room: number): { readonly most: number; readonly column: number } =>
  room >= 40 ? { most: 19, column: 16 } : { most: 14, column: 12 };

/** Nothing here goes through Ink, which leaves such signs out: no escape sequence, no line break, no mark of the person's words. */
const clean = (text: string): string =>
  withoutMark(sanitizeExternalTerminalText(text).replace(/\s+/gu, " ").trim());

/** Whole words, as many as have room. */
function fitted(text: string, room: number): string {
  if (cellWidth(text) <= room) return text;
  const short = shortName(text, room);
  return cellWidth(short) <= room ? short : cutToCells(short, room);
}

/** The same for a name. A number at its end tells it from its neighbours, so that stays: `price check 12`, never twice `price check`. */
export function fittedName(name: string, room: number): string {
  const text = clean(name);
  const number = / \d+$/u.exec(text)?.[0];
  if (cellWidth(text) <= room || number === undefined || number.length >= room / 2)
    return fitted(text, room);
  return `${fitted(text.slice(0, -number.length), room - number.length)}${number}`;
}

const FILE_STEP =
  /^((?:Reading|Writing|Changing|Deleting|Moving|Listing) )(?!\S*:\/\/).*[\\/](?=[^\\/])/u;
/** `Reading src/text/de.json` without the folders; a command, a search and an address stay as they are. */
const withoutFolders = (does: string): string => does.replace(FILE_STEP, "$1");

/** One agent or one step. What it does stands behind the name, a state at the right edge. */
function rowOf(
  name: string,
  state: AgentState,
  does: string | undefined,
  room: number,
  opens: JobPage,
): SideRow {
  const { most, column } = namesIn(room);
  const words = fittedName(name, most);
  const row = { left: [{ text: words, look: "agent" }], setIn: SET_IN, opens } as const;
  if (state !== "working") return { ...row, right: { text: state, look: state } };
  const at = Math.max(column, SET_IN + cellWidth(words) + 2);
  // Between two steps nothing is named: that would say more than is known.
  const said = does === undefined ? state : fitted(withoutFolders(clean(does)), room - at);
  return { ...row, does: { text: said, look: "soft" } };
}

/** Rows that stand for more than one: `3 waiting`. */
const lump = (count: number, word: string, look: Look, opens: JobPage): SideRow => ({
  left: [{ text: `${plainNumber(count)} ${word}`, look }],
  setIn: SET_IN,
  opens,
});

/** Who needs you and who failed stand before the others. */
const FIRST: Partial<Record<AgentState, number>> = { "needs you": 0, failed: 1 };
const placeOf = (state: AgentState): number => FIRST[state] ?? 2;

const begunAt = ({ begunAt: at, handedAt, queued }: TeamHelper): number =>
  at ?? (queued === true ? Number.POSITIVE_INFINITY : handedAt);

/**
 * Of those who work the ones that stood here before, each in the row it had, and in the rows that came free those who
 * began last: they stay longest. So one that ends moves nobody else.
 */
function inTheirRows(
  working: readonly TeamHelper[],
  count: number,
  before: readonly string[],
): readonly TeamHelper[] {
  const byId = new Map(working.map((helper) => [helper.id, helper]));
  const rows = before.slice(0, count).map((id) => byId.get(id));
  for (const helper of rows) if (helper !== undefined) byId.delete(helper.id);
  const free = count - rows.filter((helper) => helper !== undefined).length;
  // `working` has the newest first. New ones come in the order in which they began.
  const next = [...byId.values()].slice(0, free).reverse();
  const filled = rows.map((helper) => helper ?? next.shift());
  return [...filled, ...next].filter((helper) => helper !== undefined);
}

interface Body {
  readonly rows: readonly SideRow[];
  /** Whose rows those who work have. */
  readonly working?: readonly string[];
}

/** Every agent by name; those that are many and say little are counted in one row. */
function agentRows(job: Job, room: number, most: number, before: readonly string[]): Body {
  const { numbers, open } = job;
  const row = (helper: TeamHelper): SideRow =>
    rowOf(helper.name, agentStateOf(helper), agentNow(helper), room, pageOf(job, helper));
  if (numbers.all < MANY && numbers.all <= most) {
    const agents = [...job.agents()].reverse().sort((a, b) => begunAt(a) - begunAt(b));
    const states = new Map(agents.map((helper) => [helper, placeOf(agentStateOf(helper))]));
    const missing = numbers.all - agents.length;
    return {
      rows: [
        ...agents.sort((a, b) => states.get(a)! - states.get(b)!).map(row),
        // Tasks that nobody has yet have no name here.
        ...(missing > 0 ? [lump(missing, "waiting", "soft", open)] : []),
      ],
    };
  }
  const of: Partial<Record<AgentState, TeamHelper[]>> = {};
  // Those that wait and those that are done are only counted, and the newest come first: a thousand are not all looked at.
  let left =
    numbers.needsYou + numbers.failed + numbers.stopped + numbers.stopping + numbers.working;
  for (const helper of job.agents()) {
    if (left <= 0) break;
    const state = agentStateOf(helper);
    if (state === "waiting" || state === "done") continue;
    (of[state] ??= []).push(helper);
    left -= 1;
  }
  const { "needs you": needsYou = [], failed = [], stopped = [], stopping = [] } = of;
  const working = of.working ?? [];
  const lumps: SideRow[] = [];
  if (numbers.waiting > 0) lumps.push(lump(numbers.waiting, "waiting", "soft", open));
  const named = needsYou.length + failed.length + stopped.length + stopping.length;
  const isShort = (): boolean =>
    named + working.length + lumps.length + (numbers.done > 0 ? 1 : 0) > most;
  const isLumped = { stopped: isShort() && stopped.length > 1, failed: false };
  if (isLumped.stopped) lumps.push(lump(stopped.length, "stopped", "soft", open));
  if (numbers.done > 0) lumps.push(lump(numbers.done, "done", "soft", open));
  const urgent = [...needsYou, ...stopping, ...(isLumped.stopped ? [] : stopped)];
  isLumped.failed = failed.length > 1 && urgent.length + failed.length + lumps.length + 1 > most;
  const fixed = [
    ...needsYou.map(row),
    ...(isLumped.failed
      ? [lump(failed.length, "failed", "failed", open)]
      : failed.reverse().map(row)),
    ...stopping.map(row),
    ...(isLumped.stopped ? [] : stopped.reverse().map(row)),
  ];
  const free = Math.max(0, most - fixed.length - lumps.length);
  const shown = working.length <= free ? working.length : Math.max(0, free - 1);
  const seen = inTheirRows(working, shown, before);
  const rest = working.length - seen.length;
  return {
    rows: [
      ...fixed,
      ...seen.map(row),
      ...(rest > 0 ? [lump(rest, seen.length > 0 ? "more working" : "working", "soft", open)] : []),
      ...lumps,
    ],
    working: seen.map(({ id }) => id),
  };
}

/** The parts of a large swarm; before them who needs you, and behind them how many failed. */
function partRows(job: Job, room: number, most: number): Body {
  const { parts = [], numbers, open } = job;
  const asking: SideRow[] = [];
  if (numbers.needsYou > 0)
    for (const helper of job.agents()) {
      if (agentStateOf(helper) !== "needs you") continue;
      asking.push(rowOf(helper.name, "needs you", undefined, room, pageOf(job, helper)));
      if (asking.length === numbers.needsYou) break;
    }
  const failed = numbers.failed > 0 ? [lump(numbers.failed, "failed", "failed", open)] : [];
  const free = most - asking.length - failed.length;
  const shown = parts.length <= free ? parts : parts.slice(0, Math.max(0, free - 1));
  const { most: longest } = namesIn(room);
  return {
    rows: [
      ...asking,
      ...shown.map(({ name, numbers: { done, all } }): SideRow => {
        const far = `${plainNumber(done)} of ${plainNumber(all)} done`;
        const left = [{ text: fittedName(name, longest), look: "agent" }] as const;
        return { left, setIn: SET_IN, right: { text: far, look: "soft" }, opens: open };
      }),
      ...(shown.length < parts.length
        ? [lump(parts.length - shown.length, "more parts", "soft", open)]
        : []),
      ...failed,
    ],
  };
}

/** All steps by name. Where they have no room those that are done go first, then the last ones that wait. */
function stepRows(job: Job, steps: readonly JobStep[], room: number, most: number): Body {
  const { open } = job;
  const row = (step: JobStep): SideRow =>
    rowOf(
      step.name,
      step.state,
      step.now,
      room,
      step.agent !== undefined && "board" in open ? { ...open, agent: step.agent } : open,
    );
  if (steps.length <= most) return { rows: steps.map(row) };
  const done = steps.filter(({ state }) => state === "done").length;
  const others = steps.filter(({ state }) => state !== "done");
  const above = done > 0 ? [lump(done, "done", "soft", open)] : [];
  const free = most - above.length;
  const shown = others.length <= free ? others : others.slice(0, Math.max(0, free - 1));
  const rest = others.length - shown.length;
  return {
    rows: [
      ...above,
      ...shown.map(row),
      ...(rest > 0 ? [lump(rest, "more steps", "soft", open)] : []),
    ],
  };
}

const pageOf = ({ open }: Job, { id }: TeamHelper): JobPage =>
  "board" in open ? { ...open, agent: id } : open;

const bodyOf = (job: Job, room: number, most: number, before: readonly string[]): Body => {
  if (most <= 0 || job.kind === "command") return { rows: [] };
  if (job.steps !== undefined) return stepRows(job, job.steps, room, most);
  if (job.parts !== undefined && job.parts.length > 0) return partRows(job, room, most);
  if (job.kind !== "agent") return agentRows(job, room, most, before);
  const does = job.numbers.working > 0 ? job.now?.does : undefined;
  if (does === undefined) return { rows: [] };
  const text = fitted(withoutFolders(clean(does)), room - SET_IN);
  return { rows: [{ left: [{ text, look: "soft" }], setIn: SET_IN, opens: job.open }] };
};

function headOf(job: Job, room: number, isOpen: boolean): SideRow {
  const { kind, steps, numbers, open } = job;
  const state = jobStateWords(job);
  const right: Words = isOpen
    ? { text: "you are here", look: "text" }
    : steps !== undefined
      ? { text: countOf(steps.length, "step"), look: "soft" }
      : kind === "agent" || kind === "command"
        ? {
            text: state.words,
            look: kind === "command" && state.is === "working" ? "soft" : state.is,
          }
        : { text: countOf(numbers.all, AGENT), look: "soft" };
  const text = fittedName(job.name, room - cellWidth(right.text) - 2);
  return { left: [{ text, look: "job" }], right, opens: open };
}

/** So many rows for each, as even as can be: what one does not need goes to the others. Who asks for you has one in any case. */
function shares(wanted: readonly number[], asks: readonly boolean[], rows: number): number[] {
  const given = wanted.map(() => 0);
  let left = rows;
  for (const [at, want] of wanted.entries())
    if (asks[at] === true && want > 0 && left > 0) [given[at], left] = [1, left - 1];
  while (left > 0) {
    // The one that has least gets the next row: nobody is given ten while another has two.
    let next = -1;
    for (const [at, want] of wanted.entries())
      if (given[at]! < want && (next < 0 || given[at]! < given[next]!)) next = at;
    if (next < 0) break;
    given[next]! += 1;
    left -= 1;
  }
  return given;
}

export interface SideLayout {
  /** From the first row of the window on; the rows below stay empty. */
  readonly rows: readonly SideRow[];
  /** For {@link layOutSide} the next time: whose rows the agents of each job have. */
  readonly kept: ReadonlyMap<string, readonly string[]>;
}

/** Rows that stand before the first job: an empty one, the sum in two rows, and an empty one. */
const HEAD_ROWS = 4;

/**
 * What stands at the right of a window with so many `rows`. The jobs stand in the order in which they are given: whoever
 * draws the rows below the message box gives both the same.
 */
export function layOutSide(
  { jobs, sum }: JobsNow,
  { columns, rows: high }: { readonly columns: number; readonly rows: number },
  open?: JobPage,
  before: SideLayout["kept"] = new Map(),
): SideLayout {
  const room = columns - 2 * PAD;
  const { kinds, agents } = sumWords(sum);
  const rows: SideRow[] = [
    EMPTY,
    {
      left: [
        { text: fitted(kinds === "" ? countOf(sum.agents, AGENT) : kinds, room), look: "job" },
      ],
    },
    {
      left: [
        {
          text: agents === "ended" ? "all ended" : agents,
          look: agents === "ended" ? "soft" : "text",
        },
      ],
    },
    EMPTY,
  ];
  // The last row of the window stays empty, as the first one does.
  const free = high - HEAD_ROWS - 1;
  const isAiry = jobs.length * 2 - 1 <= free;
  const shown = jobs.length <= free ? jobs : jobs.slice(0, free - 1);
  const here = open === undefined ? undefined : jobAt({ jobs }, open);
  const keptOf = ({ id }: Job): readonly string[] => before.get(id) ?? [];
  const whole = shown.map((job) =>
    job === here ? { rows: [] } : bodyOf(job, room, free, keptOf(job)),
  );
  const given = shares(
    whole.map(({ rows: { length } }) => length),
    shown.map(({ numbers }) => numbers.needsYou > 0),
    free - shown.length - (isAiry ? jobs.length - 1 : 0) - (shown.length < jobs.length ? 1 : 0),
  );
  const kept = new Map<string, readonly string[]>();
  for (const [at, job] of shown.entries()) {
    if (at > 0 && isAiry) rows.push(EMPTY);
    const body =
      whole[at]!.rows.length <= given[at]!
        ? whole[at]!
        : bodyOf(job, room, given[at]!, keptOf(job));
    if (body.working !== undefined) kept.set(job.id, body.working);
    rows.push(headOf(job, room, job === here), ...body.rows);
  }
  if (shown.length < jobs.length) {
    const text = `and ${countOf(jobs.length - shown.length, "more", "more")}`;
    rows.push({ left: [{ text, look: "soft" }] });
  }
  return { rows, kept };
}

// ---- Painting

const RESET = "\u001B[0m";
const BOLD = "\u001B[1m";
const NOT_BOLD = "\u001B[22m";
const DEFAULT_COLOUR = "\u001B[39m";
const toColumn = (column: number): string => `\u001B[${column + 1}G`;

/**
 * Each row of the right side as it is written behind a row of the picture, for a window with so many rows. All of it is
 * written again with every row that one scrolls, so a colour stands there only where it changes.
 */
export function paintSide(
  rows: readonly SideRow[],
  { from, columns }: SideRoom,
  high: number,
  theme: TuiTheme,
): readonly string[] {
  const roles = rolesOf(theme);
  const ground = inColour(roles.surface, true) ?? "";
  // On a surface the words have the colours that read there; without one they stand on the page.
  const bright = ground === "" ? roles.brightOnPage : roles.bright;
  const text = ground === "" ? theme.text : roles.text;
  const looks: Readonly<Record<Look, readonly [colour: string, isBold?: true]>> = {
    job: [bright, true],
    agent: [bright],
    text: [text],
    soft: [roles.muted],
    "needs you": [roles.waits, true],
    failed: [roles.bad],
    done: [roles.good],
    working: [text],
    stopping: [text],
    waiting: [roles.muted],
    stopped: [roles.muted],
  };
  const { column } = namesIn(columns - 2 * PAD);
  // Without a surface only words are written.
  const empty =
    ground === "" ? "" : `${RESET}${toColumn(from)}${ground}${" ".repeat(columns)}${RESET}`;
  const paint = ({ left, setIn = 0, does, right }: SideRow): string => {
    if (left.length === 0) return empty;
    let painted = `${RESET}${toColumn(from)}${ground}`;
    let [at, before, isBold, isSure] = [0, "", false, true];
    const write = ({ text: words, look }: Words, column: number): void => {
      const [colour, bold = false] = looks[look];
      const code = inColour(colour, false) ?? DEFAULT_COLOUR;
      painted += " ".repeat(Math.max(0, column - at));
      // Behind a sign that the terminal may draw wider or narrower than was counted the column is told, so all stands straight.
      if (!isSure) painted += toColumn(from + column);
      if (bold !== isBold) painted += bold ? BOLD : NOT_BOLD;
      if (code !== before) painted += code;
      painted += bidiVisualText(words);
      [before, isBold, isSure] = [code, bold, isSure && !widthMayVary(words)];
      at = column + cellWidth(words);
    };
    write(left[0]!, PAD + setIn);
    if (does !== undefined) write(does, PAD + Math.max(column, at - PAD + 2));
    if (right !== undefined) write(right, columns - PAD - cellWidth(right.text));
    if (ground !== "") {
      painted += " ".repeat(Math.max(0, columns - at - 1));
      // The last cell of the surface is told its column too.
      painted += `${isSure ? "" : toColumn(from + columns - 1)} `;
    }
    return `${painted}${RESET}`;
  };
  return Array.from({ length: high }, (_, at) => paint(rows[at] ?? EMPTY));
}

/** The last cell of a painted row that holds something, counted from 1. Columns that it goes to by itself are followed. */
function reachOf(row: string): number {
  const [first = "", ...pinned] = row.split(/\u001B\[(\d+)G/u);
  const end = (piece: string): number => cellWidth(stripVTControlCharacters(piece).trimEnd());
  let last = end(first);
  for (let at = 0; at < pinned.length; at += 2) {
    const cells = end(pinned[at + 1] ?? "");
    if (cells > 0) last = Math.max(last, Number(pinned[at]) - 1 + cells);
  }
  return last;
}

// ---- When it changes, and what is clicked

/** What the rows below the message box show at this moment. */
export interface SideNow {
  /** The very object that they show, so no two places in one picture differ. */
  readonly jobs: JobsNow;
  /** Jobs that stand before the others there, by their ids: somebody in them needs you. */
  readonly onTop?: readonly string[] | undefined;
  /** The page that stands in the place of the chat. */
  readonly open?: JobPage | undefined;
}

export interface RightSideInput {
  /** Asked for every picture, so it only gives what is there already. Undefined while the rows below are not there. */
  readonly current: () => SideNow | undefined;
  /** What Enter does on that row. */
  readonly onOpen: (page: JobPage) => void;
}

/** Numbers and words change together, once in this time (ms); who needs you, a failure and an end come at once. */
const BEAT_MS = 1_000;
/** The beat of the rows below is the same. A change that comes with theirs, a little early, is not held back for a second more. */
const NEARLY_MS = 100;
/** So long after the last report of a wheel its words stand still (ms). */
const WHEEL_RESTS_MS = 150;

/** What must be seen at once. */
const urgentOf = (now: SideNow | undefined): string => {
  if (now === undefined) return "";
  const { jobs, sum } = now.jobs;
  const { needsYou, failed } = sum.numbers;
  const ended = jobs.map(({ id, endedAt }) => [id, endedAt !== undefined]);
  return JSON.stringify([now.open ?? null, now.onTop ?? [], needsYou, failed, ended]);
};

const isSame = (one: SideNow | undefined, other: SideNow | undefined): boolean =>
  one?.jobs === other?.jobs &&
  one?.onTop?.join() === other?.onTop?.join() &&
  (one?.open === other?.open || JSON.stringify(one?.open) === JSON.stringify(other?.open));

interface Painted {
  readonly of: readonly unknown[];
  readonly room: SideRoom;
  readonly rows: readonly SideRow[];
  readonly painted: readonly string[];
}

export interface SidePicture {
  readonly columns: number;
  readonly theme: TuiTheme;
  /** `/access on`: whoever has the screen read aloud would hear a row of the chat and one of this list as one. The rows below say it all. */
  readonly isRead: boolean;
}

/** In the order of the rows below. */
function inOrder({ jobs: now, onTop = [] }: SideNow): JobsNow {
  if (onTop.length === 0) return now;
  const isOnTop = ({ id }: Job): boolean => onTop.includes(id);
  const others = now.jobs.filter((job) => !isOnTop(job));
  return { ...now, jobs: [...now.jobs.filter(isOnTop), ...others] };
}

export class RightSide {
  private input: RightSideInput | undefined;

  private shown: SideNow | undefined;

  private shownAt = Number.NEGATIVE_INFINITY;

  private wheelAt = Number.NEGATIVE_INFINITY;

  private timer: ReturnType<typeof setTimeout> | undefined;

  private last: Painted | undefined;

  /** Undefined while nothing of it stands in the picture. */
  private onScreen: Painted | undefined;

  private kept: SideLayout["kept"] = new Map();

  private pressed: { readonly row: number; readonly opens: JobPage | undefined } | undefined;

  private reaches = new Map<string, number>();

  constructor(
    /** Asks for one more picture of what is there already. */
    private readonly repaint: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** From the App, whenever it draws. */
  take(input: RightSideInput | undefined): void {
    this.input = input;
  }

  /** A report of a wheel or of two fingers. */
  wheelCame(): void {
    this.wheelAt = this.now();
  }

  /** The finished picture with the right side in it. */
  paint(picture: string, { columns, theme, isRead }: SidePicture): string {
    this.onScreen = undefined;
    if (columns < FROM_COLUMNS.rightSide || isRead) return picture;
    this.follow();
    const { shown } = this;
    if (shown === undefined || !hasSideJobs(shown.jobs)) return picture;
    const lines = picture.split("\n");
    const room = sideRoom(columns, lines.length);
    // A page that is as wide as the window keeps its words.
    if (room === undefined || this.isTaken(lines, room.from)) return picture;
    const { surface, bright } = rolesOf(theme);
    const of = [shown, columns, lines.length, theme, surface, bright];
    if (this.last === undefined || this.last.of.some((part, at) => part !== of[at])) {
      const { rows, kept } = layOutSide(
        inOrder(shown),
        { columns: room.columns, rows: lines.length },
        shown.open,
        this.kept,
      );
      this.kept = kept;
      this.last = { of, room, rows, painted: paintSide(rows, room, lines.length, theme) };
    }
    this.onScreen = this.last;
    const { painted } = this.last;
    return lines.map((line, at) => line + painted[at]!).join("\n");
  }

  /**
   * True when this button belongs to the right side: it went down there. A click opens what stood in that row when the
   * button went down, and nothing while a question waits for an answer.
   */
  mouse({ kind, button, row, col }: MouseButtonEvent, mayOpen: boolean): boolean {
    const { onScreen } = this;
    if (kind === "press") {
      this.pressed = undefined;
      const isHere = onScreen !== undefined && col - 1 >= onScreen.room.from;
      if (!isHere) return false;
      const isMeant = button === "left" && mayOpen;
      this.pressed = { row, opens: isMeant ? onScreen.rows[row - 1]?.opens : undefined };
      return true;
    }
    const { pressed } = this;
    if (pressed === undefined) return false;
    if (kind === "release") {
      this.pressed = undefined;
      const isOver = onScreen !== undefined && col - 1 >= onScreen.room.from && row === pressed.row;
      if (isOver && mayOpen && pressed.opens !== undefined) this.input?.onOpen(pressed.opens);
    }
    return true;
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /**
   * Takes what the rows below show now. A change that has to wait asks for a picture of its own when its time has come; all
   * others come with a picture that is drawn anyway.
   */
  private follow(): void {
    const next = this.input?.current();
    if (isSame(next, this.shown)) return;
    this.stop();
    const wait = this.waitFor(next);
    if (wait > 0) {
      this.timer = setTimeout(() => this.repaint(), Math.ceil(wait));
      return;
    }
    this.shown = next;
    this.shownAt = this.now();
  }

  private waitFor(next: SideNow | undefined): number {
    if (next === undefined || this.shown === undefined) return 0;
    const now = this.now();
    const isUrgent = urgentOf(next) !== urgentOf(this.shown);
    const beat = isUrgent ? 0 : this.shownAt + BEAT_MS - NEARLY_MS - now;
    return Math.max(beat, this.wheelAt + WHEEL_RESTS_MS - now);
  }

  /** Nearly all rows of a picture stood in the last one, so only new ones are measured. */
  private isTaken(lines: readonly string[], from: number): boolean {
    const before = this.reaches;
    this.reaches = new Map();
    let isTaken = false;
    for (const line of lines) {
      const reach = before.get(line) ?? (line.length <= from ? line.length : reachOf(line));
      this.reaches.set(line, reach);
      if (reach > from) isTaken = true;
    }
    return isTaken;
  }
}
