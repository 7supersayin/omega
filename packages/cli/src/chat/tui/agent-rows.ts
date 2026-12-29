/**
 * The rows directly below the message box: one for each swarm, workflow, plan, agent and command of the chat, then, as far as there is
 * room, the agents of them. Here is decided which rows stand there and which words are in them (pure); `rows-below.ts` knows when they come
 * and go, `components/AgentRows.tsx` draws them.
 *
 *   checkout             swarm of 5      4 working    make the checkout fast and safe           1 of 5 done
 *     security                           working      Reading src/checkout.js                        1m 08s
 *   npm start            command         running      localhost:3000                                    35m
 */
import { nameOnScreen, withoutPartHiddenFront } from "../terminal-text-sanitizer.js";
import {
  type AgentState,
  agentNow,
  agentStateOf,
  type Job,
  jobFar,
  jobKindWords,
  type JobPage,
  type JobPart,
  type JobsNow,
  jobStateWords,
  type JobStep,
  NAME_ROOM,
  NAME_ROOM_NARROW,
  type StateWords,
} from "./agent-groups.js";
import { FROM_COLUMNS, FROM_ROWS, insideMargins, withoutMark } from "./page.js";
import { cells, fit, type Row, type Tone } from "./team-cells.js";
import {
  countedTokens,
  longWaitOf,
  timeOfHelper,
  type TeamHelper,
  waitWords,
} from "./team-rows.js";
import type { At } from "./team-table.js";
import { countOf, plainNumber, teamClock } from "./team-words.js";

/** File stems that say nothing of what an agent is for. */
const NO_SUBJECT_RE =
  /^(?:app|config|constants|helpers?|index|init|lib|main|mod|page|readme|route|styles?|test|types?|utils?)$/iu;

/** Bare code filename pattern (`physics.js`, `src/vehicle-dynamics.ts`, `src/auth/index.ts`). */
const CODE_FILE_RE =
  /^(?:.*[\\/])?([\p{L}\p{N}_-]+)(?:\.(?:test|spec|d))?\.(?:[jt]sx?|mjs|cjs|py|rs|go|rb|css|scss|html|json|yaml|yml|md|sh|sql|java|cpp|c|h|swift|kt)$/iu;

/** Human role name for an agent: turns bare filenames like `physics.js` into `Physics`, leaves non-filenames as they are. */
const FILLER_PREFIX_RE =
  /^(?:(?:write|build|create|implement|add|make)\s+(?!and\b)(?:the\s+|a\s+|an\s+)?|the\s+)/iu;
const DANGLING_END_RE = /\s+(?:with|for|of|and|the|to)$/iu;

function shortenAgentName(name: string): string {
  const trimmed = name.trim();
  if (!CODE_FILE_RE.test(trimmed)) {
    if (!/[ -]/u.test(trimmed)) return name;
    let cleaned = trimmed;
    const stripped = cleaned.replace(FILLER_PREFIX_RE, "").trim();
    if (stripped.length >= 4 && stripped !== cleaned) cleaned = stripped;
    const trimmedEnd = cleaned.replace(DANGLING_END_RE, "").trim();
    if (trimmedEnd.length >= 4 && trimmedEnd !== cleaned) cleaned = trimmedEnd;
    if (cleaned !== trimmed || (/^[a-z]/u.test(cleaned) && /[A-Z]/u.test(cleaned))) {
      return `${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)}`;
    }
    return name;
  }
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
  if ((!/\p{L}{2}/u.test(words) || NO_SUBJECT_RE.test(words)) && parts.length > 1) {
    words = tidy(parts.at(-2)!);
  }
  if (!/\p{L}{2}/u.test(words) || NO_SUBJECT_RE.test(words)) return name;
  if (/^[A-Z0-9]{2,6}$/u.test(words)) return words;
  const lower = words.toLowerCase();
  return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
}

/**
 * Resolve human role names for sibling agents, preserving original names whenever shortening
 * two distinct names would collide (e.g. `Write tests` vs `Build tests`).
 */
export function humanAgentNames(names: readonly string[]): ReadonlyMap<string, string> {
  const rawByShort = new Map<string, Set<string>>();
  const shortened = new Map<string, string>();
  for (const name of names) {
    const short = shortenAgentName(name);
    shortened.set(name, short);
    const key = short.trim().toLowerCase();
    let originals = rawByShort.get(key);
    if (originals === undefined) {
      originals = new Set<string>();
      rawByShort.set(key, originals);
    }
    originals.add(name.trim().toLowerCase());
  }
  const resolved = new Map<string, string>();
  for (const name of names) {
    const short = shortened.get(name) ?? name;
    const originals = rawByShort.get(short.trim().toLowerCase());
    resolved.set(name, originals !== undefined && originals.size > 1 ? name.trim() : short);
  }
  return resolved;
}

