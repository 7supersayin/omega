/**
 * Everything that runs in a chat, as a list of jobs: swarms, workflows, plans, single agents and commands. It reads the
 * teams of the chat (`team-boards.ts`) and the commands beside it (`background-tray.ts`); it takes no events, writes no
 * file and draws nothing. The rows below the message box, the right side, the pages and the bottom row all take their
 * numbers and their words for a state from here, so that no two places can say two numbers.
 */
import { PLAN_RUN, type StepWords } from "../../society/member-watch.js";
import type { TrayEntry } from "./background-tray.js";
import type { TeamBoards } from "./team-boards.js";
import type { TeamParty } from "./team-feed.js";
import { helperName, nameKey } from "./team-names.js";
import {
  type HelperState,
  lastOf,
  stateOf,
  type TeamBoardModel,
  type TeamGroup,
  type TeamHelper,
  timeOfHelper,
} from "./team-rows.js";
import { AGENT, countOf, plainNumber, teamClock } from "./team-words.js";

export type JobKind = "swarm" | "workflow" | "plan" | "agent" | "command";

/** The seven states of an agent and of a step. Each is the word that stands on the screen. */
export type AgentState =
  "needs you" | "failed" | "working" | "stopping" | "waiting" | "done" | "stopped";

/**
 * How many agents of a job are in each state; `all` is the sum of the seven. Agents that nobody has begun yet are counted
 * as `waiting` before `Job.agents` knows them. A command counts as one, and stays out of `JobsNow.sum`.
 */
export interface JobNumbers {
  readonly all: number;
  readonly needsYou: number;
  readonly failed: number;
  readonly working: number;
  readonly stopping: number;
  readonly waiting: number;
  readonly done: number;
  readonly stopped: number;
  /** What the person asked for. */
  readonly asked?: number;
  /** How many may work at the same time. */
  readonly atOnce?: number;
  /** Why fewer work than the person asked for: a whole sentence, shown as it is. */
  readonly whyFewer?: string;
}

/** One step of a workflow or a plan. */
export interface JobStep {
  readonly id: string;
  readonly name: string;
  readonly state: AgentState;
  /** What it does now: `Reading src/map.js`. */
  readonly now?: string;
  /** When it began; for one that needs you, since when it waits for you. */
  readonly since?: number;
  readonly endedAt?: number;
  /** What came out of it, or why it failed. */
  readonly found?: string;
  /** The agent that does it, when one does: `TeamHelper.id`. */
  readonly agent?: TeamParty;
}

/** A folder, or a group of work, inside a large swarm. */
export interface JobPart {
  readonly name: string;
  readonly numbers: JobNumbers;
  /** As {@link Job.agents}, for this part only. */
  readonly agents?: () => Iterable<TeamHelper>;
}

export interface Job {
  /** `<startedAt of its board>/<group>`, `/<agent>` behind it for a single one; the same after the chat was opened again. */
  readonly id: string;
  readonly kind: JobKind;
  /** Whole words; it never changes. */
  readonly name: string;
  /** The job in one sentence, as it was written: a page begins it with a capital letter. Empty when nobody said it. */
  readonly about: string;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly numbers: JobNumbers;
  /** Workflow and plan. `numbers` counts their agents, never their steps. */
  readonly steps?: readonly JobStep[];
  /** From 25 agents on. */
  readonly parts?: readonly JobPart[];
  /** The newest step that runs. `who` is an agent or a step; for a single agent or a command it is the job's own name. */
  readonly now?: { readonly who: string; readonly does: string };
  /** After the end: a failure first, else the last result. It is a failure when `numbers.failed` is not 0. */
  readonly outcome?: { readonly who: string; readonly says: string };
  readonly isSecondTry?: true;
  /** Absent as soon as one price is unknown. */
  readonly usd?: number;
  /** 1 for the first try. */
  readonly tryNumber: number;
  /** Agents on demand, newest begun first, those that wait for their turn last; nothing is copied for a drawing. */
  readonly agents: () => Iterable<TeamHelper>;
  /** What Enter opens. */
  readonly open: JobPage;
  /** It has not begun and waits for the job of this name; `now` says so in words. */
  readonly waitsFor?: string;
}

export interface JobsSum {
  /** The jobs that go on; when none of them does, all that have ended. */
  readonly swarms: number;
  readonly workflows: number;
  readonly plans: number;
  /** Agents that are a job of their own; `numbers` has all agents. */
  readonly agents: number;
  /** Commands that run. */
  readonly commands: number;
  /** All agents of all jobs, also of those that have ended. */
  readonly numbers: JobNumbers;
}

export interface JobsNow {
  /** Goes up with each change; a drawing with the same number is not made again. */
  readonly version: number;
  /** In the order they began; commands stand behind all others. */
  readonly jobs: readonly Job[];
  readonly sum: JobsSum;
}

/**
 * `board` is `startedAt` of its board. `group` is the first try of a team, so the page stays open when a second one begins:
 * {@link groupOf} gives the try that is under way. `agent` is `TeamHelper.id`, `task` the id of a row of the tray.
 */
export type JobPage =
  | { readonly board: number; readonly group?: string; readonly agent?: TeamParty }
  | { readonly task: string };

