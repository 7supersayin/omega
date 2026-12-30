/**
 * The page of a swarm, a workflow, a plan or an agent (pure): how it looks, and what a key or a click does on it. It stands in the place
 * of the chat and always has the height it is given. Up, Down, Enter and Esc do everything; what Enter does stands in its last row.
 * It is made from a job (`agent-groups.ts`); what they told each other, their files, the whole text of a step or of a message, and the
 * question before a stop are drawn by the team board (`team-draw.ts`) in the same place.
 */
import {
  agentStateOf,
  jobFar,
  jobKindWords,
  jobStateWords,
  shortName,
  type AgentState,
  type Job,
  type JobNumbers,
  type JobPage,
  type JobsNow,
  type JobStep,
} from "./agent-groups.js";
import {
  activityForms,
  agentsBelow,
  agentTime,
  agentTokens,
  byReason,
  capital,
  countPieces,
  displayAgentName,
  fitted,
  groupReasonForms,
  jobNamed,
  jobTokens,
  joined,
  lastTalk,
  modelWaitOf,
  namesOf,
  numbersFor,
  partLine,
  partNow,
  partsOf,
  reasonForms,
  reasonOf,
  silenceOf,
  stateIn,
  STATE_TONES,
  whatForms,
  type Around,
} from "./job-page-parts.js";
import { pageFor, wayRow, type JobView, type PageAt, type Way } from "./job-view.js";
import { insideMargins, isLowWindow, marginOf } from "./page.js";
import { cells, fit, fitRow, wrap, type Row, type Tone } from "./team-cells.js";
import {
  actsOf,
  footRow,
  isBackgroundTask,
  isReachable,
  lifeOf,
  openHelpers,
  stepOutput,
  talkText,
  type TeamScreen,
  type TeamView,
} from "./team-draw.js";
import type { TeamParty } from "./team-feed.js";
import { askedBy, askToStop, type TeamKey, type TeamPress } from "./team-keys.js";
import { TEAM_SORTS, type TeamSort } from "./team-list.js";
import {
  hasBegun,
  lastOf,
  timeOfHelper,
  type TeamBoardModel,
  type TeamHelper,
  type TeamStep,
} from "./team-rows.js";
import { modelSaid } from "../model-name.js";
import { AIR, endAt, lay, type At, type Laid } from "./team-table.js";
import {
  AGENT,
  countOf,
  firstSentence,
  money,
  plainNumber,
  teamClock,
  tokenCount,
  withoutSigns,
} from "./team-words.js";

/** Where the pages find what they show. */
export interface PageJobs {
  readonly now: () => JobsNow;
  /** Those of the chat that `now` has no more: teams of earlier messages. The newest first. */
  readonly earlier: () => readonly Job[];
  readonly job: (page: JobPage) => Job | undefined;
  readonly board: (page: JobPage) => TeamBoardModel | undefined;
  /** The background task that a job is as a whole, like a saved workflow: it goes on between two of its agents. */
  readonly lane: (page: JobPage) => string | undefined;
  /** Tells when `now` has another picture, and makes a new one at once: where the rows below the message box keep it. */
  readonly watch?: ((changed: () => void) => () => void) | undefined;
  readonly renew?: (() => void) | undefined;
  /** Omega itself has a question to you. Its card waits until the page is closed, so every page says so. */
  readonly omegaAsks: () => boolean;
  /** The limit of money that is set for the chat. */
  readonly limitUsd?: (() => number | undefined) | undefined;
  /** The id under which one can speak to this swarm while it works, and add agents to it: `swarm-1`. */
  readonly swarmId?: ((job: Job) => string | undefined) | undefined;
}

export interface PageScreen {
  readonly view: TeamView & { readonly page: JobView };
  readonly jobs: PageJobs;
  /** Of the window. */
  readonly columns: number;
  readonly rows: number;
  /** Of the page. */
  readonly height: number;
  readonly now: number;
  readonly model?: string | undefined;
  /** Whether the controls of the running team reach its agents. */
  readonly controls: boolean;
  /** Whether words can be put into the message box. */
  readonly takesWords: boolean;
}

export interface PageFrame {
  readonly rows: readonly Row[];
  readonly looks: readonly Laid["look"][];
  /** The key of the choice on a row of the page. */
  readonly keys: ReadonlyMap<number, string>;
  readonly way: Way & { readonly at: number };
  readonly marked: string | undefined;
  /** Letters look for a name here. */
  readonly canSearch: boolean;
}

/** Whether the page has the place of the chat now, or something that was opened from it. */
export function isPageOnTop(view: TeamView): boolean {
  return (
    view.page !== undefined &&
    view.reader === undefined &&
    view.half === "team" &&
    view.question === undefined &&
    !view.keysShown
  );
}

// ---- What a page is made of

type Opens =
  | { readonly page: PageAt }
  | { readonly step: string; readonly of: TeamParty }
  | { readonly message: number }
  | { readonly task: string }
  | "question"
  | "messages"
  | "files"
  | "write"
  | "again"
  | "stop agent"
  /** Pauses the agent, or lets it go on; holds the team, or lets it go on. */
  | "pause"
  | "hold"
  | { readonly order: Pick<JobView, "sort" | "only"> }
  | "save talk"
  | "shorten talk"
  | { readonly retry: readonly TeamHelper[] }
  /** The beginning of a line for the message box, which the person ends. */
  | { readonly line: string }
  | "stop job"
  | "stop message";

/** Something that can be chosen. */
interface Choice {
  readonly key: string;
  readonly opens: Opens;
  /** What Enter does with it, for the last row. */
  readonly enter: string;
  readonly agent?: TeamHelper;
  /** Whose question it opens, where the row is not one of an agent. */
  readonly asks?: TeamHelper | undefined;
  /** The agents that a row of several stands for: whoever is marked when they come together stays marked with them. */
  readonly of?: readonly TeamHelper[];
  /** Where it always has one row: a long list is measured without drawing it. */
  readonly high?: 1;
  readonly rows: () => readonly Row[];
}
type Item = Choice | { readonly laid: Laid } | "gap";
const isChoice = (item: Item): item is Choice => item !== "gap" && "key" in item;
const words = (row: Row): Item => ({ laid: { row } });
const heading = (text: string): Item => words([{ text, tone: "soft" }]);
const highOf = (item: Item): number => (isChoice(item) ? (item.high ?? item.rows().length) : 1);

interface Content {
  /** Behind the way, at the right edge. */
  readonly right?: string | Row;
  readonly head: readonly Laid[];
  /** Overall progress bar placed cleanly on the count strip when room permits. */
  readonly bar?: JobNumbers;
  readonly columns?: Laid;
  readonly items: readonly Item[];
  /** Marked as long as nobody has moved: else the first row. */
  readonly first?: string | undefined;
  readonly acts: readonly Choice[];
  /** Below the list the newest steps of whoever is marked. */
  readonly hasPeek?: boolean;
  readonly peekAround?: Around;
  /** On a single-agent page: fixed-height live output preview of the marked or latest step. */
  readonly stepPreviewAgent?: TeamHelper;
  readonly canSearch?: boolean;
}

/** What the page is about, looked up anew for each drawing. */
interface About {
  readonly job: Job | undefined;
  readonly board: TeamBoardModel | undefined;
  readonly agent: TeamHelper | undefined;
}

function aboutOf(at: PageAt, { jobs }: Pick<PageScreen, "jobs">): About {
  if (at.is === "everything") return { job: undefined, board: undefined, agent: undefined };
  const [job, board] = [jobs.job(at.of), jobs.board(at.of)];
  const find = (id: TeamParty): TeamHelper | undefined => {
    const known = board?.helper(id);
    if (known !== undefined || job === undefined) return known;
    for (const agent of job.agents()) if (agent.id === id) return agent;
    return undefined;
  };
  if (at.is === "agent") return { job, board, agent: find(at.id) };
  if (at.is === "job" && job?.kind === "agent") {
    const [agent] = job.agents();
    return { job, board, agent };
  }
  return { job, board, agent: undefined };
}

/** A team that was given no job in words has its size for a name. */
const jobName = (job: Job): string => (job.name === "" ? jobKindWords(job) : job.name);

/** The name of a page: in the way at its top, and behind `Esc back to`. */
export function pageName(view: JobView, screen: Pick<PageScreen, "jobs">): string {
  const { at } = view;
  if (at.is === "everything") return "everything";
  const { job, agent } = aboutOf(at, screen);
  switch (at.is) {
    case "job":
      return job === undefined ? "gone" : jobName(job);
    case "agent":
      return agent === undefined ? "gone" : displayAgentName(agent.name);
    case "step":
      return job?.steps?.find(({ id }) => id === at.id)?.name ?? "gone";
    case "order":
      return SORT_AND_FILTER;
    case "talk":
      return SAVE_OR_SHORTEN;
    case "some": {
      const [kind = "", ...name] = at.which.split(":");
      return kind === "part" ? name.join(":") : kind === "below" ? "its agents" : kind;
    }
  }
}

/** Each step of the way with the page it leads to; `undefined` leads to the chat. */
export function wayTo(
  view: JobView,
  screen: Pick<PageScreen, "jobs">,
): readonly { readonly name: string; readonly to: JobView | undefined }[] {
  const steps: { readonly name: string; readonly to: JobView | undefined }[] = [];
  for (let one: JobView | undefined = view; one !== undefined; one = one.back)
    steps.unshift({ name: pageName(one, screen), to: one });
  // Opened from a row below the message box: the job it belongs to stands in the way all the same.
  const [first] = steps;
  const at = first?.to?.at;
  if (at !== undefined && at.is !== "everything" && at.is !== "job") {
    const { job } = aboutOf({ is: "job", of: at.of }, screen);
    if (job !== undefined && job.kind !== "agent")
      steps.unshift({ name: jobName(job), to: pageFor({ is: "job", of: job.open }) });
  }
  return [{ name: "Chat", to: undefined }, ...steps];
}

/** Where Esc leads. */
export const backName = (view: JobView, screen: Pick<PageScreen, "jobs">): string =>
  view.back === undefined ? "the chat" : pageName(view.back, screen);

// ---- The rows of agents

interface Columns {
  readonly room: number;
  readonly state: number;
  readonly what: number;
  readonly timeEnds: number;
  /** Undefined where there is no room for it, or where no agent reports non-zero tokens. */
  readonly tokensEnds?: number | undefined;
  /** Undefined where there is no room for it, or where no price is known. */
  readonly costEnds?: number | undefined;
}

const WIDE_FROM = 90;
const TOKENS_WITH_COST_FROM = 96;
const TOKENS_ALONE_FROM = 80;
const TOKENS_CELLS = 7;
const COST_CELLS = 8;
/** `59s`, and room for the minutes, so that the words before a time do not change with it. */
const TIME_CELLS = 5;

function columnsFor(
  names: Iterable<string>,
  room: number,
  {
    least,
    stateCells,
    hasCost = false,
    hasTokens = false,
  }: {
    readonly least: number;
    readonly stateCells: number;
    readonly hasCost?: boolean;
    readonly hasTokens?: boolean;
  },
): Columns {
  const most = room >= WIDE_FROM ? 28 : room >= 60 ? 24 : Math.max(9, Math.floor(room / 3));
  let longest = Math.min(least, most);
  for (const name of names) {
    if (longest >= most) break;
    longest = Math.max(longest, Math.min(most, cells(name)));
  }
  const showsCost = hasCost && room >= WIDE_FROM;
  const showsTokens = hasTokens && room >= (showsCost ? TOKENS_WITH_COST_FROM : TOKENS_ALONE_FROM);
  const costEnds = showsCost ? room : undefined;
  const tokensEnds = showsTokens ? (showsCost ? room - COST_CELLS : room) : undefined;
  const timeEnds = showsTokens ? tokensEnds! - TOKENS_CELLS : showsCost ? room - COST_CELLS : room;
  const state = longest + 2;
  return {
    room,
    state,
    what: state + stateCells,
    timeEnds,
    tokensEnds,
    costEnds,
  };
}

const usdOf = ({ tokens }: TeamHelper): number | undefined =>
  tokens === undefined || tokens.unknown > 0 ? undefined : tokens.usd;

const PAUSED = "Stops before its next job";
/** What stands between a state and the time. */
function whatCell(agent: TeamHelper, around: Around, room: number): string {
  const said = whatForms(agent, around);
  const isPaused =
    agent.paused === true && agent.end === undefined && stateIn(agent, around) !== "needs you";
  const forms = isPaused
    ? [...said.filter((form) => form !== "").map((form) => `${PAUSED}. ${form}`), PAUSED]
    : said;
  // An address or a command keeps its beginning; the question itself shows all of it.
  return stateIn(agent, around) === "needs you" ? fit(forms[0] ?? "", room) : fitted(forms, room);
}

function agentRow(agent: TeamHelper, around: Around, columns: Columns, inset = 0): Row {
  const { room, state, what, timeEnds, tokensEnds, costEnds } = columns;
  const is = stateIn(agent, around);
  const time = agentTime(agent, around.now);
  const tokens = tokensEnds === undefined ? undefined : agentTokens(agent);
  const usd = around.board?.planPays === true ? undefined : usdOf(agent);
  const end = timeEnds - Math.max(cells(time), TIME_CELLS) - 1;
  return lay(
    [
      { at: inset, text: nameIn(displayAgentName(agent.name), state - inset - 1), bold: true },
      { at: state, text: is, tone: STATE_TONES[is], bold: is === "needs you" },
      { at: what, text: whatCell(agent, around, end - what) },
      endAt(timeEnds, time),
      ...(tokensEnds === undefined || tokens === undefined ? [] : [endAt(tokensEnds, tokens)]),
      ...(costEnds === undefined || usd === undefined ? [] : [endAt(costEnds, money(usd))]),
    ],
    room,
  );
}

const nameIn = (name: string, room: number): string =>
  cells(name) <= room ? name : fit(shortName(name, room), room);