export function humanAgentName(name: string, siblings?: readonly string[]): string {
  const short = shortenAgentName(name);
  if (siblings === undefined || siblings.length < 2) return short;
  const shortKey = short.trim().toLowerCase();
  const ownKey = name.trim().toLowerCase();
  for (const other of siblings) {
    if (other.trim().toLowerCase() === ownKey) continue;
    if (shortenAgentName(other).trim().toLowerCase() === shortKey) return name.trim();
  }
  return short;
}

/** Token usage of one agent when known (`14k`, `≥ 33k`), undefined before the first usage report. */
export function helperTokens(helper: TeamHelper): string | undefined {
  if (helper.tokens === undefined || helper.tokens.input + helper.tokens.output <= 0)
    return undefined;
  const cut = helper.end === "stopped" || helper.end === "no end";
  return countedTokens(helper.tokens, cut);
}

/** Elapsed working time of one agent when at least 1s has passed (`18s`, `1m 12s`). */
export function helperElapsed(helper: TeamHelper, now?: number): string | undefined {
  const at = helper.end === undefined ? now : (helper.endedAt ?? helper.heardAt);
  if (at === undefined) return undefined;
  const ms = timeOfHelper(helper, at);
  return ms >= 1_000 ? teamClock(ms) : undefined;
}

/** Maximum rows allowed below the box for a window of this height. */
export function rowsKept(rows: number, isOwnScreen: boolean): number {
  if (rows < FROM_ROWS.twoRows) return 0;
  // What the terminal itself scrolls has no room that can be kept.
  if (!isOwnScreen) return 1;
  if (rows >= FROM_ROWS.full) return 6;
  if (rows >= FROM_ROWS.airy) return 5;
  return rows >= FROM_ROWS.medium ? 3 : 1;
}

/** Exact rows these jobs need below the box (capped at `most`), so unused padding rows never float the composer. */
export function rowsWanted(jobs: readonly Job[], most: number): number {
  if (most <= 0 || jobs.length === 0) return 0;
  if (most === 1) return 1;
  const needed = jobs.reduce(
    (sum, job) =>
      sum +
      1 +
      (isAlone(job) || !goesOn(job)
        ? 0
        : (job.steps?.length ?? job.parts?.length ?? job.numbers.all)),
    0,
  );
  return Math.min(most, needed);
}

/** The list of all agents beside the chat, in a wide window. `isIn`: it is drawn; until then the rows name who works at every width. */
export const RIGHT_SIDE: {
  readonly columns: number;
  readonly rows: number;
  readonly isIn: boolean;
} = { columns: 200, rows: 30, isIn: false };

/** What Enter or a click on a row opens; `all`: every job of the chat, where not all of them have a row. */
export type RowOpens = JobPage | "all";

export interface AgentRow {
  /** The same for the same thing, however often the rows change. */
  readonly id: string;
  readonly opens: RowOpens;
  readonly name: string;
  /** An agent or a step below its job. */
  readonly isBelow: boolean;
  readonly needsYou: boolean;
  readonly kind?: string;
  readonly state?: StateWords;
  /** What it does now, the longest form first. */
  readonly does: readonly string[];
  /** The job itself, said quieter than what somebody does; where it has no room it goes whole. */
  readonly isAbout?: true;
  /** `1` of `1 of 5 done`. */
  readonly done?: string;
  readonly rest: string;
  readonly failed?: string;
}

/** An agent that has a row, and since when. */
export interface Held {
  readonly id: string;
  readonly since: number;
  /** When its end was seen. */
  readonly endedAt?: number;
}
export type HeldRows = ReadonlyMap<string, readonly Held[]>;
/** So long an agent that has ended says `done`, and no row stands for less. */
export const ROW_STAYS_MS = 1_000;

export interface RowsAsked {
  readonly jobs: JobsNow["jobs"];
  /** Rows that there are. */
  readonly most: number;
  readonly now: number;
  /** Whoever works stands in the list at the right. */
  readonly hasRightSide: boolean;
  /** The page that stands in the place of the chat. */
  readonly opened?: JobPage | undefined;
  /** Who had a row a moment ago. */
  readonly before?: HeldRows;
}

export interface RowsChosen {
  readonly rows: readonly AgentRow[];
  readonly held: HeldRows;
}

// ---- Which rows

