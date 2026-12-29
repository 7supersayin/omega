/**
 * What the pages of a swarm, a workflow, a plan and an agent say (pure): what an agent does now, why some of them failed, how far each
 * part of a large swarm is. Where it stands on a page is the matter of `job-page.ts`. States and numbers come from `agent-groups.ts`
 * alone, so a page never says another number than the rows below the message box.
 */
import { agentStateOf, jobKindWords, shortName, stepNow } from "./agent-groups.js";
import type { AgentState, Job, JobNumbers, JobPart } from "./agent-groups.js";
import { cells, fit, type Row, type Tone } from "./team-cells.js";
import { frameSigns } from "../cell-width.js";
import { modelSaid } from "../model-name.js";
import { othersIn, workParts } from "./team-list.js";
import {
  endsIn,
  hasBegun,
  lastOf,
  taskApart,
  timeOfHelper,
  tryName,
  type TeamBoardModel,
  type TeamGroup,
  type TeamHelper,
} from "./team-rows.js";
import type { TeamMessage } from "./team-feed.js";
import { AGENT, countOf, plainNumber, teamClock, tokenCount } from "./team-words.js";

/** File stems that say nothing of what an agent is for. */
const GENERIC_FILE_STEMS: ReadonlySet<string> = new Set([
  "app",
  "config",
  "constants",
  "helper",
  "helpers",
  "index",
  "init",
  "lib",
  "main",
  "mod",
  "page",
  "readme",
  "route",
  "style",
  "styles",
  "test",
  "type",
  "types",
  "util",
  "utils",
]);

/** Human role name for an agent: turns bare filenames like `physics.js` into `Physics`, matching the right-side panel. */
export function displayAgentName(name: string): string {
  const trimmed = name.trim();
  if (
    !/^(?:.*[\\/])?([\p{L}\p{N}_-]+)(?:\.(?:test|spec|d))?\.(?:[jt]sx?|mjs|cjs|py|rs|go|rb|css|scss|html|json|yaml|yml|md|sh|sql|java|cpp|c|h|swift|kt)$/iu.test(
      trimmed,
    )
  )
    return name;
  const parts = trimmed
    .split(/[\\/]/u)
    .filter((part) => part !== "" && part !== "." && part !== "..");
  if (parts.length === 0) return name;
  const raw = parts.at(-1)!.replace(/(?:\.(?:test|spec|d))?\.[a-z][a-z0-9]{0,7}$/iu, "");
  const tidy = (value: string): string =>
    value
      .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
      .replace(/[-_.]+/gu, " ")
      .trim();
  let words = tidy(raw);
  if (
    (!/\p{L}{2}/u.test(words) || GENERIC_FILE_STEMS.has(words.toLowerCase())) &&
    parts.length > 1
  ) {
    words = tidy(parts.at(-2)!);
  }
  if (!/\p{L}{2}/u.test(words) || GENERIC_FILE_STEMS.has(words.toLowerCase())) return name;
  if (/^[A-Z0-9]{2,6}$/u.test(words)) return words;
  const lower = words.toLowerCase();
  return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
}

export const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const small = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

/** The colour of a state, everywhere the same. */
export const STATE_TONES: Readonly<Record<AgentState, Tone>> = {
  "needs you": "need",
  failed: "bad",
  working: "text",
  stopping: "text",
  waiting: "soft",
  done: "good",
  stopped: "soft",
};

const FILE_WITH_FOLDERS = /^(?:~|\.{1,2}|[^\s/:]+)?\/(?:[^\s/]+\/)*(?=[^\s/]*\.\p{L}[^\s/]*$)/u;
/** Files lose their folders; `and/or` and a web address stay as they are. */
const withoutFolders = (text: string): string =>
  text
    .split(" ")
    .map((word) => word.replace(FILE_WITH_FOLDERS, ""))
    .join(" ");