function agentChoice(
  at: JobPage,
  agent: TeamHelper,
  around: Around,
  columns: Columns,
  inset = 0,
): Choice {
  const asks = stateIn(agent, around) === "needs you";
  return {
    key: agent.id,
    agent,
    opens: asks ? "question" : { page: { is: "agent", of: at, id: agent.id } },
    enter: asks ? "opens its question" : `opens ${displayAgentName(agent.name)}`,
    high: 1,
    rows: () => [agentRow(agent, around, columns, inset)],
  };
}

/** Several agents in one row: `3 agents  failed  Too much for this model to read (2), no answer from the model (1)`. */
function groupChoice(
  at: JobPage,
  which: string,
  of: readonly TeamHelper[],
  state: "failed" | "stopped" | "waiting" | "done",
  forms: readonly string[],
  { room, state: stateAt, what }: Columns,
): Choice {
  return {
    key: `some ${which}`,
    of,
    opens: { page: { is: "some", of: at, which } },
    enter: "shows them",
    rows: () => [
      lay(
        [
          { at: 0, text: countOf(of.length, AGENT) },
          { at: stateAt, text: state, tone: STATE_TONES[state] },
          { at: what, text: fitted(forms, room - what) },
        ],
        room,
      ),
    ],
  };
}

interface Placed {
  readonly agent: TeamHelper;
  /** It works for the one above it. */
  readonly inset: number;
}

const beganAt = ({ begunAt, handedAt, queued }: TeamHelper): number =>
  begunAt ?? (queued === true ? Number.POSITIVE_INFINITY : handedAt);

/** In the order in which they began, whoever works for another one right below that one. */
function inOrder(agents: Iterable<TeamHelper>): readonly Placed[] {
  // The newest come first; what began at the same moment keeps its order.
  const all = [...agents].reverse();
  let isSorted = true;
  let hasBoss = false;
  let prev = Number.NEGATIVE_INFINITY;
  for (const agent of all) {
    const at = beganAt(agent);
    if (at < prev) isSorted = false;
    prev = at;
    if (!hasBoss && bossOf(agent) !== undefined) hasBoss = true;
  }
  if (!isSorted)
    all.sort((a, b) => {
      const [x, y] = [beganAt(a), beganAt(b)];
      return x === y ? 0 : x - y;
    });
  if (!hasBoss) return all.map((agent) => ({ agent, inset: 0 }));
  const known = new Set(all);
  const below = new Map<TeamHelper, TeamHelper[]>();
  const roots: TeamHelper[] = [];
  for (const agent of all) {
    const boss = bossOf(agent);
    if (boss === undefined || !known.has(boss)) roots.push(agent);
    else {
      const list = below.get(boss);
      if (list === undefined) below.set(boss, [agent]);
      else list.push(agent);
    }
  }
  if (below.size === 0) return roots.map((agent) => ({ agent, inset: 0 }));
  const placed: Placed[] = [];
  const add = (agent: TeamHelper, inset: number): void => {
    placed.push({ agent, inset });
    for (const one of below.get(agent) ?? []) add(one, Math.min(inset + 2, 6));
  };
  for (const agent of roots) add(agent, 0);
  return placed;
}

function bossOf({ team }: TeamHelper): TeamHelper | undefined {
  let group: TeamHelper["team"] | undefined = team;
  while (group !== undefined && group.of === undefined) group = group.parent;
  return group?.of;
}

interface SearchEntry {
  readonly agent: TeamHelper;
  readonly displayLower: string;
  readonly rawLower: string;
  readonly taskLower: string;
}

interface SomeSlice {
  readonly placed: readonly Placed[];
  readonly numbers: JobNumbers;
  readonly unnamed: number;
  readonly hasUsd: boolean;
  readonly hasTokens: boolean;
  readonly widestName: string;
  searchEntries?: readonly SearchEntry[];
  /** The list as the person sorted and filtered it, by `sort/only`. */
  readonly ordered: Map<string, Listed>;
}

/** The agents of a page in the order in which they are looked through. */
type Listed = Pick<SomeSlice, "placed" | "searchEntries">;

interface JobIndex {
  readonly states: ReadonlyMap<TeamHelper, AgentState>;
  readonly placed: readonly Placed[];
  readonly byState: ReadonlyMap<AgentState, readonly TeamHelper[]>;
  readonly byId: ReadonlyMap<string, TeamHelper>;
  readonly hasUsd: boolean;
  readonly hasTokens: boolean;
  readonly widestName: string;
  searchEntries?: readonly SearchEntry[];
  readonly some: Map<string, SomeSlice>;
  readonly ordered: Map<string, Listed>;
}

function searchEntriesOf(placed: readonly Placed[]): readonly SearchEntry[] {
  return placed.map(({ agent }) => ({
    agent,
    displayLower: displayAgentName(agent.name).toLowerCase(),
    rawLower: agent.name.toLowerCase(),
    taskLower: agent.task.toLowerCase(),
  }));
}

const jobIndexes = new WeakMap<Job, JobIndex>();

/** Single-pass indexed snapshot per `Job` so large 50–1,000 agent swarms stay O(1) across draws, ticks, and Up/Down. */
function indexOf(job: Job): JobIndex {
  const existing = jobIndexes.get(job);
  if (existing !== undefined) return existing;
  const placed = inOrder(job.agents());
  const states = new Map<TeamHelper, AgentState>();
  const byState = new Map<AgentState, TeamHelper[]>();
  const byId = new Map<string, TeamHelper>();
  let hasUsd = false;
  let hasTokens = false;
  let widestName = "";
  let widestCells = 0;
  for (const { agent } of placed) {
    const state = agentStateOf(agent);
    states.set(agent, state);
    byId.set(agent.id, agent);
    const bucket = byState.get(state);
    if (bucket === undefined) byState.set(state, [agent]);
    else bucket.push(agent);
    if (!hasUsd && usdOf(agent) !== undefined) hasUsd = true;
    if (!hasTokens && agentTokens(agent) !== undefined) hasTokens = true;
    if (widestCells < 28) {
      const shown = displayAgentName(agent.name);
      const width = cells(shown);
      if (width > widestCells) {
        widestCells = width;
        widestName = shown;
      }
    }
  }
  const asking = byState.get("needs you");
  if (asking !== undefined && asking.length > 1)
    asking.sort((a, b) => (a.needs?.at ?? 0) - (b.needs?.at ?? 0));
  const built: JobIndex = {
    states,
    placed,
    byState,
    byId,
    hasUsd,
    hasTokens,
    widestName,
    some: new Map(),
    ordered: new Map(),
  };
  jobIndexes.set(job, built);
  return built;
}

/** Top `limit` newest agents by `score` in a single linear pass without sorting the whole array. */
function newestOf(
  agents: readonly TeamHelper[],
  limit: number,
  score: (agent: TeamHelper) => number,
): TeamHelper[] {
  if (agents.length <= limit) return [...agents].sort((a, b) => score(b) - score(a));
  const best: TeamHelper[] = [];
  const scores: number[] = [];
  for (const agent of agents) {
    const value = score(agent);
    if (best.length === limit && value <= scores[limit - 1]!) continue;
    let at = best.length;
    while (at > 0 && value > scores[at - 1]!) at -= 1;
    best.splice(at, 0, agent);
    scores.splice(at, 0, value);
    if (best.length > limit) {
      best.pop();
      scores.pop();
    }
  }
  return best;
}

/** The states of all agents of `job` at the moment in which it was counted. */
function statesOf(job: Job | undefined): ReadonlyMap<TeamHelper, AgentState> | undefined {
  return job === undefined ? undefined : indexOf(job).states;
}
/** Put in order once for each count of the job. */
function placedOf(job: Job): readonly Placed[] {
  return indexOf(job).placed;
}

// ---- Sorted, or one state only

const SORT_AND_FILTER = "Sort and filter";
/** With fewer agents all of them are seen at one look. */
const SORTED_FROM = 3;
const STATE_ORDER: readonly AgentState[] = [
  "needs you",
  "failed",
  "working",
  "stopping",
  "waiting",
  "stopped",
  "done",
];
/** Whoever is being stopped still works. */
const isIn = (state: AgentState, only: AgentState): boolean =>
  state === only || (only === "working" && state === "stopping");

const SORT_WORDS: Readonly<Record<TeamSort, readonly [name: string, more: string]>> = {
  "who works for whom": ["As they began", "Who needs you or failed stands first"],
  state: ["State", "Who needs you first, then who failed, who works, who is done"],
  time: ["Time", "The longest first"],
  tokens: ["Tokens", "The most first"],
  name: ["Name", "From A to Z"],
  "newest message": ["Newest message", "Who said or heard something last stands first"],
};

type InOrder = (a: TeamHelper, b: TeamHelper) => number;
function orderBy(sort: Exclude<TeamSort, "who works for whom">, around: Around): InOrder {
  switch (sort) {
    case "state":
      return (a, b) =>
        STATE_ORDER.indexOf(stateIn(a, around)) - STATE_ORDER.indexOf(stateIn(b, around));
    case "time":
      return (a, b) => timeOfHelper(b, around.now) - timeOfHelper(a, around.now);
    case "tokens": {
      const used = ({ tokens }: TeamHelper): number =>
        tokens === undefined ? 0 : tokens.input + tokens.output;
      return (a, b) => used(b) - used(a);
    }
    case "name": {
      const { compare } = new Intl.Collator("en", { numeric: true });
      const names = new Map<TeamHelper, string>();
      const nameOf = (agent: TeamHelper): string => {
        const known = names.get(agent) ?? displayAgentName(agent.name);
        names.set(agent, known);
        return known;
      };
      return (a, b) => compare(nameOf(a), nameOf(b));
    }
    case "newest message": {
      const newest = new Map<TeamParty, number>();
      for (const { from, to, no } of around.board?.feed.kept ?? [])
        for (const party of [from, ...to]) newest.set(party, no);
      return (a, b) => (newest.get(b.id) ?? 0) - (newest.get(a.id) ?? 0);
    }
  }
}

const isOrdered = ({ sort, only }: JobView): boolean => sort !== undefined || only !== undefined;

/** `list` as the person wants to see it: made once for each count of the job. */
function listedAs(
  list: Listed & { readonly ordered: Map<string, Listed> },
  { sort, only }: JobView,
  around: Around,
): Listed {
  if (sort === undefined && only === undefined) return list;
  const key = `${sort ?? ""}/${only ?? ""}`;
  const known = list.ordered.get(key);
  if (known !== undefined) return known;
  const agents = list.placed
    .map(({ agent }) => agent)
    .filter((agent) => only === undefined || isIn(stateIn(agent, around), only));
  if (sort !== undefined && sort !== "who works for whom") agents.sort(orderBy(sort, around));
  const made: Listed = { placed: agents.map((agent) => ({ agent, inset: 0 })) };
  list.ordered.set(key, made);
  return made;
}

/** `Only failed · Sorted by name · 3 of 300` */
const orderWords = ({ sort, only }: JobView): readonly string[] => [
  ...(only === undefined ? [] : [`Only ${only}`]),
  ...(sort === undefined ? [] : [`Sorted by ${SORT_WORDS[sort][0].toLowerCase()}`]),
];
const orderLine = (view: JobView, found: number, all: number): Laid => ({
  row: [
    { text: orderWords(view).join(" · "), bold: true },
    { text: ` · ${plainNumber(found)} of ${plainNumber(all)}`, tone: "soft" },
  ],
});

/** Leads to the page on which the list is sorted and filtered. */
function orderChoice(
  { screen, room }: Paper,
  job: Job | undefined,
  placed: readonly Placed[],
): readonly Choice[] {
  if (job === undefined || placed.length < SORTED_FROM) return [];
  const now = orderWords(screen.view.page).join(" · ");
  return [
    actChoice(
      "order",
      SORT_AND_FILTER,
      now === ""
        ? [
            "By state, time, tokens or name, or one state only",
            "By state, time, tokens or name",
            "",
          ]
        : [now],
      { page: { is: "order", of: job.open } },
      room,
    ),
  ];
}

/** Every way to sort, and every state in which somebody is. Enter goes back to the list. */
function orderPage({ screen, room }: Paper, { job, board }: About): Content {
  const list = screen.view.page.back;
  if (job === undefined || list === undefined)
    return { head: [], items: [heading("This is not there any more.")], acts: [] };
  const around: Around = { board, now: screen.now, states: statesOf(job) };
  const { placed } =
    list.at.is === "some" ? sliceOf(job, list.at.which, around) : { placed: placedOf(job) };
  const { sort, only } = list;
  const line = (
    key: string,
    name: string,
    more: string,
    isNow: boolean,
    order: Pick<JobView, "sort" | "only">,
  ): Choice => actChoice(key, name, isNow ? [`${more} · now`, "now"] : [more, ""], { order }, room);
  const states = STATE_ORDER.filter((state) => state !== "stopping").flatMap((state): Choice[] => {
    const count = placed.filter(({ agent }) => isIn(stateIn(agent, around), state)).length;
    return count === 0 && state !== only
      ? []
      : [
          line(`only ${state}`, capital(state), countOf(count, AGENT), state === only, {
            sort,
            only: state,
          }),
        ];
  });
  return {
    head: [],
    items: [
      heading("Sort by"),
      ...TEAM_SORTS.filter((one) => one !== "newest message" || board !== undefined).map((one) => {
        const own = one === "who works for whom" ? undefined : one;
        const [name, more] = SORT_WORDS[one];
        return line(`sort ${one}`, name, more, own === sort, { sort: own, only });
      }),
      "gap",
      heading("Show"),
      line("only all", "All", countOf(placed.length, AGENT), only === undefined, { sort }),
      ...states,
    ],
    first: `sort ${sort ?? "who works for whom"}`,
    acts: [],
  };
}

const SAVE_OR_SHORTEN = "Save or shorten messages";
/** That a task was given out is nothing that somebody said. */
const hasTalk = ({ feed, treeOnly }: TeamBoardModel): boolean =>
  !treeOnly && feed.kept.some(({ kind }) => kind !== "wish" && kind !== "tasks");