const NOBODY: HeldRows = new Map();
/** The one that failed and has a row, among the places of {@link HeldRows}. */
const LOST = "failed";
const goesOn = ({ endedAt }: Job): boolean => endedAt === undefined;
/** A job of which nobody else has to be named: its own row says all. */
const isAlone = ({ kind }: Job): boolean => kind === "agent" || kind === "command";

/** Which jobs have a row when there are too few: who needs you, what goes on, then the newest that has ended. The order stays. */
function jobsShown(jobs: readonly Job[], room: number): ReadonlySet<Job> {
  const urgency = (job: Job): number => (job.numbers.needsYou > 0 ? 0 : goesOn(job) ? 1 : 2);
  const byUrgency = [...jobs].sort(
    (a, b) =>
      urgency(a) - urgency(b) || (urgency(a) === 2 ? (b.endedAt ?? 0) - (a.endedAt ?? 0) : 0),
  );
  return new Set(byUrgency.slice(0, room));
}

/** The rows that stand below the box now. */
export function chooseRows(asked: RowsAsked): RowsChosen {
  const { jobs, most, now, hasRightSide, opened, before = NOBODY } = asked;
  if (most <= 0 || jobs.length === 0) return { rows: [], held: NOBODY };
  if (most === 1) return { rows: [onlyRow(jobs, now, opened)], held: NOBODY };
  const hasAll = jobs.length <= most;
  const kept = hasAll ? undefined : jobsShown(jobs, most - 1);
  const shown = kept === undefined ? jobs : jobs.filter((job) => kept.has(job));
  let free = most - shown.length - (hasAll ? 0 : 1);

  const below = new Map<Job, AgentRow[]>(shown.map((job) => [job, []]));
  const held = new Map<string, readonly Held[]>();
  const add = (job: Job, row: AgentRow): void => {
    below.get(job)!.push(row);
    free -= 1;
  };
  // Who needs you, whatever is open.
  for (const job of shown) {
    if (isAlone(job) || job.numbers.needsYou + stepsIn(job, "needs you").length === 0) continue;
    for (const row of whoNeeds(job, now)) {
      if (free <= 0) break;
      add(job, row);
    }
  }
  const working = hasRightSide
    ? []
    : shown.filter((job) => goesOn(job) && !isAlone(job) && !isOpen(job, opened));
  // Then one that failed: the others stand on the page of the job. Where the parts have the rows its own row says how many.
  const lost =
    free <= 0
      ? undefined
      : working.find(
          (job) => job.steps === undefined && job.parts === undefined && job.numbers.failed > 0,
        );
  if (lost !== undefined) {
    const place = before.get(LOST)?.[0];
    const isFresh = place !== undefined && now - place.since < ROW_STAYS_MS;
    const last =
      (isFresh ? firstIs(lost, "failed", place.id) : undefined) ?? firstIs(lost, "failed");
    // It waits a moment when it would take the row of somebody who has just got it.
    const standing = [...before].flatMap(([job, places]) => (job === LOST ? [] : places));
    const isTooEarly =
      place === undefined &&
      standing.length >= free &&
      standing.every(({ id, since }) => id !== last?.id && now - since < ROW_STAYS_MS);
    if (last !== undefined && !(isTooEarly && standing.length > 0)) {
      held.set(LOST, [last.id === place?.id ? place : { id: last.id, since: now }]);
      add(lost, agentRow(lost, last, now));
    }
  }
  // Then who works, job by job.
  for (const job of working) {
    if (free <= 0) break;
    if (job.steps !== undefined)
      for (const row of stepsToSee(job, now).slice(0, free)) add(job, row);
    else if (job.parts !== undefined)
      for (const row of partsToSee(job).slice(0, free)) add(job, row);
    else {
      const { rows, places } = whoWorks(
        job,
        before.get(job.id) ?? [],
        free,
        now,
        held.get(LOST)?.[0]?.id,
      );
      held.set(job.id, places);
      for (const row of rows) add(job, row);
    }
  }
  const rows = shown.flatMap((job) => {
    const own = below.get(job)!;
    let disambiguated = own;
    if (own.length > 1) {
      const rawNames = own
        .map((row) => rawAgentNameByRow.get(row))
        .filter((name): name is string => name !== undefined);
      if (rawNames.length > 1) {
        const labels = humanAgentNames(rawNames);
        disambiguated = own.map((row) => {
          const raw = rawAgentNameByRow.get(row);
          if (raw === undefined) return row;
          const nextName = safe(labels.get(raw) ?? raw);
          return nextName === row.name ? row : { ...row, name: nextName };
        });
      }
    }
    return [jobRow(job, now, { opened, below: disambiguated }), ...disambiguated];
  });
  return { rows: hasAll ? rows : [...rows, moreRow(jobs.filter((job) => !kept!.has(job)))], held };
}