/** The longest of `forms` that has room; else a file loses its folders, then whole words go from the end. No word is cut in the middle. */
export function fitted(forms: readonly string[], room: number): string {
  const said = forms.filter((form) => form !== "");
  const last = said.at(-1);
  if (last === undefined || room <= 0) return "";
  const whole = said.find((form) => cells(form) <= room);
  if (whole !== undefined) return whole;
  const bare = withoutFolders(last);
  return cells(bare) <= room ? bare : fit(shortName(bare, room), room);
}

/** What the pages know beside the agents themselves. */
export interface Around {
  readonly board?: TeamBoardModel | undefined;
  readonly now: number;
  readonly model?: string | undefined;
  /** The states of the agents when their job was counted: a row never says another one than the numbers above it and below the message box. */
  readonly states?: ReadonlyMap<TeamHelper, AgentState> | undefined;
}
export const stateIn = (agent: TeamHelper, { states }: Pick<Around, "states">): AgentState =>
  states?.get(agent) ?? agentStateOf(agent);

/** After so long without a word from the model, or between two steps, the page says so. */
const MODEL_WAIT_AFTER_MS = 2_000;
const SILENT_AFTER_MS = 20_000;
const SINCE_STEP_AFTER_MS = 10_000;
const BETWEEN_STEPS_MS = 30_000;
/** Only show a countdown when an agent is within two minutes of its limit. */
const NEAR_LIMIT_MS = 120_000;

/** Total input + output tokens for an agent (`14k`, `33k`), or undefined until non-zero usage is reported. */
export function agentTokens(agent: TeamHelper): string | undefined {
  if (agent.tokens === undefined) return undefined;
  const total = agent.tokens.input + agent.tokens.output;
  if (total <= 0) return undefined;
  return `${agent.tokens.unknown > 0 ? "≥" : ""}${tokenCount(total)}`;
}

/** Total input + output tokens across all agents of `job`, when non-zero (cached per Job snapshot). */
const cachedJobTokens = new WeakMap<Job, string | undefined>();
export function jobTokens(job: Job): string | undefined {
  if (cachedJobTokens.has(job)) return cachedJobTokens.get(job);
  let total = 0;
  let unknown = 0;
  for (const { tokens } of job.agents()) {
    if (tokens === undefined) continue;
    total += tokens.input + tokens.output;
    unknown += tokens.unknown;
  }
  const value = total <= 0 ? undefined : `${unknown > 0 ? "≥" : ""}${tokenCount(total)}`;
  cachedJobTokens.set(job, value);
  return value;
}

/** Truthful live model-wait text while an agent has an open model request and no running step. */
export function modelWaitOf(agent: TeamHelper, around: Around): string | undefined {
  const { now, model } = around;
  if (agent.end !== undefined || stateIn(agent, around) !== "working") return undefined;
  if (agent.steps.some(({ endedAt }) => endedAt === undefined)) return undefined;
  const { asks } = agent;
  if (asks === undefined) return undefined;
  const ms = now - asks.at;
  if (ms < MODEL_WAIT_AFTER_MS) return undefined;
  const name = agent.model ?? model;
  const who = name === undefined ? "the model" : modelSaid(name);
  if (ms >= SILENT_AFTER_MS)
    return `${asks.is === "sent" ? "No answer from" : "No further word from"} ${who} for ${teamClock(ms)}`;
  return `Waiting for ${who} · ${teamClock(ms)}`;
}