/** What can be done with all that the team said. The file comes first: what was shortened cannot be saved whole any more. */
function talkPage({ room }: Paper, { board }: About): Content {
  if (board === undefined)
    return { head: [], items: [heading("This is not there any more.")], acts: [] };
  const { said, shortened } = board.feed;
  const short = shortened === 0 ? "" : `, ${plainNumber(shortened)} of them shortened`;
  return {
    head: [{ row: [{ text: `${countOf(said.length, "message")}${short}`, tone: "soft" }] }],
    items: [
      actChoice(
        "save talk",
        "Save them to a file",
        ["A new file in your folder, all that is kept of them", "A new file in your folder", ""],
        "save talk",
        room,
      ),
      actChoice(
        "shorten talk",
        "Shorten them",
        [
          "Only the first line of each stays here. Save them first to keep the rest",
          "Only the first line of each stays here",
          "Only first lines stay",
          "",
        ],
        "shorten talk",
        room,
      ),
    ],
    first: "save talk",
    acts: [],
  };
}

const PLAN_USED_UP = "Your plan is used up";
const byYou = ({ reason }: TeamHelper): boolean => reason?.startsWith("you stopped it") === true;

/**
 * The agents of a list: who needs you, who failed (one row for each reason), then the others in the order in which they began. Where not
 * all of them have room those that work come first, and those that wait stand in one row. `unnamed`: tasks nobody has yet.
 */
function agentItems(
  at: JobPage,
  placed: readonly Placed[],
  unnamed: number,
  space: number,
  around: Around,
  columns: Columns,
): readonly Item[] {
  const is =
    (state: string) =>
    ({ agent }: Placed) =>
      stateIn(agent, around) === state;
  const choice = ({ agent, inset }: Placed): Choice =>
    agentChoice(at, agent, around, columns, inset);
  const asking = placed
    .filter(is("needs you"))
    .sort((a, b) => (a.agent.needs?.at ?? 0) - (b.agent.needs?.at ?? 0))
    .map(({ agent }) => choice({ agent, inset: 0 }));
  const grouped = new Set<TeamHelper>();
  const groups = (state: "failed" | "stopped", from: readonly TeamHelper[], least: number) =>
    byReason(from).flatMap(({ says, of }): Choice[] => {
      if (of.length < least) return [];
      for (const agent of of) grouped.add(agent);
      return [
        of.length === 1
          ? choice({ agent: of[0]!, inset: 0 })
          : groupChoice(
              at,
              `${state}:${says}`,
              of,
              state,
              state === "failed" ? groupReasonForms(says, of) : [says],
              columns,
            ),
      ];
    });
  const failed = groups(
    "failed",
    placed.filter(is("failed")).map(({ agent }) => agent),
    1,
  );
  const isTight = placed.length - grouped.size + failed.length + (unnamed > 0 ? 1 : 0) > space;
  const cutOff = groups(
    "stopped",
    placed
      .filter((one) => is("stopped")(one) && !byYou(one.agent))
      .map(({ agent }) => agent)
      // Those that were stopped keep their names where they have room; a plan that is used up says the same of all.
      .filter((agent) => isTight || reasonOf(agent).startsWith(PLAN_USED_UP)),
    2,
  );
  const rest = placed.filter((one) => !is("needs you")(one) && !grouped.has(one.agent));
  const later: readonly Item[] =
    unnamed === 0
      ? []
      : [
          words(
            lay(
              [
                { at: 0, text: countOf(unnamed, AGENT) },
                { at: columns.state, text: "waiting", tone: "soft" },
                {
                  at: columns.what,
                  text: fitted(["They begin when it is their turn"], columns.room - columns.what),
                },
              ],
              columns.room,
            ),
          ),
        ];
  const top = [...asking, ...failed, ...cutOff];
  if (top.length + rest.length + later.length <= space)
    return [...top, ...rest.map(choice), ...later];
  const waiting = rest.filter(is("waiting")).map(({ agent }) => agent);
  const works = (one: Placed): boolean => is("working")(one) || is("stopping")(one);
  return [
    ...top,
    ...rest.filter(works).map(choice),
    ...(waiting.length > 1
      ? [groupChoice(at, "waiting", waiting, "waiting", ["Begin when it is their turn"], columns)]
      : rest.filter(is("waiting")).map(choice)),
    ...later,
    ...rest.filter((one) => !works(one) && !is("waiting")(one)).map(choice),
  ];
}

const listColumns = (
  names: Iterable<string>,
  room: number,
  hasCost: boolean,
  hasTokens = false,
): Columns =>
  columnsFor(names, room, {
    least: room >= WIDE_FROM ? 13 : 11,
    stateCells: room >= WIDE_FROM ? 12 : 11,
    hasCost,
    hasTokens,
  });

const heads = ({ room, state, what, timeEnds, tokensEnds, costEnds }: Columns): Laid => ({
  look: { kind: "columns" },
  row: lay(
    [
      { at: 0, text: "Who" },
      { at: state, text: "State" },
      { at: what, text: "What it does" },
      { at: timeEnds - 4, text: "Time" },
      ...(tokensEnds === undefined ? [] : [{ at: tokensEnds - 6, text: "Tokens" }]),
      ...(costEnds === undefined ? [] : [{ at: costEnds - 4, text: "Cost" }]),
    ],
    room,
  ),
});

/** Agents whose name, or job, has `search` in it (single pass over pre-lowercased entries). */
function foundIn(entries: readonly SearchEntry[], search: string): readonly Placed[] {
  const wanted = search.trim().toLowerCase();
  const named: Placed[] = [];
  const others: Placed[] = [];
  for (const { agent, displayLower, rawLower, taskLower } of entries) {
    if (displayLower.includes(wanted) || rawLower.includes(wanted)) named.push({ agent, inset: 0 });
    else if (taskLower.includes(wanted)) others.push({ agent, inset: 0 });
  }
  return named.length === 0 ? others : others.length === 0 ? named : [...named, ...others];
}

// ---- The pages

/** What a page has to know to be laid out. */
interface Paper {
  readonly screen: PageScreen;
  readonly room: number;
  /** The window has rows for empty lines, for a whole sentence about the job and for the steps of whoever is marked. */
  readonly isAiry: boolean;
  /** Rows for a list when `head` rows stand above it and `acts` rows below it. */
  readonly space: (head: number, acts: number, hasColumns?: boolean) => number;
}

/** The empty half rows above and below the words. */
const EDGES_FROM = 10;

function paperOf(screen: PageScreen): Paper {
  const isAiry = !isLowWindow(screen.rows) && screen.height >= 16;
  const edges = screen.height >= EDGES_FROM ? 2 : 0;
  return {
    screen,
    room: insideMargins(screen.columns),
    isAiry,
    space: (head, acts, hasColumns = false) =>
      Math.max(
        1,
        screen.height -
          edges -
          2 -
          head -
          acts -
          (hasColumns ? 1 : 0) -
          (isAiry ? 1 + (acts > 0 ? 1 : 0) : 0),
      ),
  };
}

const sentence = (text: string, room: number, most: number): readonly Laid[] =>
  text === "" ? [] : wrap(capital(text), room, most).map((line) => ({ row: [{ text: line }] }));

/** The limit is that of the whole chat, not of one job, and says so. Where your plan pays no money is counted. */
function limitWords({ jobs }: PageScreen, board: TeamBoardModel | undefined): readonly string[] {
  const limit = board?.planPays === true ? undefined : jobs.limitUsd?.();
  return limit === undefined ? [] : [`chat limit ${money(limit)}`];
}

/**
 * `1m 14s · $0.44 so far · chat limit $5.00`: what it cost is said once every price is known, and never when your plan pays; the limit
 * only when one is set.
 */
function spentOn(job: Job, board: TeamBoardModel | undefined, screen: PageScreen): string {
  const time = teamClock((job.endedAt ?? screen.now) - job.startedAt);
  const tokens = jobTokens(job);
  const spent =
    job.usd !== undefined && board?.planPays !== true
      ? [`${money(job.usd)}${job.endedAt === undefined ? " so far" : ""}`]
      : tokens === undefined
        ? []
        : [`${tokens} tokens`];
  return [time, ...spent, ...limitWords(screen, board)].join(" · ");
}

/** Why not all work at once, or fewer than were asked for: a sentence of the program, never of the model. */
function widthSentence({ numbers, endedAt }: Job): string {
  const { whyFewer, asked, atOnce, waiting, all } = numbers;
  if (whyFewer !== undefined) return whyFewer;
  if (atOnce === undefined || endedAt !== undefined || waiting === 0 || atOnce >= all) return "";
  const said = asked === undefined ? "" : `You asked for ${plainNumber(asked)}. `;
  return `${said}${plainNumber(atOnce)} can work at the same time, the others follow.`;
}

const ACT_AT = 28;
/** A line of what can be done, and behind it, quieter, what then happens. */
function actChoice(
  key: string,
  text: string,
  more: readonly string[],
  opens: Opens,
  room: number,
  at = ACT_AT,
): Choice {
  const begins = Math.max(at, cells(text) + 2);
  return {
    key,
    opens,
    enter: "chooses",
    rows: () => [
      lay(
        [
          { at: 0, text },
          { at: begins, text: fitted(more, room - begins), tone: "soft" },
        ],
        room,
      ),
    ],
  };
}

/** Jobs beside this one that go on, commands not counted. */
const goOnBeside = (screen: PageScreen, job: Job): readonly Job[] =>
  screen.jobs.now().jobs.filter((one) => one.id !== job.id && one.endedAt === undefined);

/** The background tasks in which all of `agents` work that have not ended; undefined when one of them works for the message itself. */
export function lanesOf(agents: Iterable<TeamHelper>): ReadonlySet<string> | undefined {
  const lanes = new Set<string>();
  for (const { end, lane, beside, memberId } of agents) {
    // A part that nobody has yet begins, if at all, where the others work.
    if (end !== undefined || memberId === "") continue;
    // All agents of a swarm beside the chat are held by one task.
    const task = beside ?? lane;
    if (task === undefined) return undefined;
    lanes.add(task);
  }
  return lanes;
}

/** What has to be stopped so that `job` ends and nothing else; undefined when that cannot be done yet. */
function lanesToStop({ jobs }: PageScreen, job: Job): readonly string[] | undefined {
  const own = jobs.lane(job.open);
  if (own !== undefined) return [own];
  const lanes = lanesOf(job.agents());
  return lanes === undefined ? undefined : [...lanes];
}

/**
 * The way to stop a job. One that works beside the chat is stopped alone. One that holds the answer cannot be yet: then Omega stops with
 * it, and the line says so.
 */
function stopChoice(paper: Paper, { job, board }: About): readonly Choice[] {
  const { screen, room } = paper;
  if (job === undefined || board === undefined || job.endedAt !== undefined) return [];
  const lanes = lanesToStop(screen, job);
  if (lanes === undefined) {
    if (openHelpers(board) === 0) return [];
    const said = actsOf({
      board,
      view: { ...screen.view, reader: { kind: "team" } },
      controls: false,
    }).find(([act]) => act === "stop all")?.[1];
    return said === undefined
      ? []
      : [
          actChoice(
            "stop message",
            said,
            ["Omega asks you first. What was done stays", "Omega asks you first", ""],
            "stop message",
            room,
          ),
        ];
  }
  if (lanes.length === 0) return [];
  const others = goOnBeside(screen, job).some(({ kind }) => kind !== "command");
  return [
    actChoice(
      "stop job",
      `Stop ${jobName(job)}`,
      [
        `Omega asks you first. ${others ? "All others keep running" : "What was found is kept"}`,
        "Omega asks you first",
        "",
      ],
      "stop job",
      room,
    ),
  ];
}

/** Whether a control of the person reaches somebody who has not ended in `job`. */
const isHeldBy = (job: Job, controls: boolean): boolean =>
  job.endedAt === undefined &&
  controls &&
  [...job.agents()].some((agent) => agent.end === undefined && isReachable(agent, controls));

/** The way to let no new task begin. It holds every team that the control reaches, and the line says so. */
function holdChoice({ screen, room }: Paper, { job, board }: About): readonly Choice[] {
  if (job === undefined || board === undefined || job.endedAt !== undefined) return [];
  // Who is held can be let go on also while nobody of them works.
  if (!screen.controls || (!board.held && !isHeldBy(job, screen.controls))) return [];
  const who = goOnBeside(screen, job).some((one) => isHeldBy(one, screen.controls))
    ? "all teams"
    : "the team";
  return [
    board.held
      ? actChoice(
          "hold",
          `Let ${who} go on`,
          ["You hold it: no new task begins", "You hold it", ""],
          "hold",
          room,
        )
      : actChoice(
          "hold",
          `Hold ${who}`,
          ["No new task begins, who works goes on", "No new task begins", ""],
          "hold",
          room,
        ),
  ];
}

/** The teams of earlier messages: the rows below the message box have only those that run. */
function everythingChoice({ screen, room }: Paper, job: Job): readonly Choice[] {
  const earlier = screen.view.page.back === undefined ? screen.jobs.earlier() : [];
  const others = earlier.filter(({ id }) => id !== job.id).length;
  return others === 0
    ? []
    : [
        actChoice(
          EVERYTHING,
          "Everything in this chat",
          [`${plainNumber(others)} from earlier`],
          { page: { is: "everything" } },
          room,
        ),
      ];
}
const EVERYTHING = "everything";