function isOpen(job: Job, page: JobPage | undefined): boolean {
  if (page === undefined) return false;
  const { open } = job;
  if ("task" in page || "task" in open)
    return "task" in page && "task" in open && page.task === open.task;
  return (
    page.board === open.board &&
    page.group === open.group &&
    (open.agent === undefined || page.agent === open.agent)
  );
}

const stepsIn = ({ steps = [] }: Job, state: AgentState): readonly JobStep[] =>
  steps.filter((step) => step.state === state);

/** The first of the agents in this state, or the one with this id; the list of all is not copied for it. */
function firstIs(job: Job, state: AgentState, id?: string): TeamHelper | undefined {
  for (const helper of job.agents())
    if ((id === undefined || helper.id === id) && agentStateOf(helper) === state) return helper;
  return undefined;
}

function* whoNeeds(job: Job, now: number): Generator<AgentRow> {
  const steps = stepsIn(job, "needs you");
  if (steps.length > 0) {
    for (const step of steps) yield stepRow(job, step, now);
    return;
  }
  for (const helper of job.agents())
    if (helper.needs !== undefined && helper.end === undefined) yield agentRow(job, helper, now);
}

/** The steps that run, then the next ones. */
const stepsToSee = (job: Job, now: number): readonly AgentRow[] =>
  [...stepsIn(job, "working"), ...stepsIn(job, "stopping"), ...stepsIn(job, "waiting")].map(
    (step) => stepRow(job, step, now),
  );

const partsToSee = (job: Job): readonly AgentRow[] =>
  (job.parts ?? []).filter(({ numbers }) => numbers.working > 0).map((part) => partRow(job, part));

/** Who has a row keeps it until the end, and a second longer; a place that is free goes to the one that began last, for it stays longest. */
function whoWorks(
  job: Job,
  before: readonly Held[],
  room: number,
  now: number,
  /** The one that failed and has its row already. */
  lost: string | undefined,
): { readonly rows: readonly AgentRow[]; readonly places: readonly Held[] } {
  const wanted = new Set(before.map(({ id }) => id));
  const known = new Map<string, TeamHelper>();
  const fresh: TeamHelper[] = [];
  for (const helper of job.agents()) {
    if (known.size === wanted.size && fresh.length >= room) break;
    if (wanted.has(helper.id)) known.set(helper.id, helper);
    else if (fresh.length < room && agentStateOf(helper) === "working") fresh.push(helper);
  }
  const places: Held[] = [];
  const rows: AgentRow[] = [];
  const take = (helper: TeamHelper, place: Held): void => {
    places.push(place);
    rows.push(agentRow(job, helper, now));
  };
  let spare = 0;
  /** Somebody new, as far as nobody who stands there has to go for it. */
  const next = (): void => {
    const helper = spare > 0 ? fresh.shift() : undefined;
    if (helper === undefined) return;
    spare -= 1;
    take(helper, { id: helper.id, since: now });
  };
  const endSeen = (helper: TeamHelper, { endedAt = now }: Held): number | undefined =>
    helper.end === undefined ? undefined : endedAt;
  /** Who needs you has a row above, one that failed goes to its own once it has stood for a second, one that has ended goes a second later. */
  const stays = (place: Held): boolean => {
    const helper = known.get(place.id);
    if (helper === undefined) return false;
    const state = agentStateOf(helper);
    const endedAt = endSeen(helper, place);
    return (
      state !== "needs you" &&
      (state !== "failed" || (place.id !== lost && now - place.since < ROW_STAYS_MS)) &&
      (endedAt === undefined || now - endedAt < ROW_STAYS_MS)
    );
  };
  const standing = before.filter(stays);
  spare = Math.max(0, room - standing.length);
  // With less room those go that have stood there longest.
  const goes = new Set(
    [...standing].sort((a, b) => a.since - b.since).slice(0, Math.max(0, standing.length - room)),
  );
  for (const place of before) {
    if (goes.has(place)) continue;
    const helper = known.get(place.id);
    if (helper === undefined || !standing.includes(place)) {
      next();
      continue;
    }
    const endedAt = endSeen(helper, place);
    take(helper, {
      id: place.id,
      since: place.since,
      ...(endedAt === undefined ? {} : { endedAt }),
    });
  }
  while (spare > 0 && fresh.length > 0) next();
  return { rows, places };
}

// ---- The words of a row