// ---- States and their words

const STATES: Readonly<Record<HelperState, AgentState>> = {
  "needs you": "needs you",
  working: "working",
  waiting: "waiting",
  done: "done",
  // Its page says that Omega could not check the result.
  unconfirmed: "done",
  "could not": "failed",
  failed: "failed",
  stopped: "stopped",
  "no end": "stopped",
  "not begun": "stopped",
};

/** The one state of an agent, everywhere. Who waits for agents of its own does not work, and is counted as waiting. */
export function agentStateOf(helper: TeamHelper): AgentState {
  const state = STATES[stateOf(helper)];
  if (helper.end !== undefined || state === "needs you") return state;
  if (helper.stoppedBy !== undefined) return "stopping";
  return helper.teams.some(goesOn) ? "waiting" : state;
}

function goesOn(group: TeamGroup): boolean {
  return group.helpers.some(({ end }) => end === undefined) || group.teams.some(goesOn);
}

const FIELDS = {
  "needs you": "needsYou",
  failed: "failed",
  working: "working",
  stopping: "stopping",
  waiting: "waiting",
  done: "done",
  stopped: "stopped",
} as const satisfies Record<AgentState, keyof JobNumbers>;

const NONE = {
  all: 0,
  needsYou: 0,
  failed: 0,
  working: 0,
  stopping: 0,
  waiting: 0,
  done: 0,
  stopped: 0,
} as const satisfies JobNumbers;

/** The most urgent true thing first. */
const URGENT: readonly AgentState[] = [
  "needs you",
  "working",
  "stopping",
  "waiting",
  "failed",
  "stopped",
  "done",
];

export interface StateWords {
  /** For the colour. */
  readonly is: AgentState;
  readonly words: string;
}

/**
 * How a job stands, in the fewest words: `1 needs you`, `4 working`, `waiting`, `1 failed`, `3 stopped`, `done`. With
 * `needsYouBelow` whoever needs you has a row directly below, and the job says how many others work.
 */
export function jobStateWords(job: Job, needsYouBelow = false): StateWords {
  const { numbers, kind, steps = [], endedAt } = job;
  const has = (state: AgentState): boolean =>
    numbers[FIELDS[state]] > 0 || (numbers.all === 0 && steps.some((one) => one.state === state));
  let is = URGENT.find(has) ?? (endedAt === undefined ? "waiting" : "done");
  if (needsYouBelow && is === "needs you" && has("working")) is = "working";
  if (kind === "command") return { is, words: is === "working" ? "running" : is };
  const count = numbers[FIELDS[is]];
  const isNumbered = is !== "waiting" && is !== "done" && (is !== "stopped" || kind === "swarm");
  if (kind === "agent" || count === 0 || !isNumbered) return { is, words: is };
  const said = is === "needs you" && count > 1 ? "need you" : is;
  return { is, words: `${plainNumber(count)} ${said}` };
}

/** `swarm of 50`, `workflow`, `plan`, `agent`, `command`. */
export function jobKindWords({ kind, numbers }: Job): string {
  // How many it will have is not known before Omega has cut the job up.
  if (kind === "swarm" && numbers.all === 0) return kind;
  return kind === "swarm" ? `swarm of ${plainNumber(numbers.all)}` : kind;
}

/** How far a job is, in the pieces that have colours of their own. */
export interface JobFar {
  /** `187`; absent where only a time stands. */
  readonly done?: string;
  /** `of 300 done`, `of 5 steps done`, or the time. */
  readonly rest: string;
  /** `3 failed`, while the others go on: `187 of 300 done, 3 failed`. */
  readonly failed?: string;
}

export function jobFar(job: Job, now: number): JobFar {
  const { kind, steps, numbers, startedAt, endedAt } = job;
  if (kind === "swarm" && numbers.all === 0) return { rest: "" };
  if (kind === "command") return { rest: teamClock((endedAt ?? now) - startedAt) };
  if (kind === "agent") {
    const [only] = job.agents();
    return { rest: teamClock(only === undefined ? 0 : timeOfHelper(only, now)) };
  }
  if (steps !== undefined) {
    const done = steps.filter(({ state }) => state === "done").length;
    return { done: plainNumber(done), rest: `of ${countOf(steps.length, "step")} done` };
  }
  return {
    done: plainNumber(numbers.done),
    rest: `of ${plainNumber(numbers.all)} done`,
    ...(numbers.failed > 0 && endedAt === undefined
      ? { failed: `${plainNumber(numbers.failed)} failed` }
      : {}),
  };
}

/** The sum of all jobs in words, for the bottom row and for the head of the right side. */
export interface SumWords {
  /** `1 needs you`, for amber. */
  readonly needsYou?: string;
  /** `2 swarms, 1 workflow`; empty when only single agents are there. */
  readonly kinds: string;
  /** `13 agents working`; `ended` when nobody goes on. */
  readonly agents: string;
  /** Both in one, the longest first: the first that has room is taken. Empty when there is no agent. */
  readonly forms: readonly string[];
  /** Only when nobody goes on. */
  readonly failed?: string;
  readonly stopped?: string;
  /** `1 command`. */
  readonly commands?: string;
}