/** What they told each other, which files they changed, earlier teams, how the list is sorted, and the ways to hold and to stop it. */
function jobActs(paper: Paper, about: About, order: readonly Choice[] = []): readonly Choice[] {
  const { screen, room } = paper;
  const { job, board } = about;
  if (job === undefined) return [];
  const index = indexOf(job);
  const acts: Choice[] = [];
  if (job.endedAt !== undefined && job.kind === "swarm" && screen.takesWords) {
    const missing = [
      ...(index.byState.get("failed") ?? []),
      ...(index.byState.get("stopped") ?? []).filter((agent) => !byYou(agent)),
    ];
    if (missing.length > 0)
      acts.push(
        actChoice(
          "retry missing",
          missing.length === 1
            ? "Finish the 1 that is missing"
            : `Finish the ${plainNumber(missing.length)} that are missing`,
          [
            `Puts ${namesOf(
              missing.map(({ name }) => displayAgentName(name)),
              3,
            )} into your message box`,
            "Puts the missing parts into your message box",
          ],
          { retry: missing },
          room,
        ),
      );
  }
  acts.push(...swarmActs(paper, job));
  if (board !== undefined) {
    // Above what they told each other: from the first row up that one stays where it was.
    if (hasTalk(board))
      acts.push(
        actChoice(
          "talk",
          SAVE_OR_SHORTEN,
          [countOf(board.feed.said.length, "message")],
          { page: { is: "talk", of: job.open } },
          room,
        ),
      );
    const talk = lastTalk(board, index.byId);
    if (talk !== undefined) {
      const who = `${displayAgentName(board.nameOf(talk.from))} to ${displayAgentName(board.nameOf(talk.to[0] ?? ""))}`;
      const said = firstSentence(withoutSigns(talk.text));
      acts.push(
        actChoice("messages", "What they told each other", [`${who}: ${said}`], "messages", room),
      );
    }
    const files = [...board.writers].filter(([, who]) => who.size > 0).map(([file]) => file);
    if (files.length > 0)
      acts.push(
        actChoice(
          "files",
          "Files they changed",
          [namesOf(files.reverse()), countOf(files.length, "file")],
          "files",
          room,
        ),
      );
  }
  return [
    ...acts,
    ...everythingChoice(paper, job),
    ...order,
    ...holdChoice(paper, about),
    ...stopChoice(paper, about),
  ];
}

/** To speak to all agents of a swarm that works, and to add some: both are typed in the message box. */
function swarmActs({ screen, room }: Paper, job: Job): readonly Choice[] {
  const id = screen.takesWords && job.endedAt === undefined ? screen.jobs.swarmId?.(job) : undefined;
  if (id === undefined) return [];
  const into = (line: string): readonly string[] => [`Puts ${line} into your message box`, "In your message box", ""];
  return [
    actChoice(
      "tell swarm",
      "Tell all of them something",
      into(`/swarm steer ${id}`),
      { line: `/swarm steer ${id} ` },
      room,
    ),
    actChoice(
      "add agents",
      "Add an agent",
      into(`/swarm add ${id}`),
      { line: `/swarm add ${id} ` },
      room,
    ),
  ];
}

function swarmPage(paper: Paper, about: About & { readonly job: Job }): Content {
  const { screen, room, isAiry } = paper;
  const { job, board } = about;
  const { search } = screen.view.page;
  const around: Around = {
    board,
    now: screen.now,
    model: screen.model,
    states: statesOf(job),
  };
  const { page: view } = screen.view;
  const placed = placedOf(job);
  const acts = jobActs(paper, about, orderChoice(paper, job, placed));
  const width = widthSentence(job);
  const head: readonly Laid[] = [
    ...(isAiry ? sentence(job.about, room, 1) : []),
    { row: countPieces(job.numbers) },
    ...(width !== "" && (isAiry || job.numbers.whyFewer !== undefined)
      ? wrap(width, room, 2).map((text): Laid => ({ row: [{ text, tone: "soft" }] }))
      : []),
  ];
  const swarmId = job.endedAt === undefined ? screen.jobs.swarmId?.(job) : undefined;
  const spent = spentOn(job, board, screen);
  const right = swarmId === undefined ? spent : `${swarmId} · ${spent}`;
  const hasOrder = isOrdered(view);
  const parts = search === "" && !hasOrder ? partsOf(job) : undefined;
  if (parts !== undefined) return largePage(paper, about, placed, parts, { right, head, acts });
  const index = indexOf(job);
  const columns = listColumns(
    index.widestName === "" ? [] : [index.widestName],
    room,
    board?.planPays !== true && index.hasUsd,
    index.hasTokens,
  );
  const unnamed = Math.max(0, job.numbers.all - placed.length);
  const list = listedAs(index, view, around);
  const top = hasOrder
    ? [{ row: countPieces(job.numbers) }, orderLine(view, list.placed.length, placed.length)]
    : head;
  const space = paper.space(top.length, acts.length, true);
  const page = job.open;
  const items =
    search === "" && !hasOrder
      ? agentItems(page, placed, unnamed, space, around, columns)
      : searchedIn(list, search).map(({ agent }) => agentChoice(page, agent, around, columns));
  return {
    right,
    head: search === "" ? top : [searchLine(view, items.length, placed.length)],
    ...(search === "" && !hasOrder && job.numbers.all > 1 ? { bar: job.numbers } : {}),
    columns: heads(columns),
    items: items.length === 0 ? [heading(search === "" ? NOBODY_IN_STATE : NOBODY_FOUND)] : items,
    acts: search === "" ? acts : [],
    first: firstOf(items),
    hasPeek: isAiry,
    peekAround: around,
    canSearch: search !== "" || placed.length > space,
  };
}

/** Whoever needs you, whoever failed, else the first that works: what is over, or has not begun, is rarely what one wants to open. */
const firstOf = (items: readonly Item[]): string | undefined => {
  const choices = items.filter(isChoice);
  return (["needs you", "failed", "working"] as const)
    .map((state) =>
      choices.find(({ agent, of }) => {
        const one = agent ?? of?.[0];
        return one !== undefined && agentStateOf(one) === state;
      }),
    )
    .find((choice) => choice !== undefined)?.key;
};

const NOBODY_FOUND = "Nobody has this name or this job.";
const NOBODY_IN_STATE = "Nobody is in this state now.";
const searchedIn = (list: Listed, search: string): readonly Placed[] =>
  search === ""
    ? list.placed
    : foundIn((list.searchEntries ??= searchEntriesOf(list.placed)), search);
const searchLine = ({ search, only }: JobView, found: number, all: number): Laid => ({
  row: [
    { text: "Names with ", tone: "soft" },
    { text: search, bold: true },
    // Whoever is not found may only be in another state.
    ...(only === undefined ? [] : [{ text: ` · Only ${only}`, bold: true }]),
    { text: ` · ${plainNumber(found)} of ${plainNumber(all)}`, tone: "soft" },
  ],
});

/** So many stand by name under `Just done` and `Working now`. */
const NAMED = 4;
const SECTIONS_FROM_ROWS = 40;

function largePage(
  paper: Paper,
  { job, board }: About & { readonly job: Job },
  placed: readonly Placed[],
  parts: NonNullable<ReturnType<typeof partsOf>>,
  rest: Pick<Content, "right" | "head" | "acts">,
): Content {
  const { screen, room, isAiry } = paper;
  const around: Around = {
    board,
    now: screen.now,
    model: screen.model,
    states: statesOf(job),
  };
  const page = job.open;
  const index = indexOf(job);
  const inState = (state: AgentState): readonly TeamHelper[] => index.byState.get(state) ?? [];
  const far = (part: (typeof parts)[number]): string => `of ${plainNumber(part.numbers.all)} done`;
  const doneCells = Math.max(...parts.map(({ numbers }) => cells(plainNumber(numbers.done))));
  const farCells = Math.max(...parts.map((part) => cells(far(part)))) + doneCells + 1;
  const isWide = room >= WIDE_FROM;
  const columns = columnsFor(
    parts.map(({ name }) => name),
    room,
    { least: isWide ? 13 : 9, stateCells: isWide ? Math.max(16, farCells + 3) : 11 },
  );
  const lineAt = columns.state + farCells + (isWide ? 3 : 4);
  const failed = inState("failed");
  const cutOff = inState("stopped").filter((agent) => !byYou(agent));
  const group = (state: "failed" | "stopped", of: readonly TeamHelper[]): readonly Choice[] =>
    of.length === 0
      ? []
      : of.length === 1
        ? [agentChoice(page, of[0]!, around, columns)]
        : [groupChoice(page, state, of, state, reasonForms(byReason(of)), columns)];
  const top = [
    ...inState("needs you").map((agent) => agentChoice(page, agent, around, columns)),
    ...group("failed", failed),
    ...group("stopped", cutOff),
  ];
  const largest = Math.max(...parts.map(({ numbers }) => numbers.all));
  const now = parts.map(({ numbers }) => partNow(numbers));
  const nowCells = Math.max(0, ...now.map((one) => cells(one?.text ?? "")));
  const lineRoom = Math.max(0, Math.min(64, room - lineAt - nowCells - 2));
  const rows = parts.map((part, index): Item => {
    const { name, numbers, agents: of } = part;
    const right = now[index];
    const line = lineRoom < 8 ? [] : partLine(numbers, largest, lineRoom);
    const row = (): readonly Row[] => {
      const done = plainNumber(numbers.done);
      const before = lay(
        [
          { at: 0, text: nameIn(name, columns.state - 1), bold: true },
          { at: columns.state + doneCells - cells(done), text: done },
          { at: columns.state + doneCells + 1, text: far(part), tone: "soft" },
        ],
        room,
      );
      const used = columns.state + doneCells + 1 + cells(far(part));
      const lineCells = line.reduce((sum, { text }) => sum + cells(text), 0);
      const end = right === undefined ? 0 : room - cells(right.text);
      const at = lineCells === 0 ? used : lineAt + lineCells;
      return [
        [
          ...before,
          ...(lineCells === 0 ? [] : [{ text: " ".repeat(lineAt - used) }, ...line]),
          ...(right === undefined || end - at < 1 ? [] : [{ text: " ".repeat(end - at) }, right]),
        ],
      ];
    };
    return of === undefined
      ? { laid: { row: row()[0]! } }
      : {
          key: `some part:${name}`,
          opens: { page: { is: "some", of: page, which: `part:${name}` } },
          enter: `opens ${name}`,
          rows: row,
        };
  });
  const items: Item[] = [...top, ...(top.length > 0 ? ["gap" as const] : []), ...rows];
  const free = paper.space(rest.head.length, rest.acts.length) - items.length;
  // Two headings, and an empty row before each.
  const each =
    screen.rows >= SECTIONS_FROM_ROWS && isAiry ? Math.min(NAMED, Math.floor((free - 4) / 2)) : 0;
  if (each > 0) {
    const marked = screen.view.page.marked;
    const section = (title: string, from: readonly TeamHelper[]): void => {
      if (from.length === 0) return;
      const shown = from.slice(0, each);
      // Whoever is marked keeps a row here while others begin or end.
      const held = from.find(({ id }) => id === marked);
      if (held !== undefined && !shown.includes(held)) shown[shown.length - 1] = held;
      items.push(
        "gap",
        heading(title),
        ...shown.map((agent) => agentChoice(page, agent, around, columns)),
      );
    };
    const pick = (
      from: readonly TeamHelper[],
      by: (agent: TeamHelper) => number,
    ): readonly TeamHelper[] => {
      const topSome = newestOf(from, each, by);
      const held = marked === undefined ? undefined : index.byId.get(marked);
      if (held !== undefined && from.includes(held) && !topSome.includes(held))
        return [...topSome, held];
      return topSome;
    };
    section(
      "Just done",
      pick(inState("done"), ({ endedAt = 0 }) => endedAt),
    );
    section("Working now", pick(inState("working"), beganAt));
  }
  return { ...rest, ...(job.numbers.all > 1 ? { bar: job.numbers } : {}), items, canSearch: true };
}

/** The agents of one part, of one state, or those that one of them has put to work: looked for once for each count of the job. */
function sliceOf(job: Job | undefined, which: string, around: Around): SomeSlice {
  const [kind = "", ...more] = which.split(":");
  const name = more.join(":");
  if (job === undefined)
    return {
      placed: [],
      numbers: numbersFor([], around),
      unnamed: 0,
      hasUsd: false,
      hasTokens: false,
      widestName: "",
      ordered: new Map(),
    };
  const index = indexOf(job);
  const cached = index.some.get(which);
  if (cached !== undefined) return cached;
  let of: Iterable<TeamHelper> = [];
  let partWhole: number | undefined;
  if (kind === "part") {
    const foundPart = partsOf(job)?.find((part) => part.name === name);
    of = foundPart?.agents?.() ?? [];
    partWhole = foundPart?.numbers.all;
  } else if (kind === "below") {
    const boss = index.byId.get(name);
    of = boss === undefined ? [] : [...agentsBelow(boss)].reverse();
  } else {
    const bucket = index.byState.get(kind as AgentState) ?? [];
    of = name === "" ? bucket : bucket.filter((agent) => reasonOf(agent) === name);
  }
  const placed = inOrder(of);
  let hasUsd = false;
  let hasTokens = false;
  let widestName = "";
  let widestCells = 0;
  const agents: TeamHelper[] = [];
  for (const { agent } of placed) {
    agents.push(agent);
    if (!hasUsd && usdOf(agent) !== undefined) hasUsd = true;
    if (!hasTokens && agentTokens(agent) !== undefined) hasTokens = true;
    if (widestCells < 28) {
      const shown = displayAgentName(agent.name);
      const width = cells(shown);
      if (width > widestCells) {
        widestCells = width;
        widestName = shown;
      }
    }
  }
  const own = numbersFor(agents, around);
  const whole = partWhole ?? own.all;
  const unnamed = Math.max(0, whole - own.all);
  const built: SomeSlice = {
    placed,
    numbers: { ...own, all: whole, waiting: own.waiting + unnamed },
    unnamed,
    hasUsd,
    hasTokens,
    widestName,
    ordered: new Map(),
  };
  index.some.set(which, built);
  return built;
}