/** A name or a text of an agent, a file, a page or a program as it may stand here. */
const safe = (text: string): string => withoutMark(nameOnScreen(text.replace(/\s+/gu, " ").trim()));
const lower = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

/** `Reading src/text/de.json`, `Reading de.json`: a file loses its folders before anything else goes. */
export function withoutFolders(text: string): string {
  return text.replace(/(^|\s)(?!https?:)(?:[^\s/]*\/)+([^\s/]+)(?=\s|$)/gu, "$1$2");
}

function forms(...texts: readonly (string | undefined)[]): readonly string[] {
  const all = texts.flatMap((text) =>
    text === undefined || text === "" ? [] : [text, withoutFolders(text)],
  );
  return [...new Set(all)];
}

/** `german: Reading src/text/de.json`, then without the folders, then without the name. */
function whoDoes(who: string, does: string): readonly string[] {
  if (who === "") return forms(does);
  const long = `${who}: ${does}`;
  return [...new Set([long, withoutFolders(long), withoutFolders(does)])];
}

interface Beside {
  readonly opened: JobPage | undefined;
  readonly below: readonly AgentRow[];
}

function jobRow(job: Job, now: number, { opened, below }: Beside): AgentRow {
  const needsYouBelow = below.some(({ needsYou }) => needsYou);
  const state = jobStateWords(job, needsYouBelow);
  const isHere = isOpen(job, opened);
  const { done, rest, failed } = jobFar(job, now);
  const base = {
    id: job.id,
    opens: job.open,
    name: nameOf(job),
    isBelow: false,
    needsYou: job.numbers.needsYou > 0 || stepsIn(job, "needs you").length > 0,
    kind: jobKindWords(job),
    state,
    // The page above says who does what, so here is said what it is all for.
    ...doesOf(job, now, below.length > 0, isHere && job.kind === "swarm"),
  };
  if (isHere) return { ...base, rest: YOU_ARE_HERE };
  return {
    ...base,
    ...(done === undefined ? {} : { done }),
    // Of what runs for an hour nobody wants the seconds.
    rest: job.kind === "command" ? rest.replace(/m \d+s$/u, "m") : rest,
    ...(failed === undefined ? {} : { failed }),
  };
}

export const YOU_ARE_HERE = "you are here";
/** A line with `;` or `|` in it runs in a shell of its own; the person typed only the line. */
const nameOf = ({ kind, name }: Job): string =>
  safe(
    kind === "command" ? withoutPartHiddenFront(name).replace(/^(?:ba|z|da)?sh -l?c /u, "") : name,
  );

/** What stands in the middle: why fewer work than you asked for, else who needs what, what is done now, or how it ended. */
function doesOf(
  job: Job,
  now: number,
  hasBelow: boolean,
  isHere: boolean,
): Pick<AgentRow, "does" | "isAbout"> {
  const { kind, numbers, about, outcome } = job;
  const { asked, all } = numbers;
  const isOver = !goesOn(job);
  const isSoft = (does: readonly string[]): Pick<AgentRow, "does" | "isAbout"> => ({
    does,
    isAbout: true,
  });
  if (!isOver && asked !== undefined && asked > all)
    return {
      does: [
        `You asked for ${plainNumber(asked)}, the job has ${countOf(all, "part")}`,
        `asked ${plainNumber(asked)}, has ${countOf(all, "part")}`,
      ],
    };
  if (isOver && kind !== "command") return { does: endedAs(job) };
  if (kind === "command")
    return { does: forms(safe((isOver ? outcome?.says : job.now?.does) ?? "")) };
  if (!hasBelow && numbers.needsYou > 0) {
    const helper = firstIs(job, "needs you");
    if (helper !== undefined)
      return {
        does: needsWords(
          kind === "agent" ? "" : safe(humanAgentName(helper.name)),
          safe(agentNow(helper) ?? ""),
        ),
      };
  }
  if (kind === "agent") {
    const [only] = job.agents();
    return { does: only === undefined ? [] : agentDoes(only, now) };
  }
  const again = job.isSecondTry === true ? "second try" : "";
  const step =
    hasBelow || isHere || job.now === undefined
      ? undefined
      : whoDoes(safe(humanAgentName(job.now.who)), safe(job.now.does));
  if (again !== "")
    return { does: [...(step ?? [safe(about)]).map((words) => `${again}, ${words}`), again] };
  if (step !== undefined) return { does: step };
  // A job in few words is its own name; avoid repeating the name prefix when child rows stand below.
  const aboutClean = safe(about);
  const nameLower = safe(job.name).toLowerCase();
  const aboutLower = aboutClean.toLowerCase();
  const isSaid =
    aboutLower === nameLower ||
    (hasBelow && nameLower.length > 0 && aboutLower.startsWith(nameLower));
  return isSoft(aboutClean === "" || isSaid ? [] : [aboutClean]);
}