export function sumWords({
  swarms,
  workflows,
  plans,
  agents,
  commands,
  numbers,
}: JobsSum): SumWords {
  const { all, needsYou, working, stopping, waiting, failed, stopped } = numbers;
  const isOver = needsYou + working + stopping + waiting === 0;
  const named = [
    ...(swarms > 0 ? [countOf(swarms, "swarm")] : []),
    ...(workflows > 0 ? [countOf(workflows, "workflow")] : []),
    ...(plans > 0 ? [countOf(plans, "plan")] : []),
  ];
  const kinds = named.join(", ");
  const beside = {
    ...(needsYou > 0
      ? { needsYou: `${plainNumber(needsYou)} ${needsYou === 1 ? "needs" : "need"} you` }
      : {}),
    ...(commands > 0 ? { commands: countOf(commands, "command") } : {}),
  };
  if (all === 0 && named.length === 0) return { kinds, agents: "", forms: [], ...beside };
  if (isOver && all > 0)
    return {
      kinds,
      agents: "ended",
      forms: [`${[...named, ...(agents > 0 ? [countOf(agents, AGENT)] : [])].join(", ")} ended`],
      ...(failed > 0 ? { failed: `${plainNumber(failed)} failed` } : {}),
      ...(stopped > 0 ? { stopped: `${plainNumber(stopped)} stopped` } : {}),
      ...beside,
    };
  const [count, state] =
    working > 0 || (stopping === 0 && waiting === 0)
      ? [working, "working"]
      : stopping > 0
        ? [stopping, "stopping"]
        : [waiting, "waiting"];
  const long = `${countOf(count, AGENT)} ${state}`;
  const short = `${plainNumber(count)} ${state}`;
  const both = [long, short].map((one) => [...named, one].join(", "));
  return {
    kinds,
    agents: long,
    forms: named.length === 0 ? [long, short] : [...both, long, short],
    ...beside,
  };
}

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** `Reading src/mail.js`, `Running npm test`, `Searching for fetch(`: whole, a row makes it shorter. */
export function stepNow({ doing, subject }: StepWords): string {
  if (subject === "") return capital(doing);
  return `${capital(doing)}${doing === "searching" ? " for" : ""} ${subject}`;
}

/** What an agent does now, or what it needs from you; undefined between two steps, and after its end. */
export function agentNow(helper: TeamHelper): string | undefined {
  if (helper.end !== undefined) return undefined;
  if (helper.needs !== undefined) {
    const page = /^https?:\/\/(\S+)$/u.exec(helper.needs.what)?.[1];
    return page === undefined ? `Needs your yes: ${helper.needs.what}` : `Wants to open ${page}`;
  }
  const step = runningStep(helper);
  return step === undefined ? undefined : stepNow(step.words);
}

function runningStep({ steps }: TeamHelper): TeamHelper["steps"][number] | undefined {
  return lastOf(steps, ({ endedAt }) => endedAt === undefined);
}

/** The longest name of a job where the window has 100 columns, and below that. */
export const NAME_ROOM = 19;
export const NAME_ROOM_NARROW = 15;
const JOINING = /(?:\s(?:a|an|and|as|at|by|for|from|in|into|of|on|or|that|the|to|with))+$/iu;

/** The first words of `text` that have room, whole. Only a word that has no room by itself is cut. */
export function shortName(text: string, room = NAME_ROOM): string {
  const words = text.trim().replace(/\s+/gu, " ");
  if (words.length <= room) return words;
  const cut = words.slice(0, room + 1).lastIndexOf(" ");
  if (cut <= 0)
    return `${Array.from(words)
      .slice(0, room - 1)
      .join("")}…`;
  return words
    .slice(0, cut)
    .replace(JOINING, "")
    .replace(/[.,:;]$/u, "");
}

// ---- Counting

interface Facts {
  readonly numbers: JobNumbers;
  readonly endedAt?: number;
  readonly now?: { readonly who: string; readonly does: string };
  readonly outcome?: { readonly who: string; readonly says: string };
  readonly usd?: number;
}

/** All that is said about the agents of one job, in one pass. `toBegin`: tasks that nobody has yet. */
function factsOf(agents: Iterable<TeamHelper>, toBegin = 0, isOver = false): Facts {
  const count: { -readonly [Key in keyof typeof NONE]: number } = { ...NONE };
  count.all = toBegin;
  count[isOver ? "stopped" : "waiting"] = toBegin;
  let endedAt = 0;
  let newest: { readonly helper: TeamHelper; readonly at: number } | undefined;
  let last: TeamHelper | undefined;
  let lost: TeamHelper | undefined;
  let usd: number | undefined;
  let hasPrice = true;
  for (const helper of agents) {
    const state = agentStateOf(helper);
    count.all += 1;
    count[FIELDS[state]] += 1;
    if (helper.tokens !== undefined) {
      if (helper.tokens.usd === undefined || helper.tokens.unknown > 0) hasPrice = false;
      else usd = (usd ?? 0) + helper.tokens.usd;
    }
    if (helper.end === undefined) {
      const at = state === "working" ? runningStep(helper)?.at : undefined;
      if (at !== undefined && (newest === undefined || at > newest.at)) newest = { helper, at };
      continue;
    }
    const at = helper.endedAt ?? helper.heardAt;
    endedAt = Math.max(endedAt, at);
    if (state === "failed" && at >= (lost?.endedAt ?? 0)) lost = helper;
    if (last === undefined || at >= (last.endedAt ?? last.heardAt)) last = helper;
  }
  const isEnded =
    count.all > 0 && count.needsYou + count.working + count.stopping + count.waiting === 0;
  const does = newest === undefined ? undefined : agentNow(newest.helper);
  const told = lost ?? last;
  const says =
    told === undefined
      ? undefined
      : lost === undefined
        ? (told.sentence ?? told.reason)
        : (told.reason ?? told.sentence);
  return {
    numbers: count,
    ...(isEnded ? { endedAt } : {}),
    ...(newest !== undefined && does !== undefined
      ? { now: { who: newest.helper.name, does } }
      : {}),
    ...(isEnded && told !== undefined && says !== undefined
      ? { outcome: { who: told.name, says: capital(says) } }
      : {}),
    ...(hasPrice && usd !== undefined ? { usd } : {}),
  };
}