/** What an agent that does no step at this moment waits for, once that takes long; undefined while there is nothing to say. */
export function silenceOf(agent: TeamHelper, around: Around): string | undefined {
  const { now, model } = around;
  if (agent.end !== undefined || stateIn(agent, around) !== "working") return undefined;
  if (agent.steps.some(({ endedAt }) => endedAt === undefined)) return undefined;
  const { asks, whole } = agent;
  if (asks !== undefined) {
    const ms = now - asks.at;
    if (ms < SILENT_AFTER_MS) return undefined;
    const name = agent.model ?? model;
    const who = name === undefined ? "the model" : modelSaid(name);
    return `${asks.is === "sent" ? "No answer from" : "No further word from"} ${who} for ${teamClock(ms)}`;
  }
  if (whole !== undefined) return "Omega checks its result";
  const last = lastOf(agent.steps, ({ endedAt }) => endedAt !== undefined);
  const ms = now - (last?.endedAt ?? agent.heardAt);
  if (ms < BETWEEN_STEPS_MS) return undefined;
  return last === undefined
    ? "Working on its task"
    : `Still working, last step ${teamClock(ms)} ago`;
}

/** The agents that `agent` has put to work, all of them. */
export function* agentsBelow(agent: TeamHelper): Generator<TeamHelper> {
  for (const team of agent.teams) yield* agentsOf(team);
}
function* agentsOf(team: TeamGroup): Generator<TeamHelper> {
  for (const agent of team.helpers) {
    yield agent;
    yield* agentsBelow(agent);
  }
  for (const below of team.teams) yield* agentsOf(below);
}

function waitForms(agent: TeamHelper, { board, now }: Around): readonly string[] {
  if (agent.queued === true) return ["Begins when it is its turn", ""];
  const [question] = agent.asking.values();
  if (question !== undefined) {
    const who = board === undefined ? "another agent" : displayAgentName(board.nameOf(question.to));
    return [
      `Waits for an answer of ${who}, ${teamClock(now - question.at)}`,
      `Waits for an answer of ${who}`,
      "Waits for an answer",
    ];
  }
  const below = [...agentsBelow(agent)];
  const open = below.filter(({ end }) => end === undefined).length;
  if (open === 0) return ["Begins when it is its turn", ""];
  return [
    `Waits for ${open === below.length ? "its" : `${open} of its`} ${countOf(below.length, AGENT)}`,
  ];
}

function workForms(agent: TeamHelper, around: Around): readonly string[] {
  const step = lastOf(agent.steps, ({ endedAt }) => endedAt === undefined);
  const last = agent.steps.at(-1);
  const ends = endsIn(agent, around.now);
  const tail =
    ends === undefined || ends > NEAR_LIMIT_MS ? "" : `, Omega ends it in ${teamClock(ends)}`;
  const silence = silenceOf(agent, around);
  if (step === undefined && silence !== undefined) return [`${silence}${tail}`, silence];
  const wait = step === undefined ? modelWaitOf(agent, around) : undefined;
  if (step === undefined && wait !== undefined) {
    if (last === undefined)
      return [`${wait}${tail}`, wait, agent.task === "" ? wait : `Begins: ${taskApart(agent)}`];
    if (last.ok === false) return [`${wait}${tail}`, wait];
    const did = capital(`${last.words.did} ${last.words.subject}`.trim());
    return [`${did} · ${small(wait)}${tail}`, `${withoutFolders(did)} · ${small(wait)}`, wait, did];
  }
  if (
    step === undefined &&
    agent.activity !== undefined &&
    agent.activity.at >= (last?.endedAt ?? 0)
  ) {
    const live = capital(agent.activity.text);
    return [`${live}${tail}`, live];
  }
  if (last === undefined) {
    // A chat that is sent only who works for whom knows their newest words and no step.
    if (agent.says !== undefined) return [capital(agent.says)];
    return agent.task === ""
      ? ["Has just begun"]
      : [`Begins: ${taskApart(agent)}${tail}`, `Begins: ${taskApart(agent)}`];
  }
  const { words } = step ?? last;
  const said =
    step === undefined ? capital(`${words.did} ${words.subject}`.trim()) : stepNow(words);
  const since = step === undefined && last.endedAt !== undefined ? around.now - last.endedAt : 0;
  const age = since >= SINCE_STEP_AFTER_MS ? ` · ${teamClock(since)}` : "";
  const others = around.board === undefined ? [] : othersIn(around.board, agent, words.subject);
  const also =
    others.length === 0
      ? ""
      : `, also changed by ${others.length === 1 ? displayAgentName(others[0]!.name) : countOf(others.length, "other")}`;
  return [
    `${said}${also}${age}${tail}`,
    `${said}${also}${age}`,
    `${withoutFolders(said)}${also}${age}`,
    `${withoutFolders(said)}${also}`,
    said,
  ];
}