/** `security: Wants to open example.com/price-rules`, `security wants to open a page`. */
function needsWords(who: string, what: string): readonly string[] {
  const page = /^Wants to open /u.test(what);
  if (who === "") return forms(what);
  return [`${who}: ${what}`, ...(page ? [`${who} wants to open a page`] : []), who];
}

function endedAs({ kind, numbers, outcome }: Job): readonly string[] {
  if (outcome === undefined) return [];
  const [who, says] = [safe(humanAgentName(outcome.who)), safe(outcome.says)];
  // Its name stands in front already, and that it failed beside it.
  if (kind === "agent") return forms(says);
  if (numbers.failed > 0)
    return [`${who} failed: ${says}`, `${who} failed: ${lower(says)}`, `${who} failed`];
  // One reason for all of them, so nobody has to be named.
  if (numbers.stopped > 0) return forms(says);
  return forms(`${who}: ${says}`);
}

/** After this long without a sign from a working agent, say how long it has been quiet. */
const NO_WORD_MS = 180_000;

/** When the agent's current step or post-step wait began, for showing a live age in the right side. */
export function agentSince(helper: TeamHelper): number | undefined {
  if (helper.end !== undefined) return undefined;
  const last = helper.steps.at(-1);
  if (last !== undefined) return last.endedAt ?? last.at;
  return helper.asks?.at ?? helper.begunAt;
}

/** What an agent does, just did, waits for, found, or why it failed. Shared by the right side and rows below. */
export function agentDoes(helper: TeamHelper, now?: number): readonly string[] {
  const state = agentStateOf(helper);
  if (state === "failed" || state === "stopped")
    return forms(capital(safe(helper.reason ?? helper.sentence ?? "")));
  if (state === "done") {
    if (helper.changed.size === 1) {
      const [file] = helper.changed;
      return forms(safe(`Wrote ${withoutFolders(file!)}`));
    }
    if (helper.changed.size > 1) return [`Wrote ${plainNumber(helper.changed.size)} files`];
    return forms(safe(helper.sentence ?? ""));
  }
  const does = agentNow(helper);
  if (does !== undefined) return forms(safe(does));
  if (state === "waiting") return [helper.queued === true ? "For its turn" : "For its own agents"];
  if (now !== undefined) {
    const wait = longWaitOf(helper, now);
    if (wait !== undefined) return [capital(waitWords(wait))];
    const silent = now - (helper.asks?.at ?? helper.heardAt);
    if (silent >= NO_WORD_MS) return [`No word for ${teamClock(silent)}`];
  }
  // An open model request is actively thinking: never look stuck on a finished step from 40s ago.
  if (helper.asks?.is === "sent") return ["Thinking"];
  const last = helper.steps.at(-1);
  if (last !== undefined) {
    const { did, subject } = last.words;
    return forms(
      safe(`${capital(did)}${did === "searched" && subject !== "" ? " for" : ""} ${subject}`),
    );
  }
  const task =
    safe(helper.task)
      .split(/[.;!?](?:\s|$)/u, 1)[0]
      ?.trim() ?? "";
  const role = safe(humanAgentName(helper.name)).toLowerCase();
  if (
    task !== "" &&
    !/^(?:write|build|create|implement|add|make)\b/iu.test(task) &&
    (role.length < 3 || !task.toLowerCase().includes(role))
  ) {
    return forms(task);
  }
  return ["Starting"];
}
const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const rawAgentNameByRow = new WeakMap<AgentRow, string>();

function agentRow(job: Job, helper: TeamHelper, now: number): AgentRow {
  const is = agentStateOf(helper);
  const { open } = job;
  const row: AgentRow = {
    id: `${job.id}#${helper.id}`,
    opens: "task" in open ? open : { ...open, agent: helper.id },
    name: safe(humanAgentName(helper.name)),
    isBelow: true,
    needsYou: is === "needs you",
    state: { is, words: is },
    does: agentDoes(helper, now),
    rest: teamClock(
      is === "needs you" ? now - (helper.needs?.at ?? now) : timeOfHelper(helper, now),
    ),
  };
  rawAgentNameByRow.set(row, helper.name);
  return row;
}