/** The sum over some jobs: also for a screen that shows only a part of {@link JobsNow.jobs}. */
export function sumOf(jobs: readonly Job[]): JobsSum {
  const numbers: { -readonly [Key in keyof typeof NONE]: number } = { ...NONE };
  const withAgents = jobs.filter(({ kind }) => kind !== "command");
  for (const job of withAgents)
    for (const key of Object.keys(NONE) as (keyof typeof NONE)[]) numbers[key] += job.numbers[key];
  const goOn = withAgents.filter(({ endedAt }) => endedAt === undefined);
  const counted = goOn.length > 0 ? goOn : withAgents;
  const of = (kind: JobKind): number => counted.filter((job) => job.kind === kind).length;
  return {
    swarms: of("swarm"),
    workflows: of("workflow"),
    plans: of("plan"),
    agents: of("agent"),
    commands: jobs.filter(({ kind, endedAt }) => kind === "command" && endedAt === undefined)
      .length,
    numbers,
  };
}

// ---- From the teams of the chat to jobs

/** Newest handed first, without a copy: who leads a team stands before the team. */
function* newestFirst(groups: readonly TeamGroup[]): Generator<TeamHelper> {
  for (let at = groups.length - 1; at >= 0; at -= 1) {
    const { helpers, teams } = groups[at]!;
    if (teams.length > 0) yield* newestFirst(teams);
    for (let index = helpers.length - 1; index >= 0; index -= 1) yield* withTeams(helpers[index]!);
  }
}

function* withTeams(helper: TeamHelper): Generator<TeamHelper> {
  yield helper;
  if (helper.teams.length > 0) yield* newestFirst(helper.teams);
}

/** The first try of a team: its id is the id of the job, whatever try is under way. */
function firstTry(group: TeamGroup): TeamGroup {
  let first = group;
  while (first.before !== undefined) first = first.before;
  return first;
}

/**
 * Jobs that a run of agents makes. FIRST FORM: a team that a message began is a swarm, a task in the background is an agent.
 * Workflows, plans, parts, what the person asked for and names from the model come with the events that tell them.
 */
function jobsOf(board: TeamBoardModel): Job[] {
  const jobs: Job[] = [];
  const taken = new Map<string, number>();
  const named = (text: string): string => {
    const name = shortName(text);
    const before = taken.get(name) ?? 0;
    taken.set(name, before + 1);
    return before === 0 ? name : `${name} ${before + 1}`;
  };
  let { toBegin } = board;
  const isOver = board.endedAt !== undefined;
  for (const group of board.roots) {
    const first = firstTry(group);
    const page = { board: board.startedAt, group: first.id };
    const id = `${board.startedAt}/${first.id}`;
    if (group.runId === PLAN_RUN) {
      for (const helper of group.helpers) {
        const agents = (): Iterable<TeamHelper> => withTeams(helper);
        const { numbers, ...facts } = factsOf(agents());
        jobs.push({
          id: `${id}/${helper.id}`,
          kind: numbers.all > 1 ? "swarm" : "agent",
          name: named(helper.name),
          about: helper.task,
          startedAt: helper.handedAt,
          numbers,
          ...facts,
          tryNumber: helper.tries ?? 1,
          ...((helper.tries ?? 1) > 1 ? { isSecondTry: true as const } : {}),
          agents,
          open: { ...page, agent: helper.id },
        });
      }
      continue;
    }
    // A second try whose agents have not come yet shows those of the first: a swarm of nobody is none.
    let shown = group;
    while (shown.helpers.length + shown.teams.length === 0 && shown.before !== undefined)
      shown = shown.before;
    const agents = (): Iterable<TeamHelper> => newestFirst([shown]);
    // How many tasks nobody has yet is known for the whole board only.
    const { numbers, ...facts } = factsOf(agents(), toBegin, isOver);
    if (numbers.all === 0) continue;
    toBegin = 0;
    const about = first.about === "" ? board.job : first.about;
    const only = numbers.all === 1 ? shown.helpers[0] : undefined;
    jobs.push({
      id,
      kind: only === undefined ? "swarm" : "agent",
      name: named(only?.name ?? about),
      about: only?.task ?? about,
      startedAt: first.at,
      numbers,
      ...facts,
      tryNumber: group.attempt,
      ...(group.attempt > 1 ? { isSecondTry: true as const } : {}),
      agents,
      open: page,
    });
  }
  return [...jobs, ...jobsInLine(board, jobs)];
}