/** One part of a large swarm, those that failed for one reason, those that wait, or the agents of one of them. */
function somePage(
  paper: Paper,
  at: Extract<PageAt, { is: "some" }>,
  { job, board }: About,
): Content {
  const { screen, room, isAiry } = paper;
  const { page: view } = screen.view;
  const { search } = view;
  const around: Around = {
    board,
    now: screen.now,
    model: screen.model,
    states: statesOf(job),
  };
  const [kind = "", ...more] = at.which.split(":");
  const name = more.join(":");
  const slice = sliceOf(job, at.which, around);
  const { placed, numbers, unnamed } = slice;
  const isMixed = kind === "part" || kind === "below";
  const hasOrder = isOrdered(view);
  const listed = listedAs(slice, view, around);
  const head: readonly Laid[] = isMixed
    ? [
        { row: countPieces(numbers) },
        ...(hasOrder ? [orderLine(view, listed.placed.length, placed.length)] : []),
      ]
    : [
        {
          row: joined([
            [
              {
                text: `${countOf(placed.length, AGENT)} ${kind}`,
                tone: STATE_TONES[kind as "failed"],
              },
            ],
            ...(name === "" ? [] : [[{ text: name }]]),
          ]),
        },
      ];
  const columns = listColumns(
    slice.widestName === "" ? [] : [slice.widestName],
    room,
    board?.planPays !== true && slice.hasUsd,
    slice.hasTokens,
  );
  // Those of one state, or with one reason, are few and alike.
  const acts = isMixed && search === "" ? orderChoice(paper, job, placed) : [];
  const space = paper.space(head.length, acts.length, true);
  const page = job?.open ?? at.of;
  const list = searchedIn(listed, search);
  const single = ({ agent, inset }: Placed): Choice =>
    agentChoice(page, agent, around, columns, inset);
  return {
    head: search === "" ? head : [searchLine(view, list.length, placed.length)],
    columns: heads(columns),
    items:
      search === "" && isMixed && !hasOrder
        ? agentItems(page, list, unnamed, space, around, columns)
        : list.length === 0
          ? [
              heading(
                search !== "" ? NOBODY_FOUND : hasOrder ? NOBODY_IN_STATE : "Nobody is left here.",
              ),
            ]
          : list.map(single),
    acts,
    hasPeek: isAiry,
    peekAround: around,
    canSearch: search !== "" || placed.length > space,
  };
}

/** `2 of 5 steps done`, and who works on them. */
function stepCounts(job: Job): Row {
  const { steps = [], numbers, kind, about } = job;
  const count = (state: string): number => steps.filter((one) => one.state === state).length;
  const say = (many: number, text: string, tone: Tone, bold = false): Row =>
    many === 0 ? [] : [{ text, tone, ...(bold ? { bold: true } : {}) }];
  const asks = Math.max(numbers.needsYou, count("needs you"));
  const working = numbers.working + (numbers.again ?? 0);
  const order = kind === "plan" ? /^\p{L}+ steps(,.*)$/u.exec(about)?.[1] : undefined;
  return joined([
    ...(order === undefined
      ? []
      : [[{ text: `${countOf(steps.length, "step")}${order}`, tone: "soft" as const }]]),
    say(asks, `${plainNumber(asks)} ${asks === 1 ? "needs" : "need"} you`, "need", true),
    say(count("failed"), `${plainNumber(count("failed"))} failed`, "bad"),
    say(working, `${countOf(working, AGENT)} working`, "text"),
    say(count("stopped"), `${plainNumber(count("stopped"))} stopped`, "soft"),
    [
      {
        text: `${plainNumber(count("done"))} of ${countOf(steps.length, "step")} done`,
        tone: "soft",
      },
    ],
  ]);
}

const stepTime = ({ since, endedAt, state }: JobStep, now: number): string =>
  since === undefined || state === "waiting" ? "" : teamClock((endedAt ?? now) - since);

/** A workflow or a plan: all its steps by name. */
function stepsPage(paper: Paper, about: About & { readonly job: Job }): Content {
  const { screen, room, isAiry } = paper;
  const { job, board } = about;
  const { steps = [] } = job;
  const isWide = room >= WIDE_FROM;
  const columns = columnsFor(
    steps.map(({ name }) => name),
    room,
    { least: isWide ? 26 : 22, stateCells: isWide ? 12 : 11 },
  );
  const around: Around = { board, now: screen.now, model: screen.model, states: statesOf(job) };
  const items = steps.map((step): Choice => {
    const { id, name, state, agent } = step;
    const helper = agent === undefined ? undefined : board?.helper(agent);
    const asks = helper?.needs !== undefined && helper.end === undefined;
    const time = stepTime(step, screen.now);
    const liveSaid =
      helper !== undefined && (state === "working" || asks)
        ? fitted(activityForms(helper, around), columns.timeEnds - columns.what - TIME_CELLS - 1)
        : "";
    const said = capital(step.now ?? (liveSaid !== "" ? liveSaid : (step.found ?? "")));
    const end = columns.timeEnds - Math.max(TIME_CELLS, cells(time)) - 1 - columns.what;
    return {
      key: `step ${id}`,
      ...(helper === undefined ? {} : { agent: helper }),
      opens: asks
        ? "question"
        : {
            page:
              agent === undefined
                ? { is: "step", of: job.open, id }
                : { is: "agent", of: job.open, id: agent },
          },
      enter: asks || state === "needs you" ? "opens its question" : "opens this step",
      rows: () => [
        lay(
          [
            { at: 0, text: nameIn(name, columns.state - 1), bold: true },
            {
              at: columns.state,
              text: state,
              tone: STATE_TONES[state],
              bold: state === "needs you",
            },
            {
              at: columns.what,
              text: state === "needs you" ? fit(said, end) : fitted([said], end),
            },
            endAt(columns.timeEnds, time),
          ],
          room,
        ),
      ],
    };
  });
  const first = (["needs you", "failed", "working"] as const)
    .map((state) => steps.find((step) => step.state === state))
    .find((step) => step !== undefined);
  const saysOrder = job.kind === "plan" && /^\p{L}+ steps,/u.test(job.about);
  const doneSteps = steps.filter((step) => step.state === "done").length;
  const stepBar: JobNumbers | undefined =
    steps.length > 1 ? { ...job.numbers, all: steps.length, done: doneSteps } : undefined;
  return {
    right: spentOn(job, board, screen),
    head: [
      ...(isAiry && job.about !== "" && !saysOrder && job.kind === "plan"
        ? sentence(job.about, room, 1)
        : []),
      { row: stepCounts(job) },
    ],
    ...(stepBar === undefined ? {} : { bar: stepBar }),
    items: items.length === 0 ? [heading("Its steps are not known yet.")] : items,
    first: first === undefined ? undefined : `step ${first.id}`,
    acts: jobActs(paper, about),
    hasPeek: isAiry && steps.some((step) => step.agent !== undefined),
    peekAround: around,
  };
}

/** A step that no agent does, or whose agent is not known: what it does, what came out, or what it asks. */
function stepPage(paper: Paper, at: Extract<PageAt, { is: "step" }>, { job }: About): Content {
  const { screen, room } = paper;
  const step = job?.steps?.find(({ id }) => id === at.id);
  if (step === undefined)
    return { head: [], items: [heading("This step is not there any more.")], acts: [] };
  const time = stepTime(step, screen.now);
  const command =
    step.asks?.command.trim() ??
    (step.state === "needs you" && step.found?.startsWith("/") ? step.found.trim() : undefined);
  const said: string[] = [];
  for (const raw of [
    step.now,
    step.asks?.text.trim(),
    command !== undefined && step.found?.trim() === command ? undefined : step.found,
  ]) {
    if (raw === undefined || raw === "") continue;
    if (!said.includes(raw)) said.push(raw);
  }
  const commandItems: Item[] = [];
  if (command !== undefined) {
    const bracketed = /^(\/\S+\s+\S+)\s+\[(--reject[^\]]*)\]$/u.exec(command);
    commandItems.push("gap", heading("Answer in the chat:"));
    if (bracketed !== null) {
      commandItems.push(
        words([
          { text: "Approve  ", tone: "good" },
          { text: bracketed[1]!, bold: true },
        ]),
        words([{ text: "Reject   ", tone: "soft" }, { text: `${bracketed[1]!} ${bracketed[2]!}` }]),
      );
    } else {
      commandItems.push(words([{ text: command, bold: true }]));
    }
  }
  return {
    right: joined([
      [
        {
          text: step.state,
          tone: STATE_TONES[step.state],
          ...(step.state === "needs you" ? { bold: true } : {}),
        },
      ],
      ...(time === "" ? [] : [[{ text: time, tone: "soft" as const }]]),
    ]),
    head: [],
    items:
      said.length === 0 && commandItems.length === 0
        ? [
            heading(
              step.state === "waiting"
                ? "It begins when the steps before it are done."
                : "Nothing is known of it yet.",
            ),
          ]
        : [
            ...said.flatMap((text) =>
              wrap(capital(text!), room).map((line) =>
                words([
                  { text: line, ...(step.state === "failed" ? { tone: "bad" as const } : {}) },
                ]),
              ),
            ),
            ...commandItems,
          ],
    acts: [],
  };
}

// ---- One agent

/** `Read        src/checkout.js                                            340 lines`: full-width step row. */
function stepRow(step: TeamStep, now: number, room: number): Row {
  const thingAt = room >= WIDE_FROM ? 12 : 10;
  const runs = step.endedAt === undefined;
  const [verb = "", ...rest] = (runs ? step.words.doing : step.words.did).split(" ");
  const thing = [...rest, step.words.subject].join(" ").trim();
  const result =
    step.ok === false
      ? "failed"
      : runs
        ? teamClock(now - step.at)
        : (step.lines ?? 0) > 0
          ? countOf(step.lines ?? 0, "line")
          : "";
  const resultCells = cells(result);
  const most = room - thingAt - (resultCells === 0 ? 0 : resultCells + 2);
  const shown = fitted([thing], Math.max(1, most));
  const tone = step.ok === false ? ("bad" as const) : runs ? undefined : ("soft" as const);
  return lay(
    [
      { at: 0, text: capital(verb), tone },
      { at: thingAt, text: shown, bold: runs },
      ...(result === ""
        ? []
        : [
            {
              at: Math.max(thingAt + cells(shown) + 2, room - resultCells),
              text: result,
              tone: step.ok === false ? ("bad" as const) : ("soft" as const),
            },
          ]),
    ],
    room,
  );
}

const SAID: Readonly<Record<string, readonly [mine: string, others: string]>> = {
  question: ["Asked", "Question"],
  answer: ["Answered", "Answer"],
  said: ["You", "You"],
  needs: ["Asked you", "Asked you"],
  allowed: ["You said", "You said"],
};

/** The steps of an agent and what it said and heard, as they came. */
function lifeItems(
  agent: TeamHelper,
  board: TeamBoardModel | undefined,
  now: number,
  room: number,
): readonly Item[] {
  const thingAt = room >= WIDE_FROM ? 12 : 10;
  const life =
    board === undefined ? agent.steps.map((step) => ({ at: step.at, step })) : lifeOf(board, agent);
  const items: Item[] = [];
  if (agent.stepCount > agent.steps.length) items.push(heading("Older steps are no longer kept"));
  for (const one of life) {
    const { step } = one;
    if (step !== undefined && board === undefined) {
      items.push(words(stepRow(step, now, room)));
      continue;
    }
    if (step !== undefined) {
      items.push({
        key: `step ${step.id}`,
        opens: { step: step.id, of: agent.id },
        enter: "shows what it gave",
        rows: () => [stepRow(step, now, room)],
      });
      continue;
    }
    const message = "message" in one ? one.message : undefined;
    const said = message === undefined ? undefined : SAID[message.kind];
    if (message === undefined || said === undefined || board === undefined) continue;
    const isIts = message.from === agent.id;
    const other = displayAgentName(board.nameOf(isIts ? (message.to[0] ?? "") : message.from));
    const who = message.kind === "question" || message.kind === "answer" ? `${other}: ` : "";
    items.push({
      key: `message ${message.no}`,
      opens: { message: message.no },
      enter: "shows all of it",
      rows: () => [
        lay(
          [
            { at: 0, text: said[isIts ? 0 : 1], tone: "soft" },
            { at: thingAt, text: `${who}${firstSentence(withoutSigns(message.text))}` },
          ],
          room,
        ),
      ],
    });
  }
  return items;
}

const FOUND_ROWS = 6;

/** How it ended, below its steps: why it failed, or what it found. */
function endItems(
  agent: TeamHelper,
  board: TeamBoardModel | undefined,
  room: number,
  isAiry: boolean,
  foundRows = FOUND_ROWS,
): readonly Item[] {
  const thingAt = room >= WIDE_FROM ? 12 : 10;
  const state = agentStateOf(agent);
  if (agent.end === undefined) return [];
  const result =
    board === undefined
      ? undefined
      : lastOf(board.feed.kept, ({ from, kind }) => from === agent.id && kind === "result");
  if (state === "failed" || state === "stopped") {
    const lines = wrap(byYou(agent) ? "By you" : reasonOf(agent), room - thingAt, 3);
    return [
      "gap",
      ...lines.map((text, index) =>
        words(
          lay(
            [
              { at: 0, text: index === 0 ? capital(state) : "", tone: STATE_TONES[state] },
              { at: thingAt, text },
            ],
            room,
          ),
        ),
      ),
      ...(state === "stopped" && result !== undefined ? [heading("Its result came later")] : []),
    ];
  }
  const text = result === undefined ? (agent.sentence ?? "") : withoutSigns(result.text);
  const lines = wrap(text, room).filter((line) => line.trim() !== "");
  if (lines.length === 0) return ["gap", heading("It gave no words")];
  const most = isAiry ? foundRows : FOUND_ROWS / 2;
  const shown = lines.length <= most ? lines : lines.slice(0, most - 1);
  const rows = (): readonly Row[] => [
    ...shown.map((line): Row => [{ text: line }]),
    ...(shown.length === lines.length
      ? []
      : [
          [
            {
              text: `and ${countOf(lines.length - shown.length, "more line")}`,
              tone: "soft" as const,
            },
          ],
        ]),
  ];
  return [
    "gap",
    heading("What it found"),
    ...(result === undefined
      ? rows().map(words)
      : [
          {
            key: "found",
            opens: { message: result.no },
            enter: "shows all of it",
            rows,
          } satisfies Choice,
        ]),
    ...(agent.end === "unconfirmed" ? [heading("Omega could not check this result")] : []),
  ];
}