function stepRow(job: Job, step: JobStep, now: number): AgentRow {
  const { id, name, state, now: does, since, endedAt, agent } = step;
  const { open } = job;
  return {
    id: `${job.id}#step ${id}`,
    opens: "task" in open || agent === undefined ? open : { ...open, agent },
    name: safe(name),
    isBelow: true,
    needsYou: state === "needs you",
    state: { is: state, words: state },
    does:
      state === "needs you"
        ? forms(safe(does ?? "Needs your yes before it goes on"), "Needs your yes")
        : forms(safe(does ?? "")),
    rest: since === undefined || state === "waiting" ? "" : teamClock((endedAt ?? now) - since),
  };
}

function partRow(job: Job, { name, numbers }: JobPart): AgentRow {
  return {
    id: `${job.id}#part ${name}`,
    opens: job.open,
    name: safe(name),
    isBelow: true,
    needsYou: false,
    state: { is: "working", words: `${plainNumber(numbers.working)} working` },
    does: [`${plainNumber(numbers.done)} of ${plainNumber(numbers.all)} done`],
    rest: "",
  };
}

/** `and 2 more`, with their names as far as they have room. */
function moreRow(others: readonly Job[]): AgentRow {
  const names = others.map(nameOf);
  return {
    id: "more",
    opens: "all",
    name: `and ${plainNumber(others.length)} more`,
    isBelow: false,
    needsYou: others.some(({ numbers }) => numbers.needsYou > 0),
    does: names.map((_, at) => names.slice(0, names.length - at).join(", ")),
    rest: "",
  };
}

/** Where there is one row for everything: the most urgent job, and how many there are besides. */
function onlyRow(jobs: readonly Job[], now: number, opened: JobPage | undefined): AgentRow {
  const [first] = jobsShown(jobs, 1);
  const row = jobRow(first!, now, { opened, below: [] });
  if (jobs.length === 1) return row;
  const { done: _done, failed: _failed, ...rest } = row;
  return { ...rest, id: "more", opens: "all", rest: `and ${plainNumber(jobs.length - 1)} more` };
}

// ---- Where the words stand

interface Columns {
  readonly name: number;
  readonly kind: number | undefined;
  readonly state: number;
  readonly does: number;
}
function columnsIn(columns: number, longest: number): Columns {
  if (columns >= FROM_COLUMNS.wide) return { name: NAME_ROOM, kind: 21, state: 37, does: 50 };
  // `Make the checkout` has no room in the usual column, and `Make` says nothing: then all rows of the picture stand further to the right.
  if (longest > NAME_ROOM_NARROW && columns >= NAMES_FROM)
    return { name: NAME_ROOM, kind: undefined, state: 21, does: 33 };
  return { name: NAME_ROOM_NARROW, kind: undefined, state: 17, does: 29 };
}
/** Below this the state and the numbers need the room more than a name. */
const NAMES_FROM = 60;
const BELOW_BY = 2;
/** Between what it does and how far it is. */
const APART = 2;

const STATE_TONES: Readonly<Record<AgentState, Tone>> = {
  "needs you": "need",
  failed: "bad",
  done: "good",
  working: "text",
  stopping: "text",
  waiting: "soft",
  stopped: "soft",
};

/** The first form that has room; else the shortest without its last words. No word is cut, except one that has no room alone. */
export function inRoom(texts: readonly string[], room: number): string {
  if (room <= 0) return "";
  const whole = texts.find((text) => cells(text) <= room);
  if (whole !== undefined) return whole;
  const words = (texts.at(-1) ?? "").split(" ");
  while (words.length > 0 && cells(words.join(" ")) > room) words.pop();
  const kept = words.join(" ");
  // A sentence ends better at its comma than in the middle of what follows it.
  const comma = kept.search(/[,;.](?=\s[^,;.]*$)/u);
  return (comma > kept.length / 3 ? kept.slice(0, comma) : kept)
    .replace(LOOSE_END, "")
    .replace(/[,:;·]$/u, "");
}
/** What stands before a word that went. */
const LOOSE_END =
  /(?:\s(?:a|an|and|are|as|at|be|by|for|from|has|have|in|into|is|of|on|or|that|the|to|was|were|which|with))+$/iu;

/** Of the job itself less than this says nothing. */
const LEAST_ABOUT = 16;
function doesInRoom({ does, isAbout }: AgentRow, room: number): string {
  const text = inRoom(does, room);
  // "Searching" alone, without what, says nothing.
  if (!text.includes(" ") && !does.includes(text)) return "";
  return isAbout === true && text !== does[0] && text.length < LEAST_ABOUT ? "" : text;
}

/** The longest name of a job in this picture. */
export const longestName = (rows: readonly AgentRow[]): number =>
  rows.reduce((most, { name, isBelow }) => (isBelow ? most : Math.max(most, cells(name))), 0);