/** The swarms of the same answer whose turn has not come. None is there before the first of them has agents. */
function jobsInLine(board: TeamBoardModel, before: readonly Job[]): Job[] {
  const isOver = board.over !== undefined;
  const names = new Set(before.map(({ name }) => nameKey(name)));
  const first = lastOf(before, ({ open }) => !("task" in open) && open.agent === undefined);
  if (first === undefined && !isOver) return [];
  let last = first?.name;
  const shown = isOver ? board.inLine.filter(({ tasks }) => tasks > 0) : board.inLine;
  return shown.map(({ id, at, name, about, tasks, begins }) => {
    // A name from the model goes the same way as that of an agent: none can pass for Omega, for you or for a state.
    const own = shortName(helperName({ task: name ?? about, taken: names }, false));
    names.add(nameKey(own));
    const waitsFor = isOver || begins === true ? undefined : last;
    last = own;
    return {
      id: `${board.startedAt}/${id}`,
      kind: "swarm",
      name: own,
      about,
      // It is told before the first one begins, and stands behind it.
      startedAt: Math.max(at, first?.startedAt ?? 0),
      ...(isOver ? { endedAt: board.over!.at } : {}),
      numbers: { ...NONE, all: tasks, [isOver ? "stopped" : "waiting"]: tasks },
      tryNumber: 1,
      agents: () => [],
      open: { board: board.startedAt, group: id },
      ...(waitsFor === undefined
        ? {}
        : { waitsFor, now: { who: "", does: `starts when ${waitsFor} is done` } }),
    };
  });
}

const COMMAND_STATES: Readonly<Record<TrayEntry["status"], AgentState>> = {
  running: "working",
  done: "done",
  failed: "failed",
  stale: "stopped",
};

function commandJob({ id, label, line, detail, since, status, endedAt, reason }: TrayEntry): Job {
  const printed = detail?.trimEnd().split("\n").at(-1)?.trim() ?? "";
  const isOver = status !== "running";
  const says = reason ?? printed;
  return {
    id,
    kind: "command",
    name: shortName(label),
    about: line ?? label,
    startedAt: since,
    ...(isOver ? { endedAt: endedAt ?? since } : {}),
    numbers: { ...NONE, all: 1, [FIELDS[COMMAND_STATES[status]]]: 1 },
    ...(!isOver && printed !== "" ? { now: { who: label, does: printed } } : {}),
    ...(isOver && says !== "" ? { outcome: { who: label, says } } : {}),
    tryNumber: 1,
    agents: () => [],
    open: { task: id },
  };
}

const kept = new WeakMap<TeamBoards, { readonly stamp: string; readonly now: JobsNow }>();

/**
 * What runs in the chat, and the teams that have ended since the last message was sent. Counted once for each change: as long as
 * nothing changed the same object comes back. `_now` is for facts that change by time alone; there is none of them yet.
 */
export function jobsNow(boards: TeamBoards, tray: readonly TrayEntry[], _now: number): JobsNow {
  const shown = boards.boards.filter(
    (board) =>
      board.exists &&
      (board.endedAt === undefined || board === boards.ended || board === boards.ofNewest),
  );
  const commands = tray.filter(({ kind }) => kind === "shell");
  const stamp = JSON.stringify([
    shown.map(({ startedAt, version }) => [startedAt, version]),
    commands,
  ]);
  const before = kept.get(boards);
  if (before?.stamp === stamp) return before.now;
  const inOrder = (jobs: Job[]): Job[] => jobs.sort((a, b) => a.startedAt - b.startedAt);
  const jobs = [...inOrder(shown.flatMap(jobsOf)), ...inOrder(commands.map(commandJob))];
  const now = { version: (before?.now.version ?? 0) + 1, jobs, sum: sumOf(jobs) };
  kept.set(boards, { stamp, now });
  return now;
}

/** The job that `page` belongs to, or an agent of which it shows; undefined when it is not there any more. */
export function jobAt({ jobs }: Pick<JobsNow, "jobs">, page: JobPage): Job | undefined {
  return jobs.find(({ open }) => {
    if ("task" in page || "task" in open)
      return "task" in page && "task" in open && page.task === open.task;
    return (
      page.board === open.board &&
      page.group === open.group &&
      (open.agent === undefined || page.agent === open.agent)
    );
  });
}