/** Why an agent ended without a whole result, as a sentence. */
export function reasonOf(agent: TeamHelper): string {
  const { reason, end } = agent;
  if (reason?.startsWith("you stopped it") === true) return "Stopped by you";
  if (reason !== undefined && reason !== "") return capital(reason);
  if (agentStateOf(agent) === "failed") return "It gave no reason";
  return end === "not begun" ? "It had not begun" : "It was stopped";
}

/** Shared truthful activity/outcome forms for pages, rows, and the right side: longest form first. */
export function activityForms(agent: TeamHelper, around: Around): readonly string[] {
  return whatForms(agent, around);
}

/** What an agent does now, needs, found, or why it ended: the longest form first. */
export function whatForms(agent: TeamHelper, around: Around): readonly string[] {
  const again = agent.tries === undefined ? "" : tryName(agent.tries);
  const with2 = (forms: readonly string[]): readonly string[] =>
    again === "" || agent.end !== undefined
      ? forms
      : [`${forms[0] === "" ? capital(again) : `${forms[0]}, ${again}`}`, ...forms];
  switch (stateIn(agent, around)) {
    case "needs you": {
      const what = agent.needs?.what ?? "";
      const page = /^https?:\/\/(\S+)$/u.exec(what)?.[1];
      return page === undefined ? [`Needs your yes: ${what}`] : [`Wants to open ${page}`];
    }
    case "failed":
    case "stopped":
      return [reasonOf(agent)];
    case "done": {
      if (agent.sentence !== undefined && agent.sentence !== "") return [agent.sentence];
      if (agent.changed.size === 1) return [`Wrote ${withoutFolders([...agent.changed][0]!)}`];
      if (agent.changed.size > 1) return [`Wrote ${countOf(agent.changed.size, "file")}`];
      return [""];
    }
    case "stopping":
      return ["You stopped it, it ends now", "You stopped it"];
    case "waiting":
      return with2(waitForms(agent, around));
    default:
      return with2(workForms(agent, around));
  }
}

/** The time that stands at an agent: since when it waits for you, else how long it has worked. */
export function agentTime(agent: TeamHelper, now: number): string {
  if (agent.needs !== undefined && agent.end === undefined) return teamClock(now - agent.needs.at);
  if (!hasBegun(agent) || agentStateOf(agent) === "waiting") return "";
  return teamClock(timeOfHelper(agent, now));
}

// ---- Counting

type Counts = {
  -readonly [Key in keyof Omit<JobNumbers, "asked" | "atOnce" | "whyFewer" | "again">]: number;
};
const FIELDS = {
  "needs you": "needsYou",
  failed: "failed",
  working: "working",
  stopping: "stopping",
  waiting: "waiting",
  done: "done",
  stopped: "stopped",
} as const satisfies Record<AgentState, keyof Counts>;

export function numbersFor(
  agents: Iterable<TeamHelper>,
  around: Pick<Around, "states"> = {},
): JobNumbers {
  const count: Counts = {
    all: 0,
    needsYou: 0,
    failed: 0,
    working: 0,
    stopping: 0,
    waiting: 0,
    done: 0,
    stopped: 0,
  };
  for (const agent of agents) {
    count.all += 1;
    count[FIELDS[stateIn(agent, around)]] += 1;
  }
  return count;
}