/** One row laid out for a window of so many columns, without the sign before it. `longest`: {@link longestName} of the picture. */
export function rowPieces(row: AgentRow, columns: number, longest = 0): readonly At[] {
  const room = insideMargins(columns);
  const at = columnsIn(columns, longest);
  const indent = row.isBelow ? BELOW_BY : 0;
  const isMore = row.state === undefined;
  const name = fit(inRoom([row.name], at.name - indent) || row.name, at.name - indent);
  const far = [
    row.done === undefined ? "" : `${row.done} `,
    row.rest,
    row.failed === undefined ? "" : `, ${row.failed}`,
  ];
  // The state never gives way: where there is no room for both, how far it is goes.
  const farAt = room - cells(far.join(""));
  const stateEnds = at.state + cells(row.state?.words ?? "");
  const hasFar = far.join("") !== "" && farAt >= stateEnds + APART;
  const does = doesInRoom(row, (hasFar ? farAt - APART : room) - at.does);
  return [
    { at: indent, text: name, tone: isMore ? "text" : "title", bold: !isMore },
    ...(at.kind === undefined || row.kind === undefined
      ? []
      : [{ at: at.kind, text: row.kind, tone: "soft" as const }]),
    ...(row.state === undefined
      ? []
      : [
          {
            at: at.state,
            text: row.state.words,
            tone: STATE_TONES[row.state.is],
            bold: row.state.is === "needs you",
          },
        ]),
    { at: at.does, text: does, tone: row.isAbout === true || isMore ? "soft" : "text" },
    ...(hasFar ? farPieces(row, farAt) : []),
  ];
}

function farPieces({ done, rest, failed }: AgentRow, from: number): readonly At[] {
  const first = done === undefined ? 0 : cells(done) + 1;
  const last = first + cells(rest);
  return [
    ...(done === undefined ? [] : [{ at: from, text: done, tone: "text" as const }]),
    {
      at: from + first,
      text: rest,
      tone: rest === YOU_ARE_HERE ? ("title" as const) : ("soft" as const),
    },
    ...(failed === undefined
      ? []
      : [
          { at: from + last, text: ",", tone: "soft" as const },
          { at: from + last + 2, text: failed, tone: "bad" as const },
        ]),
  ];
}

/** The pieces as one row. None of them has to be cut: each was made for its room. */
export function laidRow(pieces: readonly At[]): Row {
  const row: { text: string; tone?: Tone; bold?: boolean }[] = [];
  let used = 0;
  for (const { at, text, tone, bold } of pieces) {
    if (text === "") continue;
    if (at > used) row.push({ text: " ".repeat(at - used) });
    row.push({ text, ...(tone === undefined ? {} : { tone }), ...(bold === true ? { bold } : {}) });
    used = Math.max(used, at) + cells(text);
  }
  return row;
}

// ---- What the message box and the live row say

/** At the right end of the box. */
export function boxSays(rows: readonly AgentRow[], hasRightSide = false): string {
  const needs = whoNeedsYou(rows);
  return needs === undefined
    ? hasRightSide
      ? "Down: agents"
      : "Down: open one"
    : `${needs.name} needs you · Down`;
}

/** The agent before its job: the row that Down marks. */
export function whoNeedsYou(rows: readonly AgentRow[]): AgentRow | undefined {
  return (
    rows.find(({ needsYou, isBelow }) => needsYou && isBelow) ??
    rows.find(({ needsYou }) => needsYou)
  );
}

/** In place of the words that stand in an empty box. */
export function boxSaysOfMarked(row: AgentRow): string {
  const does = row.opens === "all" ? "Enter shows all" : `Enter opens ${row.name}`;
  return `${does} · Esc: back to writing`;
}

/** The live row while agents of the message work. The side panel or rows below carry the name and counts. */
export function liveWords(
  jobs: readonly Job[],
  _now: number,
  _columns = Infinity,
): string | undefined {
  const isAtWork = ({ numbers }: Job): boolean =>
    numbers.needsYou + numbers.working + numbers.stopping > 0;
  const active = jobs.filter((job) => goesOn(job) && isAtWork(job));
  if (active.length === 0) {
    const waiting = jobs.reduce((sum, { numbers }) => sum + numbers.waiting, 0);
    return waiting === 0
      ? undefined
      : `${countOf(waiting, "agent")} ${waiting === 1 ? "waits for its" : "wait for their"} turn`;
  }
  if (active.length === 1 && active[0]!.kind === "agent") {
    return `${safe(humanAgentName(active[0]!.name))} is working`;
  }
  return "Waiting for the agents";
}