/** The team that `page` shows, in the try that is under way. */
export function groupOf(boards: TeamBoards, page: JobPage): TeamGroup | undefined {
  if ("task" in page) return undefined;
  const board = boards.boards.find(({ startedAt }) => startedAt === page.board);
  const search = (groups: readonly TeamGroup[]): TeamGroup | undefined => {
    for (const group of groups) {
      const found =
        firstTry(group).id === page.group
          ? group
          : (search(group.teams) ?? search(group.helpers.flatMap(({ teams }) => teams)));
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return board === undefined ? undefined : search(board.roots);
}

// ---- Made up, for tests and drawings: nothing below is ever shown to a person as their own

/** The moment of all made-up jobs: give it to the drawing as the time of day. */
export const MADE_UP_AT = Date.UTC(2026, 11, 27, 12, 0, 0);

interface Person {
  readonly name: string;
  readonly is: AgentState;
  /** What it does (`reading src/tax.js`), needs, found, or why it failed. */
  readonly what?: string;
  /** How long it has worked, or worked; for one that needs you, how long it waits. */
  readonly seconds?: number;
  /** When its running step began, or how long ago it ended. */
  readonly ago?: number;
  readonly usd?: number;
}

const person = (
  name: string,
  is: AgentState,
  what?: string,
  seconds?: number,
  usd?: number,
  ago?: number,
): Person => ({
  name,
  is,
  ...(what === undefined ? {} : { what }),
  ...(seconds === undefined ? {} : { seconds }),
  ...(usd === undefined ? {} : { usd }),
  ...(ago === undefined ? {} : { ago }),
});

interface MadeUp {
  readonly kind: JobKind;
  readonly name: string;
  readonly about: string;
  /** How long ago it began, in seconds. */
  readonly began: number;
  readonly people: readonly Person[];
  readonly steps?: readonly JobStep[];
  /** The part of each person, in the order of `people`. */
  readonly partOf?: readonly string[];
  readonly asked?: number;
  readonly atOnce?: number;
  /** For what a step says at the end, where no agent did it. */
  readonly outcome?: Job["outcome"];
}

function madeUpHelper(one: Person, index: number, team: TeamGroup): TeamHelper {
  const { name, is, what = "", seconds = 30, ago, usd } = one;
  const isOver = is === "done" || is === "failed" || is === "stopped";
  const until = isOver ? MADE_UP_AT - (ago ?? 5) * 1000 : MADE_UP_AT;
  // Who needs you had worked for a while before it asked.
  const begunAt = until - (is === "needs you" ? seconds + 30 : seconds) * 1000;
  const [doing = "", ...subject] = what.split(" ");
  const isBusy = is === "working" || is === "stopping";
  return {
    id: `${team.id}-h${index + 1}`,
    team,
    memberId: `member-${index + 1}`,
    partId: `part-${index + 1}`,
    taskId: undefined,
    name,
    role: undefined,
    task: `Look at ${name}`,
    may: undefined,
    handedAt: is === "waiting" ? team.at : begunAt,
    ...(is === "waiting" ? { queued: true } : { begunAt }),
    heardAt: is === "waiting" ? team.at : until,
    ...(isOver ? { end: is, endedAt: until } : {}),
    ...(is === "done" && what !== "" ? { sentence: what, resultLines: 1 } : {}),
    ...(isOver && is !== "done" && what !== "" ? { reason: what } : {}),
    ...(is === "stopping" ? { stoppedBy: "you stopped it" } : {}),
    ...(is === "needs you"
      ? { needs: { id: `card-${name}`, what, at: MADE_UP_AT - seconds * 1000 } }
      : {}),
    lane: undefined,
    teams: [],
    steps: isBusy
      ? [
          {
            id: `step-${index + 1}`,
            at: MADE_UP_AT - (ago ?? seconds) * 1000,
            words: { doing, did: doing, subject: subject.join(" ") },
          },
        ]
      : [],
    stepCount: isBusy ? 1 : 0,
    changed: new Set(),
    ...(usd === undefined
      ? {}
      : { tokens: { input: 20_000, output: 1_000, cached: 0, unknown: 0, usd } }),
    asking: new Map(),
    asked: new Map(),
    answered: new Map(),
  };
}

function madeUpJob(made: MadeUp, index: number): Job {
  const { kind, name, about, began, people, steps, partOf, asked, atOnce } = made;
  const at = MADE_UP_AT - began * 1000;
  const helpers: TeamHelper[] = [];
  const team: TeamGroup = {
    id: `t${index + 1}`,
    runId: `made-up-${index + 1}`,
    nodeId: `made-up-${index + 1}`,
    parent: undefined,
    of: undefined,
    name,
    about,
    at,
    attempt: 1,
    helpers,
    names: new Set(),
    roles: new Set(),
    teams: [],
    talk: true,
    helperLimitMs: undefined,
    endsAt: undefined,
  };
  people.forEach((one, place) => helpers.push(madeUpHelper(one, place, team)));
  const begun = ({ begunAt = 0 }: TeamHelper): number => begunAt;
  const newest = [...helpers].sort((a, b) => begun(b) - begun(a));
  const { numbers, ...facts } = factsOf(newest);
  const parts = [...new Set(partOf)].map((part): JobPart => {
    const own = new Set(helpers.filter((_, place) => partOf?.[place] === part));
    const agents = (): Iterable<TeamHelper> => newest.filter((helper) => own.has(helper));
    return { name: part, numbers: factsOf(agents()).numbers, agents };
  });
  return {
    id: `${MADE_UP_BOARD}/${team.id}`,
    kind,
    name,
    about,
    startedAt: at,
    numbers: {
      ...numbers,
      ...(asked === undefined ? {} : { asked }),
      ...(atOnce === undefined ? {} : { atOnce }),
    },
    ...facts,
    ...(made.outcome === undefined ? {} : { outcome: made.outcome }),
    ...(steps === undefined ? {} : { steps }),
    ...(parts.length === 0 ? {} : { parts }),
    tryNumber: 1,
    agents: () => newest,
    open: { board: MADE_UP_BOARD, group: team.id },
  };
}

const MADE_UP_BOARD = MADE_UP_AT - 420_000;

const SERVER: TrayEntry = {
  id: "shell:made-up",
  kind: "shell",
  label: "npm start",
  line: "npm start",
  detail: "localhost:3000",
  since: MADE_UP_AT - 35 * 60_000,
  status: "running",
};

const LANGUAGES = [
  ["german", "de", 11],
  ["french", "fr", 9],
  ["spanish", "es", 2],
  ["polish", "pl", 15],
  ["dutch", "nl", 4],
  ["czech", "cs", 8],
  ["greek", "el", 3],
  ["danish", "da", 6],
] as const;
const LANGUAGES_LATER = ["swedish", "finnish", "turkish"] as const;

const CHECKOUT = {
  kind: "swarm",
  name: "checkout",
  about: "make the checkout fast and safe",
} as const;
const LANGUAGE_CHECK = {
  kind: "swarm",
  name: "languages",
  about: "find what is missing in 12 languages",
} as const;
const RELEASE = {
  kind: "workflow",
  name: "release check",
  about: "runs the tests, then writes the notes",
} as const;

const ago = (seconds: number): number => MADE_UP_AT - seconds * 1000;

function stepDone(
  name: string,
  found: string,
  began: number,
  took: number,
  agent?: string,
): JobStep {
  const since = ago(began);
  return {
    id: name,
    name,
    state: "done",
    since,
    endedAt: since + took * 1000,
    found,
    ...(agent === undefined ? {} : { agent }),
  };
}

const stepLater = (name: string): JobStep => ({ id: name, name, state: "waiting" });

function twoSwarms(): MadeUp[] {
  return [
    {
      ...CHECKOUT,
      began: 74,
      people: [
        person("security", "working", "reading src/checkout.js", 68, 0.08, 12),
        person("mail", "working", "reading src/mail.js", 70, 0.09, 2),
        person("tax", "working", "reading src/tax.js", 65, 0.06, 7),
        person("search", "working", "searching fetch(", 46, 0.11, 9),
        person("tests", "done", "No test covers an empty cart", 41, 0.1, 20),
      ],
    },
    {
      ...LANGUAGE_CHECK,
      began: 60,
      people: [
        ...LANGUAGES.map(([name, code, seconds]) =>
          person(
            name,
            "working",
            `reading src/text/${code}.json`,
            seconds,
            0.03,
            name === "german" ? 1 : seconds,
          ),
        ),
        person("italian", "done", "Two texts are too long for the button", 31, 0.04, 16),
        ...LANGUAGES_LATER.map((name) => person(name, "waiting")),
      ],
    },
    {
      ...RELEASE,
      began: 58,
      people: [
        person("version", "done", "Set to 2.4.0", 4, 0.05, 54),
        person("links", "done", "All 41 links answer", 5, 0.07, 48),
        person("tests", "working", "running npm test", 48, 0.12),
      ],
      steps: [
        stepDone("version", "Set to 2.4.0", 58, 4, "t3-h1"),
        stepDone("links", "All 41 links answer", 53, 5, "t3-h2"),
        {
          id: "tests",
          name: "tests",
          state: "working",
          now: "Running npm test",
          since: ago(48),
          agent: "t3-h3",
        },
        stepLater("notes"),
        stepLater("publish"),
      ],
    },
  ];
}

interface MadeUpPart {
  readonly name: string;
  readonly done: number;
  readonly working: number;
  readonly all: number;
  /** Who has a name of its own; the others are numbered. */
  readonly known: readonly Person[];
}

const TOO_MUCH = "Too much for this model to read";
const PARTS: readonly MadeUpPart[] = [
  {
    name: "safety",
    done: 58,
    working: 9,
    all: 80,
    known: [
      person("reset link", "done", "The link in the email works twice", 38, undefined, 1),
      person("login", "working", "reading src/login.js", 11),
    ],
  },
  {
    name: "speed",
    done: 45,
    working: 8,
    all: 70,
    known: [
      person("orders", "done", "The list reads every customer again", 44, undefined, 4),
      person("menu", "working", "reading src/menu.js", 2),
      person("server log", "failed", TOO_MUCH, 21, undefined, 90),
    ],
  },
  {
    name: "tests",
    done: 34,
    working: 6,
    all: 60,
    known: [
      person("stock", "done", "No test covers a full stock", 52, undefined, 3),
      person("coupons", "working", "searching round( in src", 5),
      person("old pictures", "failed", TOO_MUCH, 17, undefined, 120),
    ],
  },
  {
    name: "words",
    done: 24,
    working: 4,
    all: 40,
    known: [
      person("returns", "done", "The page says 14 days, the terms say 30", 40, undefined, 2),
      person("stores", "working", "reading pages/stores.html", 9),
    ],
  },
  {
    name: "links",
    done: 17,
    working: 2,
    all: 30,
    known: [person("partners", "failed", "No answer from Anthropic", 52, undefined, 60)],
  },
  {
    name: "prices",
    done: 9,
    working: 2,
    all: 20,
    known: [person("rates", "needs you", "https://ecb.europa.eu/rates", 41)],
  },
];

function threeHundred(): MadeUp {
  const people: Person[] = [];
  const partOf: string[] = [];
  for (const { name, done, working, all, known } of PARTS) {
    const own = [...known];
    const count = (is: AgentState): number => own.filter((one) => one.is === is).length;
    const next = (): string => `${name} ${own.length + 1}`;
    while (count("done") < done)
      own.push(person(next(), "done", "Nothing is wrong here", 35, undefined, 10 + own.length * 4));
    while (count("working") < working)
      own.push(
        person(
          next(),
          "working",
          `reading src/${name}/${own.length + 1}.js`,
          12 + (own.length % 20),
        ),
      );
    while (own.length < all) own.push(person(next(), "waiting"));
    for (const one of own) {
      people.push(one);
      partOf.push(name);
    }
  }
  const begun = people.filter(({ is }) => is !== "waiting").length;
  return {
    kind: "swarm",
    name: "whole shop",
    about: "look at every part of the shop and find what is wrong",
    began: 400,
    people: people.map((one) => (one.is === "waiting" ? one : { ...one, usd: 24.1 / begun })),
    partOf,
    asked: 300,
    atOnce: 32,
  };
}

function thePlan(): MadeUp {
  return {
    kind: "plan",
    name: "create the game",
    about: "five steps, one after the other",
    began: 104,
    people: [person("Write the game", "working", "reading src/map.js", 28, 0.21, 6)],
    steps: [
      stepDone("Look at what is there", "The map and the cars exist", 104, 28),
      stepDone("Decide how to build it", "Three files, one for each part", 40, 9),
      {
        id: "Write the game",
        name: "Write the game",
        state: "working",
        now: "Reading src/map.js",
        since: ago(28),
        agent: "t1-h1",
      },
      stepLater("Check it"),
      stepLater("Bring it together"),
    ],
  };
}

function allDone(): MadeUp[] {
  const failed = "No answer from Anthropic";
  return [
    {
      ...CHECKOUT,
      began: 260,
      people: [
        person("security", "done", "The page shows no address of others", 122, 0.2, 90),
        person("mail", "done", "The mail can wait until the order is saved", 110, 0.18, 70),
        person("tax", "done", "The table never changes, so one read is enough", 130, 0.17, 30),
        person("search", "done", "It reads the whole product list for each letter", 48, 0.11, 190),
        person("tests", "done", "No test covers an empty cart", 41, 0.1, 205),
      ],
    },
    {
      ...LANGUAGE_CHECK,
      began: 246,
      people: [
        ...LANGUAGES.map(([name], index) =>
          name === "greek"
            ? person(name, "failed", failed, 52, undefined, 110)
            : person(name, "done", "Nothing is missing", 40, 0.05, 40 + index * 9),
        ),
        person("italian", "done", "Two texts are too long for the button", 31, 0.04, 202),
        ...LANGUAGES_LATER.map((name, index) =>
          person(name, "done", "Nothing is missing", 36, 0.05, 20 + index * 5),
        ),
      ],
    },
    {
      ...RELEASE,
      began: 244,
      people: [
        person("version", "done", "Set to 2.4.0", 4, 0.05, 240),
        person("links", "done", "All 41 links answer", 5, 0.07, 234),
        person("tests", "done", "npm test passed", 96, 0.3, 138),
      ],
      steps: [
        stepDone("version", "Set to 2.4.0", 244, 4, "t3-h1"),
        stepDone("links", "All 41 links answer", 239, 5, "t3-h2"),
        stepDone("tests", "npm test passed", 234, 96, "t3-h3"),
        stepDone("notes", "Written to NOTES.md", 138, 12),
        stepDone("publish", "Version 2.4.0 is ready", 20, 12),
      ],
      outcome: { who: "publish", says: "Version 2.4.0 is ready" },
    },
  ];
}

export type MadeUpScene = "two swarms" | "300" | "plan" | "all done";

const SCENES: Readonly<
  Record<MadeUpScene, { readonly jobs: () => readonly MadeUp[]; readonly server: boolean }>
> = {
  "two swarms": { jobs: twoSwarms, server: true },
  "300": { jobs: () => [threeHundred()], server: true },
  plan: { jobs: () => [thePlan()], server: false },
  "all done": { jobs: allDone, server: false },
};

/**
 * Four scenes of the plan with the numbers of its pictures, for the tests of whoever draws jobs. Give the drawing
 * {@link MADE_UP_AT} as the time. The agents are whole ones, so what reads a `TeamHelper` works with them too.
 */
export function madeUpJobs(scene: MadeUpScene): JobsNow {
  const { jobs, server } = SCENES[scene];
  const all = [...jobs().map(madeUpJob), ...(server ? [commandJob(SERVER)] : [])];
  return { version: Object.keys(SCENES).indexOf(scene) + 1, jobs: all, sum: sumOf(all) };
}