/** `1 needs you · 3 failed · 31 working · 78 waiting · 187 of 300 done`: only what there is, whoever needs you first. */
export function countPieces(numbers: JobNumbers): Row {
  const { all, needsYou, failed, stopping, waiting, done, stopped, again = 0 } = numbers;
  // Whoever does a finished part once more is at work, and the part stays done.
  const working = numbers.working + again;
  const say = (count: number, words: string, tone: Tone, bold = false): Row =>
    count === 0
      ? []
      : [{ text: `${plainNumber(count)} ${words}`, tone, ...(bold ? { bold: true } : {}) }];
  return joined([
    say(needsYou, needsYou === 1 ? "needs you" : "need you", "need", true),
    say(failed, "failed", "bad"),
    say(working, "working", "text"),
    say(stopping, "stopping", "text"),
    say(waiting, "waiting", "soft"),
    say(stopped, "stopped", "soft"),
    [{ text: `${plainNumber(done)} of ${plainNumber(all)} done`, tone: "soft" }],
  ]);
}

export function joined(parts: readonly Row[]): Row {
  return parts
    .filter((part) => part.length > 0)
    .flatMap((part, index) =>
      index === 0 ? part : [{ text: " · ", tone: "soft" as const }, ...part],
    );
}

// ---- Why they failed

export interface Reason {
  readonly says: string;
  readonly of: readonly TeamHelper[];
}

/** `agents` by why they ended, the most frequent reason first. */
export function byReason(agents: readonly TeamHelper[]): readonly Reason[] {
  const reasons = new Map<string, TeamHelper[]>();
  for (const agent of agents) {
    const says = reasonOf(agent);
    const of = reasons.get(says);
    if (of === undefined) reasons.set(says, [agent]);
    else of.push(agent);
  }
  return [...reasons].map(([says, of]) => ({ says, of })).sort((a, b) => b.of.length - a.of.length);
}

/** `Too much for this model to read (2), no answer from the model (1)`, the longest form first. */
export function reasonForms(reasons: readonly Reason[]): readonly string[] {
  const [first] = reasons;
  if (first === undefined) return [];
  if (reasons.length === 1) return [first.says];
  const say = (short: boolean): string =>
    reasons
      .map(({ says, of }, index) => {
        const words = short
          ? says
              .replace(/ for this model(?= to read)/u, "")
              .replace(/ from (?:the model|\S+)$/u, "")
          : says;
        return `${index === 0 ? words : small(words)} (${of.length})`;
      })
      .join(", ");
  return [
    say(false),
    say(true),
    `${first.says} (${first.of.length}) and ${countOf(reasons.length - 1, "other reason")}`,
    countOf(reasons.length, "reason"),
  ];
}

/** `Too much for this model to read · Police and Weather`, falling back cleanly to the reason when narrow. */
export function groupReasonForms(says: string, agents: readonly TeamHelper[]): readonly string[] {
  const names = agents.map(({ name }) => displayAgentName(name)).filter((name) => name !== "");
  if (names.length === 0) return [says];
  return [`${says} · ${namesOf(names, 3)}`, says];
}

// ---- The parts of a large swarm

/** From so many agents on a page shows its parts instead of each agent. */
export const LARGE_FROM = 25;
/** The part in which tasks stand that nobody has yet, when nothing says what they are about. */
export const NOT_BEGUN_YET = "still to come";

const sameNumbers = (numbers: JobNumbers, part: JobPart): JobNumbers => ({
  ...numbers,
  all: numbers.all - part.numbers.all,
});

/**
 * The parts of a large swarm, whose numbers always add up to those of the swarm; undefined when its agents are few, or when nothing tells
 * them apart. As they were told at the start, else by the teams, the kinds of agents or the folders their tasks name.
 */
const cachedParts = new WeakMap<Job, readonly JobPart[] | undefined>();

export function partsOf(job: Job): readonly JobPart[] | undefined {
  if (cachedParts.has(job)) return cachedParts.get(job);
  const found = computePartsOf(job);
  cachedParts.set(job, found);
  return found;
}