function agentUsageDetail(
  agent: TeamHelper,
  fallbackModel: string | undefined,
): string | undefined {
  const parts: string[] = [];
  if ((agent.tries ?? 1) > 1) parts.push(`try ${plainNumber(agent.tries!)}`);
  if (agent.stepCount > 0) parts.push(countOf(agent.stepCount, "step"));
  const tokens = agentTokens(agent);
  if (tokens !== undefined && agent.tokens !== undefined) {
    const { input, output } = agent.tokens;
    parts.push(
      input > 0 && output > 0
        ? `${tokens} tokens (${tokenCount(input)} in, ${tokenCount(output)} out)`
        : `${tokens} tokens`,
    );
  }
  const ownModelDiffers =
    agent.model !== undefined &&
    (fallbackModel === undefined || modelSaid(agent.model) !== modelSaid(fallbackModel));
  const model = agent.model ?? fallbackModel;
  if (model !== undefined && (parts.length > 0 || ownModelDiffers)) parts.push(modelSaid(model));
  return parts.length === 0 ? undefined : parts.join(" · ");
}

function agentPage(
  paper: Paper,
  { job, board, agent }: About & { readonly agent: TeamHelper },
): Content {
  const { screen, room, isAiry } = paper;
  const { now } = screen;
  const around: Around = { board, now, model: screen.model, states: statesOf(job) };
  const state = stateIn(agent, around);
  const time = agentTime(agent, now);
  const tokens = agentTokens(agent);
  const usd = board?.planPays === true ? undefined : usdOf(agent);
  const below = [...agentsBelow(agent)];
  const wait = modelWaitOf(agent, around);
  const silence = silenceOf(agent, around);
  const liveWait = silence ?? wait;
  const page = job?.open;
  const thingAt = room >= WIDE_FROM ? 12 : 10;
  const writers = new Set<string>();
  const changedFiles = [...agent.changed];
  if (board !== undefined)
    for (const file of changedFiles)
      for (const other of board.writers.get(file) ?? [])
        if (other !== agent) writers.add(`${displayAgentName(other.name)} changes ${file} too`);
  const detail = isAiry ? agentUsageDetail(agent, screen.model) : undefined;
  const facts: readonly Item[] = [
    // Beside the chat it is called by its task: what kind of agent it is stands only here.
    ...(agent.role === undefined || !isBackgroundTask(agent)
      ? []
      : [heading(`Kind of agent: ${agent.role}`)]),
    ...(changedFiles.length === 0
      ? []
      : [
          words(
            lay(
              [
                { at: 0, text: "Changed", tone: "soft" },
                {
                  at: thingAt,
                  text: fitted(
                    [namesOf(changedFiles, 5), countOf(changedFiles.length, "file")],
                    room - thingAt,
                  ),
                },
              ],
              room,
            ),
          ),
        ]),
    ...[...writers].slice(0, 2).map((text) => words([{ text }])),
    ...(detail === undefined
      ? []
      : [
          words(
            lay(
              [
                { at: 0, text: "Details", tone: "soft" },
                { at: thingAt, text: fit(detail, room - thingAt), tone: "soft" },
              ],
              room,
            ),
          ),
        ]),
    ...(board?.treeOnly === true
      ? [heading("What it does and says does not reach this window.")]
      : []),
  ];
  const items: Item[] = [
    ...facts,
    ...(facts.length > 0 ? ["gap" as const] : []),
    ...lifeItems(agent, board, now, room),
  ];
  const hasRunningStep = agent.steps.some(({ endedAt }) => endedAt === undefined);
  if (
    agent.steps.length === 0 &&
    agent.end === undefined &&
    liveWait === undefined &&
    board?.treeOnly !== true
  )
    items.push(
      heading(
        hasBegun(agent) && state !== "waiting"
          ? agent.activity !== undefined
            ? capital(agent.activity.text)
            : "Working on its task"
          : fitted(whatForms(agent, around), room),
      ),
    );
  else if (liveWait !== undefined) items.push(heading(liveWait));
  else if (
    !hasRunningStep &&
    agent.end === undefined &&
    agent.activity !== undefined &&
    agent.activity.at >= (agent.steps.at(-1)?.endedAt ?? 0)
  )
    items.push(heading(capital(agent.activity.text)));
  if (below.length > 0 && page !== undefined)
    items.push("gap", {
      key: "below",
      of: below,
      opens: { page: { is: "some", of: page, which: `below:${agent.id}` } },
      enter: "shows them",
      rows: () => [
        [
          { text: `Its ${countOf(below.length, AGENT)}`, bold: true },
          { text: "   " },
          ...countPieces(numbersFor(below)),
        ],
      ],
    });
  const foundRows = isAiry
    ? Math.min(18, Math.max(FOUND_ROWS, Math.floor(screen.height * 0.38)))
    : FOUND_ROWS;
  items.push(...endItems(agent, board, room, isAiry, foundRows));
  // One that stands for itself has no page of a swarm above it, which would lead to the earlier ones.
  const isAlone = job?.kind === "agent";
  const acts = [
    ...agentActs(paper, { job, board, agent }),
    ...(isAlone ? everythingChoice(paper, job) : []),
  ];
  const rightRow = joined([
    [
      {
        text: state,
        tone: STATE_TONES[state],
        ...(state === "needs you" ? { bold: true } : {}),
      },
    ],
    ...(time === "" ? [] : [[{ text: time, tone: "soft" as const }]]),
    ...(tokens === undefined ? [] : [[{ text: tokens, tone: "soft" as const }]]),
    ...(usd === undefined ? [] : [[{ text: money(usd), tone: "soft" as const }]]),
    ...(isAlone ? limitWords(screen, board) : []).map((text): Row => [{ text, tone: "soft" }]),
  ]);
  const hasPreviewableStep =
    isAiry && agent.steps.some((step) => step.output !== undefined || step.endedAt === undefined);
  return {
    right: rightRow,
    head: sentence(agent.task, room, isAiry ? 4 : 2),
    items,
    first:
      acts.find(
        ({ key, opens }) =>
          opens !== "stop agent" &&
          opens !== "stop message" &&
          opens !== "pause" &&
          key !== EVERYTHING,
      )?.key ?? items.filter(isChoice).at(-1)?.key,
    acts,
    ...(hasPreviewableStep ? { stepPreviewAgent: agent } : {}),
  };
}

/** Only what one can really do with it. */
function agentActs(
  { screen, room }: Paper,
  {
    board,
    agent,
  }: {
    readonly job: Job | undefined;
    readonly board: TeamBoardModel | undefined;
    readonly agent: TeamHelper;
  },
): readonly Choice[] {
  const { controls, takesWords } = screen;
  if (agent.needs !== undefined && agent.end === undefined)
    return [
      actChoice(
        "question",
        "Open its question",
        [fit(agent.needs.what, room - ACT_AT)],
        "question",
        room,
      ),
    ];
  const isPaused = agent.paused === true;
  const pause = isPaused
    ? actChoice(
        "pause",
        "Let it go on",
        ["You paused it: it begins no other task", "You paused it", ""],
        "pause",
        room,
      )
    : actChoice(
        "pause",
        "Pause it",
        ["It ends this task and begins no other one", "It begins no other task", ""],
        "pause",
        room,
      );
  if (agent.end !== undefined) {
    const state = agentStateOf(agent);
    // A paused agent is often done with its task: it can still be let begin the next one.
    const goesOn =
      isPaused && board !== undefined && board.endedAt === undefined && isReachable(agent, controls)
        ? [pause]
        : [];
    return (state === "failed" || state === "stopped") && takesWords && agent.task !== ""
      ? [
          actChoice(
            "again",
            "Do this part again",
            ["Puts the words into your message box", ""],
            "again",
            room,
          ),
          ...goesOn,
        ]
      : goesOn;
  }
  if (board === undefined || agent.stoppedBy !== undefined) return [];
  const isReached = isReachable(agent, controls);
  const others = openHelpers(board) > 1;
  return [
    ...(isReached
      ? [
          actChoice(
            "write",
            "Write to it",
            ["It reads your words after this step", ""],
            "write",
            room,
          ),
          pause,
        ]
      : []),
    ...(isReached || isBackgroundTask(agent)
      ? [
          actChoice(
            "stop agent",
            others ? "Stop only this one" : "Stop it",
            [others ? "All others keep working" : "Omega asks you first", ""],
            "stop agent",
            room,
          ),
        ]
      : []),
  ];
}

// ---- All of them

const KIND_FROM = 94;

/** Whoever of `job` has waited for you the longest. */
function askerOf(job: Job): TeamHelper | undefined {
  let first: TeamHelper | undefined;
  for (const agent of job.agents())
    if (
      agentStateOf(agent) === "needs you" &&
      (first === undefined || (agent.needs?.at ?? 0) < (first.needs?.at ?? 0))
    )
      first = agent;
  return first;
}

/** Everything that runs in the chat, and what ran in it before. */
function everythingPage({ screen, room }: Paper): Content {
  const { jobs, sum } = screen.jobs.now();
  const earlier = screen.jobs.earlier();
  const showsKind = room >= KIND_FROM;
  const columns = columnsFor(
    [...jobs, ...earlier].map(({ name }) => name),
    room,
    { least: showsKind ? 19 : 15, stateCells: 13 },
  );
  const around: Around = { now: screen.now, model: screen.model };
  const state = columns.state + (showsKind ? 16 : 0);
  const what = state + 13;
  const choice = (job: Job): Choice => {
    const { is, words: said } = jobStateWords(job);
    const asks = is === "needs you" ? askerOf(job) : undefined;
    const [only] = job.kind === "agent" ? job.agents() : [];
    const says = job.endedAt === undefined ? job.now : job.outcome;
    const does = says === undefined ? "" : "does" in says ? says.does : says.says;
    const forms =
      (asks ?? only) !== undefined
        ? whatForms((asks ?? only)!, around).map((form) =>
            asks === undefined || job.kind === "agent" || form === ""
              ? form
              : `${displayAgentName(asks.name)}: ${form}`,
          )
        : says === undefined
          ? [capital(job.about)]
          : says.who === job.name || says.who === "" || job.kind === "command"
            ? [does]
            : [`${displayAgentName(says.who)}: ${does}`, does];
    const { done, rest, failed } = jobFar(job, screen.now);
    const far = `${done === undefined ? "" : `${done} `}${rest}${failed === undefined ? "" : `, ${failed}`}`;
    const end = room - cells(far);
    const right: readonly At[] =
      done === undefined
        ? [{ at: end, text: far, tone: "soft" }]
        : [
            { at: end, text: done },
            {
              at: end + cells(done) + 1,
              text: rest + (failed === undefined ? "" : `, ${failed}`),
              tone: "soft",
            },
          ];
    return {
      key: `job ${job.id}`,
      asks,
      opens:
        only !== undefined && asks !== undefined
          ? "question"
          : "task" in job.open
            ? { task: job.open.task }
            : { page: { is: "job", of: job.open } },
      enter:
        only !== undefined && asks !== undefined
          ? "opens its question"
          : job.kind === "command"
            ? "shows its output"
            : `opens ${jobName(job)}`,
      rows: () => [
        lay(
          [
            { at: 0, text: nameIn(jobName(job), columns.state - 1), bold: true },
            ...(showsKind
              ? [{ at: columns.state, text: jobKindWords(job), tone: "soft" as const }]
              : []),
            { at: state, text: said, tone: STATE_TONES[is], bold: is === "needs you" },
            {
              at: what,
              text:
                asks === undefined
                  ? fitted(forms, end - what - 2)
                  : fit(forms[0] ?? "", end - what - 2),
            },
            ...right,
          ],
          room,
        ),
      ],
    };
  };
  const items: Item[] = jobs.map(choice);
  if (earlier.length > 0)
    items.push(
      ...(items.length > 0 ? ["gap" as const] : []),
      heading("Earlier in this chat"),
      ...earlier.map(choice),
    );
  return {
    head: jobs.length === 0 ? [] : [{ row: countPieces(sum.numbers) }],
    items: items.length === 0 ? [heading("Nothing runs in this chat.")] : items,
    acts: [],
  };
}

function contentOf(paper: Paper): Content {
  const { at } = paper.screen.view.page;
  if (at.is === "everything") return everythingPage(paper);
  const about = aboutOf(at, paper.screen);
  if (at.is === "order") return orderPage(paper, about);
  if (at.is === "talk") return talkPage(paper, about);
  const { job, agent } = about;
  if (agent !== undefined) return agentPage(paper, { ...about, agent });
  if (at.is === "some") return somePage(paper, at, about);
  if (at.is === "step") return stepPage(paper, at, about);
  if (job === undefined || at.is === "agent")
    return { head: [], items: [heading("This is not there any more.")], acts: [] };
  return job.steps !== undefined
    ? stepsPage(paper, { ...about, job })
    : swarmPage(paper, { ...about, job });
}

// ---- The page as rows

/** The rows of the list that are seen: those around the marked one. */
function seen(
  items: readonly Item[],
  marked: string | undefined,
  space: number,
): readonly [from: number, to: number] {
  const at = Math.max(
    0,
    marked === undefined
      ? items.length - 1
      : items.findIndex((item) => isChoice(item) && item.key === marked),
  );
  let [from, to, used] = [at, at + 1, highOf(items[at]!)];
  // Two thirds of the rows stand above the marked one, so that what comes next is in sight.
  while (from > 0 && used + highOf(items[from - 1]!) <= Math.ceil((space * 2) / 3))
    used += highOf(items[(from -= 1)]!);
  while (to < items.length && used + highOf(items[to]!) <= space)
    used += highOf(items[(to += 1) - 1]!);
  while (from > 0 && used + highOf(items[from - 1]!) <= space) used += highOf(items[(from -= 1)]!);
  return [from, to];
}