function computePartsOf(job: Job): readonly JobPart[] | undefined {
  if (job.kind !== "swarm" || job.numbers.all < LARGE_FROM) return undefined;
  let parts = job.parts ?? [];
  if (parts.length < 2) {
    const agents = [...job.agents()];
    const groups = workParts(agents);
    if (groups === undefined) return undefined;
    parts = groups.map(([name, of]) => ({ name, numbers: numbersFor(of), agents: () => of }));
  }
  const rest = parts.reduce(sameNumbers, job.numbers).all;
  const sorted = [...parts].sort(
    (a, b) =>
      Number(a.name === OTHERS) - Number(b.name === OTHERS) ||
      b.numbers.all - a.numbers.all ||
      a.name.localeCompare(b.name, "en", { numeric: true }),
  );
  return rest <= 0
    ? sorted
    : [
        ...sorted,
        { name: NOT_BEGUN_YET, numbers: { ...numbersFor([]), all: rest, waiting: rest } },
      ];
}
const OTHERS = "others";

/** A line as long as the part is large, with one scale for all: what is done, and what is still to come. */
export function partLine({ all, done }: JobNumbers, largest: number, room: number): Row {
  const long = Math.max(1, Math.round((all / Math.max(1, largest)) * room));
  // Never empty while there is something, never full before the end.
  const full =
    done >= all
      ? long
      : Math.min(Math.max(Math.round((done / all) * long), done > 0 ? 1 : 0), long - 1);
  return [
    ...(full > 0 ? [{ text: frameSigns("━".repeat(full)), tone: "soft" as const }] : []),
    ...(long > full ? [{ text: frameSigns("─".repeat(long - full)), tone: "rest" as const }] : []),
  ];
}

/** At the right of a part: the most urgent thing about it. */
export function partNow(
  numbers: JobNumbers,
): { readonly text: string; readonly tone: Tone } | undefined {
  const { needsYou, waiting, failed, stopped, again = 0 } = numbers;
  const working = numbers.working + again;
  const say = (count: number, words: string, tone: Tone) => ({
    text: `${plainNumber(count)} ${words}`,
    tone,
  });
  if (needsYou > 0) return say(needsYou, needsYou === 1 ? "needs you" : "need you", "need");
  if (working > 0) return say(working, "working", "text");
  if (waiting > 0) return say(waiting, "waiting", "soft");
  if (failed > 0) return say(failed, "failed", "bad");
  return stopped > 0 ? say(stopped, "stopped", "soft") : undefined;
}

// ---- What they said

const TALK: ReadonlySet<TeamMessage["kind"]> = new Set(["question", "answer", "said"]);
/** So far back one looks for the last word: a team that says more than this without a question in it does not talk. */
const LOOKED_BACK = 400;

/** The newest thing that the agents of `job` told each other, or you told one of them. */
export function lastTalk(
  board: TeamBoardModel,
  ids: Pick<ReadonlySet<string>, "has">,
): TeamMessage | undefined {
  const { kept } = board.feed;
  for (let index = kept.length - 1; index >= Math.max(0, kept.length - LOOKED_BACK); index -= 1) {
    const message = kept[index]!;
    if (TALK.has(message.kind) && (ids.has(message.from) || message.to.some((to) => ids.has(to))))
      return message;
  }
  return undefined;
}

/** `swarm “checkout”`, for a question about it. */
export const jobNamed = (job: Job): string =>
  `${job.kind === "swarm" ? "swarm" : jobKindWords(job)} “${job.name}”`;

/** `languages, release check and npm start`. */
export function namesOf(names: readonly string[], most = 4): string {
  const shown = names.length > most ? names.slice(0, most - 1) : names;
  const rest = names.length - shown.length;
  const all = rest > 0 ? [...shown, `${plainNumber(rest)} more`] : shown;
  return all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}