interface Made {
  readonly content: Content;
  readonly paper: Paper;
  /** All that can be chosen, from above. */
  readonly choices: readonly Choice[];
  readonly marked: Choice | undefined;
}

function omegaChoice(room: number): Choice {
  const [state, what] = room >= WIDE_FROM ? [15, 27] : [13, 24];
  return {
    key: "omega",
    opens: "question",
    enter: "opens its question",
    rows: () => [
      lay(
        [
          { at: 0, text: "Omega", bold: true },
          { at: state, text: "needs you", tone: "need", bold: true },
          { at: what, text: "Omega asks something" },
        ],
        room,
      ),
    ],
  };
}

function make(screen: PageScreen): Made {
  const paper = paperOf(screen);
  const asks = screen.jobs.omegaAsks();
  const own = contentOf(paper);
  const content: Content = asks
    ? { ...own, items: [omegaChoice(paper.room), ...own.items], first: "omega" }
    : own;
  const itemChoices = content.items.filter(isChoice);
  const choices = [...itemChoices, ...content.acts];
  const wanted = screen.view.page.marked;
  const safeFallback =
    wanted === undefined
      ? undefined
      : (itemChoices.find(({ key }) => key === "found") ?? itemChoices.at(-1));
  const firstIsAct = content.acts.some(({ key }) => key === content.first);
  const marked =
    choices.find(({ key }) => key === wanted) ??
    (wanted === undefined
      ? undefined
      : choices.find(({ of }) => of?.some(({ id }) => id === wanted))) ??
    (wanted !== undefined && firstIsAct
      ? safeFallback
      : choices.find(({ key }) => key === content.first)) ??
    choices.find(({ agent, opens }) => agent !== undefined && opens === "question") ??
    (wanted === undefined ? choices[0] : safeFallback);
  return { content, paper, choices, marked };
}

const PEEK_STEPS = 3;
const PEEK_TALL_ROWS = 36;
const PEEK_TALL_MAX = 8;

/** The newest steps or group members of the marked row, below the list; fixed height so nothing below moves. */
function peekLines(
  marked: Choice | undefined,
  around: Around | undefined,
  high: number,
  now: number,
  room: number,
): readonly Laid[] {
  if (high < 3) return [];
  const lines: Laid[] = [];
  const agent = marked?.agent;
  const group = agent === undefined ? marked?.of : undefined;
  if (agent !== undefined) {
    const state = around === undefined ? agentStateOf(agent) : stateIn(agent, around);
    const time = agentTime(agent, now);
    const tokens = agentTokens(agent);
    const wait =
      around === undefined ? undefined : (silenceOf(agent, around) ?? modelWaitOf(agent, around));
    const summary = joined([
      [{ text: displayAgentName(agent.name), bold: true }],
      [
        {
          text: state,
          tone: STATE_TONES[state],
          ...(state === "needs you" ? { bold: true } : {}),
        },
      ],
      ...(time === "" ? [] : [[{ text: time, tone: "soft" as const }]]),
      ...(tokens === undefined ? [] : [[{ text: `${tokens} tokens`, tone: "soft" as const }]]),
    ]);
    const extra: Laid[] = [];
    if (state === "failed" || state === "stopped")
      extra.push({
        row: lay(
          [
            { at: 0, text: capital(state), tone: STATE_TONES[state] },
            { at: 12, text: fit(reasonOf(agent), room - 12) },
          ],
          room,
        ),
      });
    else if (wait !== undefined) extra.push({ row: [{ text: fit(wait, room), tone: "soft" }] });
    else if (state === "done" && agent.sentence !== undefined && agent.sentence !== "")
      extra.push({
        row: lay(
          [
            { at: 0, text: "Found", tone: "soft" },
            { at: 12, text: fit(agent.sentence, room - 12) },
          ],
          room,
        ),
      });
    const stepSlots = Math.max(0, high - 2 - extra.length);
    const steps = stepSlots === 0 ? [] : agent.steps.slice(-stepSlots);
    if (steps.length > 0 || extra.length > 0) {
      lines.push(
        {
          row:
            steps.length > 0 && extra.length === 0
              ? [{ text: `Newest steps of ${displayAgentName(agent.name)}`, tone: "soft" }]
              : summary,
        },
        ...steps.map((step): Laid => ({ row: stepRow(step, now, room) })),
        ...extra,
      );
    }
  } else if (group !== undefined && group.length > 0) {
    const limit = Math.max(1, high - 2);
    const shown = group.slice(0, limit);
    lines.push({
      row: [
        {
          text: `${countOf(group.length, AGENT)} in this group${group.length > shown.length ? ` (first ${plainNumber(shown.length)})` : ""}`,
          tone: "soft",
        },
      ],
    });
    for (const member of shown) {
      const time = agentTime(member, now);
      const last = member.steps.at(-1);
      const did =
        last !== undefined
          ? capital(
              `${last.endedAt === undefined ? last.words.doing : last.words.did} ${last.words.subject}`.trim(),
            )
          : member.task !== ""
            ? capital(member.task)
            : "";
      lines.push({
        row: lay(
          [
            { at: 0, text: nameIn(displayAgentName(member.name), 20), bold: true },
            {
              at: 22,
              text: fit(did, Math.max(1, room - 22 - (time === "" ? 0 : cells(time) + 2))),
              tone: "soft",
            },
            ...(time === "" ? [] : [endAt(room, time)]),
          ],
          room,
        ),
      });
    }
  }
  while (lines.length < high - 1) lines.push(AIR);
  return [AIR, ...lines.slice(0, high - 1)];
}

const PEEK_CHARS = 20_000;

/** Fixed-height preview of the marked (or newest) step output on a single-agent page: zero row jump on Up/Down. */
function agentPeekLines(
  agent: TeamHelper,
  marked: Choice | undefined,
  high: number,
  now: number,
  room: number,
): readonly Laid[] {
  if (high < 4) return [];
  const markedStepId =
    marked !== undefined && typeof marked.opens === "object" && "step" in marked.opens
      ? marked.opens.step
      : undefined;
  const chosenStep =
    markedStepId === undefined ? undefined : agent.steps.find((one) => one.id === markedStepId);
  const newestWithOutput = lastOf(agent.steps, (one) => one.output !== undefined);
  const step =
    (chosenStep?.output !== undefined ? chosenStep : undefined) ??
    (chosenStep !== undefined && chosenStep.endedAt === undefined
      ? (newestWithOutput ?? chosenStep)
      : chosenStep) ??
    (agentStateOf(agent) === "failed"
      ? lastOf(agent.steps, (one) => one.ok === false && one.output !== undefined)
      : undefined) ??
    newestWithOutput ??
    lastOf(agent.steps, (one) => one.endedAt === undefined);
  const lines: Laid[] = [];
  if (step !== undefined) {
    const runs = step.endedAt === undefined;
    const isChosen = chosenStep !== undefined && step === chosenStep;
    const label =
      `${isChosen ? "Step output" : "Latest step"} · ${capital(runs ? step.words.doing : step.words.did)} ${step.words.subject}`.trim();
    const meta =
      step.ok === false
        ? "failed"
        : runs
          ? teamClock(now - step.at)
          : (step.lines ?? 0) > 0
            ? countOf(step.lines ?? 0, "line")
            : "";
    lines.push({
      row:
        meta === ""
          ? [{ text: fit(label, room), tone: "soft" }]
          : withRight([{ text: fit(label, room - cells(meta) - 2), tone: "soft" }], meta, room),
    });
    const bodySlots = Math.max(1, high - 2);
    if (step.output !== undefined) {
      const isCommand = /^(?:ran|running)$/iu.test(step.words.did);
      const bounded =
        step.output.length <= PEEK_CHARS
          ? step.output
          : isCommand
            ? step.output.slice(-PEEK_CHARS)
            : step.output.slice(0, PEEK_CHARS);
      const wrapped = wrap(stepOutput(bounded).trimEnd(), Math.max(1, room - 2)).filter(
        (line) => line !== "",
      );
      const shown = isCommand ? wrapped.slice(-bodySlots) : wrapped.slice(0, bodySlots);
      for (const text of shown) lines.push({ row: [{ text: `  ${text}`, tone: "soft" }] });
    } else if (runs) {
      lines.push({
        row: [{ text: `  Running now · ${teamClock(now - step.at)}`, tone: "soft" }],
      });
    } else {
      lines.push({
        row: [{ text: "  Nothing printed", tone: "soft" }],
      });
    }
  }
  while (lines.length < high - 1) lines.push(AIR);
  return [AIR, ...lines.slice(0, high - 1)];
}

/** Places a crisp progress bar on the right of the count row when space permits. */
function withProgressBar(row: Row, numbers: JobNumbers, room: number): Row {
  if (numbers.all <= 1) return row;
  const used = row.reduce((sum, piece) => sum + cells(piece.text), 0);
  const barWidth = Math.min(24, Math.max(10, Math.floor(room / 5)));
  const gap = room - used - barWidth;
  if (gap < 3) return row;
  return [...row, { text: " ".repeat(gap) }, ...partLine(numbers, numbers.all, barWidth)];
}

export function drawJobPage(screen: PageScreen): PageFrame {
  const { content, paper, marked, choices } = make(screen);
  const { room, isAiry } = paper;
  const { height, view } = screen;
  const edge = height >= EDGES_FROM ? [AIR] : [];
  const free = height - 2 * edge.length - 1;
  const way = wayRow(
    wayTo(view.page, screen).map(({ name }) => name),
    content.right ?? "",
    room,
  );
  const line = (choice: Choice): readonly Laid[] =>
    choice.rows().map((row, index) => ({
      row,
      key: choice.key,
      ...(choice === marked
        ? { look: { kind: index === 0 ? ("marked" as const) : ("marked too" as const) } }
        : {}),
    }));
  // Where the window is very low, what can be done is the end of the list.
  let { items, acts } = content;
  let above: readonly Laid[] = content.head;
  if (free - 1 - above.length - acts.length < Math.min(3, items.length)) {
    items = [...items, ...acts];
    acts = [];
    if (free - 1 - above.length < 3) above = above.slice(-Math.max(0, free - 4));
  }
  const hasAir = isAiry ? 1 : 0;
  const space = Math.max(
    1,
    free -
      1 -
      above.length -
      hasAir -
      (content.columns === undefined ? 0 : 1) -
      acts.length -
      (acts.length > 0 ? hasAir : 0),
  );
  const sized = (list: readonly Item[]): number =>
    list.reduce((sum, item) => sum + highOf(item), 0);
  if (!isAiry || sized(items) > space) items = items.filter((item) => item !== "gap");
  else items = items.slice(items.findIndex((item) => item !== "gap"));
  const isLong = sized(items) > space;
  const [from, to] = isLong
    ? seen(items, choices.length === 0 || acts.includes(marked!) ? undefined : marked?.key, space)
    : [0, items.length];
  const shown = items.slice(from, to);
  const list = shown.flatMap((item): readonly Laid[] =>
    item === "gap" ? [AIR] : isChoice(item) ? line(item) : [item.laid],
  );
  const head: Laid[] = [{ row: way.row, look: { kind: "title" } }, ...above];
  const lastHead = head.length - 1;
  if (isLong) {
    const count = (some: readonly Item[]): number => some.filter(isChoice).length;
    const before = count(items.slice(0, from));
    const place = `${plainNumber(before + 1)} to ${plainNumber(before + count(shown))} of ${plainNumber(count(items))}`;
    // At the right of the last row of the head, where the words of that row leave room for it.
    if (lastHead > 0)
      head[lastHead] = { ...head[lastHead]!, row: withRight(head[lastHead]!.row, place, room) };
  } else if (content.bar !== undefined && lastHead > 0) {
    const hasWidthNote =
      content.bar.whyFewer !== undefined ||
      (content.bar.atOnce !== undefined &&
        content.bar.waiting > 0 &&
        content.bar.atOnce < content.bar.all);
    const targetIdx = hasWidthNote ? Math.max(1, head.length - 2) : lastHead;
    if (targetIdx > 0 && targetIdx < head.length)
      head[targetIdx] = {
        ...head[targetIdx]!,
        row: withProgressBar(head[targetIdx]!.row, content.bar, room),
      };
  }
  const all: Laid[] = [
    ...edge,
    ...head,
    ...(isAiry ? [AIR] : []),
    ...(content.columns === undefined ? [] : [content.columns]),
    ...list.slice(0, space),
  ];
  const below = acts.length + (acts.length > 0 ? hasAir : 0);
  const left = free + edge.length - all.length - below;
  // Two rows stay empty above the keys.
  const peekCap = screen.rows >= PEEK_TALL_ROWS ? PEEK_TALL_MAX : PEEK_STEPS + 2;
  if (content.hasPeek === true && !isLong && left >= 5)
    all.push(
      ...peekLines(marked, content.peekAround, Math.min(left - 2, peekCap), screen.now, room),
    );
  else if (content.stepPreviewAgent !== undefined && !isLong && left >= 6) {
    const previewCap = Math.max(6, Math.min(20, Math.floor(screen.height * 0.42)));
    all.push(
      ...agentPeekLines(
        content.stepPreviewAgent,
        marked,
        Math.min(left - 2, previewCap),
        screen.now,
        room,
      ),
    );
  }
  if (acts.length > 0) all.push(...(isAiry ? [AIR] : []), ...acts.flatMap(line));
  while (all.length < free + edge.length) all.push(AIR);
  all.splice(free + edge.length);
  all.push(footOf(screen, content, marked, room), ...edge);
  const keys = new Map<number, string>();
  all.forEach(({ key }, index) => {
    if (key !== undefined) keys.set(index, key);
  });
  return {
    rows: all.map(({ row }) => fitRow(row, room, false)),
    looks: all.map(({ look }) => look),
    keys,
    way: { ...way, at: edge.length },
    marked: marked?.key,
    canSearch: content.canSearch === true,
  };
}

function withRight(row: Row, text: string, room: number): Row {
  const used = row.reduce((sum, piece) => sum + cells(piece.text), 0);
  const gap = room - used - cells(text);
  return gap < 2 ? row : [...row, { text: " ".repeat(gap) }, { text, tone: "soft" }];
}

/** The last row: what you write to an agent, what just happened, or the keys, and what each of them does here. */
function footOf(
  screen: PageScreen,
  { canSearch }: Content,
  marked: Choice | undefined,
  room: number,
): Laid {
  const { view, jobs, now, rows } = screen;
  const { page } = view;
  const board = page.at.is === "everything" ? undefined : jobs.board(page.at.of);
  if (board !== undefined && view.input !== undefined) {
    const keys = view.notice !== undefined ? `${view.notice} · Esc: no` : "Enter sends · Esc: no";
    const hasKeys = room >= 60 && cells(keys) < room - 16;
    const own = hasKeys ? room - cells(keys) - 2 : room;
    const [first, ...rest] = footRow({
      board,
      view,
      now,
      rows,
      columns: own + 1,
      controls: false,
    } satisfies TeamScreen);
    const row = [{ ...first!, text: first!.text.replace(/^ /u, "") }, ...rest];
    return { row: hasKeys ? withRight(row, keys, room) : row, look: { kind: "yours" } };
  }
  const esc = page.search === "" ? `Esc back to ${backName(page, screen)}` : "Esc ends the search";
  if (view.notice !== undefined) {
    const row = [{ text: view.notice, tone: "title" as const }];
    const keys = ` · ${esc}`;
    return {
      row: cells(view.notice) + cells(keys) <= room ? [...row, { text: keys, tone: "soft" }] : row,
    };
  }
  const type = canSearch === true && page.search === "" ? ["Type to search"] : [];
  const enter = marked === undefined ? [] : [`Enter ${marked.enter}`];
  const forms = [
    [...(marked === undefined ? [] : ["Up and Down move"]), ...enter, ...type, esc],
    [...enter, ...type, esc],
    [...enter, esc],
    [...(marked === undefined ? [] : ["Enter opens it"]), esc],
    [esc],
    [page.search === "" ? "Esc back" : esc],
  ].map((parts) => parts.join(" · "));
  return {
    row: [{ text: forms.find((form) => cells(form) <= room) ?? forms.at(-1)! }],
    look: { kind: "hint" },
  };
}

// ---- Keys and clicks

type OnPage = PageScreen["view"];
const go = (view: OnPage, page: JobView): TeamPress => ({ view: { ...view, page } });

/** What was said about the last key is over with the next one. */
function atRest({ notice: _, stopping: _stopping, ...view }: OnPage): OnPage {
  return view;
}

/** The view and what the chat has to do when `choice` is taken. */
function take(screen: PageScreen, view: OnPage, choice: Choice): TeamPress {
  const { now } = screen;
  const page: JobView = { ...view.page, marked: choice.key };
  const kept: OnPage = { ...view, page };
  const { opens } = choice;
  if (typeof opens === "object") {
    if ("page" in opens) return go(view, { ...pageFor(opens.page), back: page });
    if ("order" in opens) {
      // Back on the list the mark begins anew: whoever was marked may stand elsewhere, or not at all.
      const { marked: _, sort: _sort, only: _only, ...list } = view.page.back ?? pageFor(page.at);
      const { sort, only } = opens.order;
      return go(view, {
        ...list,
        ...(sort === undefined ? {} : { sort }),
        ...(only === undefined ? {} : { only }),
      });
    }
    if ("task" in opens) return { view: kept, effect: { kind: "task", id: opens.task } };
    if ("retry" in opens) {
      const list = opens.retry
        .map(({ name, task }) => (task === "" ? name : `${name} (${task})`))
        .join("; ");
      return {
        view: kept,
        effect: {
          kind: "again",
          text: `Finish the missing parts without redoing completed ones: ${list}`,
        },
      };
    }
    if ("line" in opens) return { view: kept, effect: { kind: "again", text: opens.line } };
    if ("message" in opens)
      return { view: { ...kept, reader: { kind: "message", no: opens.message, scroll: 0 } } };
    return {
      view: { ...kept, reader: { kind: "helper", id: opens.of, step: opens.step, scroll: 0 } },
    };
  }
  const { job, board, agent } = aboutOf(page.at, screen);
  const team: TeamScreen | undefined =
    board === undefined
      ? undefined
      : {
          board,
          view: kept,
          now,
          columns: screen.columns,
          rows: screen.rows,
          controls: screen.controls,
        };
  switch (opens) {
    case "question":
      return {
        view: kept,
        effect: askedBy(
          choice.key === "omega" ? undefined : (choice.asks ?? choice.agent ?? agent),
        ),
      };
    case "messages":
      return { view: { ...kept, half: "messages", shows: "messages" } };
    case "files":
      return { view: { ...kept, reader: { kind: "files" } } };
    case "write":
      return agent === undefined
        ? { view: kept }
        : { view: { ...kept, input: { mode: "write", text: "", to: agent.id } } };
    case "again":
      return agent === undefined
        ? { view: kept }
        : { view: kept, effect: { kind: "again", text: `Do this part again: ${agent.task}` } };
    case "pause": {
      if (agent === undefined) return { view: kept };
      const name = displayAgentName(agent.name);
      return agent.paused === true
        ? {
            view: { ...kept, notice: `${name} begins new tasks again` },
            effect: { kind: "resume", helper: agent },
          }
        : {
            view: { ...kept, notice: `${name} works on and stops before its next task` },
            effect: { kind: "pause", helper: agent },
          };
    }
    case "hold":
      return board === undefined
        ? { view: kept }
        : board.held
          ? {
              view: { ...kept, notice: "New tasks begin again" },
              effect: { kind: "release" },
            }
          : {
              view: { ...kept, notice: "No new task begins, who works goes on" },
              effect: { kind: "hold" },
            };
    case "save talk":
      return board === undefined
        ? { view: kept }
        : {
            view: { ...kept, notice: "Saving them" },
            effect: { kind: "save talk", text: talkText(board) },
          };
    case "shorten talk":
      return { view: kept, effect: { kind: "shorten talk" } };
    case "stop agent":
      return { view: team === undefined || agent === undefined ? kept : askToStop(team, agent) };
    case "stop message":
      return { view: { ...kept, question: { at: now } } };
    case "stop job": {
      if (job === undefined) return { view: kept };
      const agents = [...job.agents()].filter(({ end }) => end === undefined);
      const { done } = job.numbers;
      const { open } = job;
      const { jobs } = screen;
      const others = goOnBeside(screen, job).map(({ name }) => name);
      return {
        view: {
          ...kept,
          question: {
            at: now,
            stops: {
              agents,
              lanes: lanesToStop(screen, job) ?? [],
              goesOn: () => {
                const now = jobs.job(open);
                return now !== undefined && now.endedAt === undefined;
              },
              title: `Stop the ${jobNamed(job)}?`,
              after: [
                `${agents.length === 0 ? "It has" : `${countOf(agents.length, AGENT)} ${agents.length === 1 ? "has" : "have"}`} not finished.${done === 0 ? "" : ` What the ${done === 1 ? "other" : `${plainNumber(done)} others`} found is kept.`}`,
                ...(others.length === 0
                  ? []
                  : [`${namesOf(others)} ${others.length === 1 ? "keeps" : "keep"} running.`]),
              ].join("\n"),
            },
          },
        },
      };
    }
  }
}

/** Whoever was found stays marked; when nobody was, the row from before the search is marked again. */
function searchOver({ marked, before, ...page }: JobView): JobView {
  const at = marked ?? before;
  return { ...page, search: "", ...(at === undefined ? {} : { marked: at }) };
}

/** One step back: the search first, then the page before this one, then the chat. */
function back(view: OnPage): TeamPress {
  const { page } = view;
  if (page.search !== "") {
    return go(view, searchOver(page));
  }
  return page.back === undefined ? { view, effect: { kind: "close" } } : go(view, page.back);
}

export function pressJobPage(screen: PageScreen, ch: string, key: TeamKey): TeamPress {
  const view = atRest(screen.view);
  if (key.ctrl === true && (ch === "c" || ch === "o" || ch === "a"))
    return { view, effect: { kind: "close" } };
  if (key.escape === true) return back(view);
  if (key.ctrl === true || key.meta === true) return { view };
  const { choices, marked, content } = make({ ...screen, view });
  if (key.return === true) return marked === undefined ? { view } : take(screen, view, marked);
  const page = Math.max(1, Math.floor(screen.height / 2));
  const isSearched = content.canSearch === true;
  // Where no letter looks for a name those of earlier versions still move.
  const letter = isSearched ? "" : ch;
  const by =
    key.upArrow === true || letter === "k"
      ? -1
      : key.downArrow === true || letter === "j"
        ? 1
        : key.pageUp === true
          ? -page
          : key.pageDown === true
            ? page
            : key.home === true || letter === "g"
              ? Number.NEGATIVE_INFINITY
              : key.end === true || letter === "G"
                ? Number.POSITIVE_INFINITY
                : 0;
  if (by !== 0) return { view: moved(view, choices, marked, by) };
  const { search, marked: own, ...rest } = view.page;
  if (key.backspace === true || key.delete === true) {
    const left = Array.from(search).slice(0, -1).join("");
    if (search === "") return { view };
    return go(view, left === "" ? searchOver(view.page) : { ...rest, search: left });
  }
  if (!isSearched || ch === "" || key.tab === true) return { view };
  const text = ch.replace(/\s+/gu, " ").replace(/\p{Cc}/gu, "");
  const next = search === "" ? text.trimStart() : search + text;
  if (next === "") return { view };
  const before = search === "" ? own : rest.before;
  return go(view, { ...rest, before, search: next.slice(0, 60) });
}

function moved(
  view: OnPage,
  choices: readonly Choice[],
  marked: Choice | undefined,
  by: number,
): OnPage {
  if (choices.length === 0) return view;
  if (marked === undefined)
    return {
      ...view,
      page: { ...view.page, marked: (by < 0 ? choices.at(-1)! : choices[0]!).key },
    };
  const at = choices.indexOf(marked);
  // From the first one up is the last line, and down from there the first one: a long list has its end near.
  const next =
    Math.abs(by) === 1
      ? (at + by + choices.length) % choices.length
      : Math.max(0, Math.min(choices.length - 1, at + by));
  return { ...view, page: { ...view.page, marked: choices[next]!.key } };
}

/** One click does what Enter does on that row; a click on a name in the way leads there. `frame` is what the person saw. */
export function clickJobPage(
  screen: PageScreen,
  frame: Pick<PageFrame, "keys" | "way">,
  at: { readonly row: number; readonly col: number },
): TeamPress {
  const view = atRest(screen.view);
  if (view.input !== undefined) return { view: screen.view };
  const led = clickWay(screen, frame.way, at);
  if (led !== undefined) return led;
  const key = frame.keys.get(at.row - 1);
  const choice =
    key === undefined
      ? undefined
      : make({ ...screen, view }).choices.find((one) => one.key === key);
  return choice === undefined ? { view } : take(screen, view, choice);
}

/** A click on `Chat` or on a page in the way; undefined when it was somewhere else. */
export function clickWay(
  screen: Pick<PageScreen, "view" | "jobs" | "columns">,
  way: Way & { readonly at: number },
  at: { readonly row: number; readonly col: number },
): TeamPress | undefined {
  if (at.row - 1 !== way.at) return undefined;
  const col = at.col - 1 - marginOf(screen.columns);
  const index = way.spans.findIndex(
    (span) => span !== undefined && col >= span[0] && col < span[1],
  );
  const { reader: _, ...rest } = screen.view;
  const view: OnPage = { ...rest, half: "team", shows: "team" };
  const steps = wayTo(view.page, screen);
  if (index === -1) return undefined;
  const step = steps[index];
  if (step === undefined) return { view: screen.view };
  return step.to === undefined ? { view, effect: { kind: "close" } } : go(view, step.to);
}

export function wheelJobPage(screen: PageScreen, by: 1 | -1): TeamPress {
  const { choices, marked } = make(screen);
  const at = marked === undefined ? -1 : choices.indexOf(marked);
  // The wheel stops at both ends.
  return at + by < 0 || at + by >= choices.length
    ? { view: screen.view }
    : { view: moved(screen.view, choices, marked, by) };
}

/** After a key on something that was opened from the page: an agent is only ever shown by its own page. */
export function backOnPage(view: TeamView): TeamView {
  if (view.page === undefined) return view;
  const { reader, from: _, ...rest } = view;
  if (reader?.kind === "helper" && reader.step === undefined) return rest;
  return view;
}

/** The way and the name behind Esc for what was opened from a page: `Chat › checkout › What they told each other`. */
export function wayBeyond(
  view: TeamView & { readonly page: JobView },
  screen: Pick<PageScreen, "jobs">,
): { readonly names: readonly string[]; readonly back: string } {
  const names = wayTo(view.page, screen).map(({ name }) => name);
  const here = names.at(-1) ?? "the chat";
  const { reader, half, question } = view;
  if (question !== undefined) return { names, back: here };
  const talk = "What they told each other";
  if (reader?.kind === "files") return { names: [...names, "Files they changed"], back: here };
  if (reader?.kind === "message" && half === "messages")
    return { names: [...names, talk, "one message"], back: "all messages" };
  if (reader?.kind === "message") return { names: [...names, "one message"], back: here };
  if (reader?.kind === "helper") return { names: [...names, "one step"], back: here };
  return { names: half === "messages" ? [...names, talk] : names, back: here };
}
