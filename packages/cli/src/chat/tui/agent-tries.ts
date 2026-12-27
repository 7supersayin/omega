/**
 * The agents of a team as they count (pure): one for each part, whichever try it is of, and the one state each of them is in.
 * Whoever says how many work or are done takes it from here, so that all of them say the same.
 */
import {
  type HelperState,
  stateOf,
  type TeamBoardModel,
  type TeamGroup,
  type TeamHelper,
} from "./team-rows.js";

/** The seven states of an agent and of a step. Each is the word that stands on the screen. */
export type AgentState =
  "needs you" | "failed" | "working" | "stopping" | "waiting" | "done" | "stopped";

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

/** Newest handed first, without a copy: who leads a team stands before the team. */
export function* newestFirst(groups: readonly TeamGroup[]): Generator<TeamHelper> {
  for (let at = groups.length - 1; at >= 0; at -= 1) {
    const group = groups[at]!;
    if (group.before === undefined) yield* ofOneTry(group);
    else yield* ofAllTries(group);
  }
}

function* ofOneTry({ helpers, teams }: TeamGroup): Generator<TeamHelper> {
  if (teams.length > 0) yield* newestFirst(teams);
  for (let index = helpers.length - 1; index >= 0; index -= 1) yield* withTeams(helpers[index]!);
}

export function* withTeams(helper: TeamHelper): Generator<TeamHelper> {
  yield helper;
  if (helper.teams.length > 0) yield* newestFirst(helper.teams);
}

const hasResult = ({ end }: TeamHelper): boolean => end === "done" || end === "unconfirmed";

/** Those that do a part once more of which an earlier try has a result already. */
const again = new WeakSet<TeamHelper>();

/**
 * Whether `helper` is at a part that is done: the part counts as done, and who does it again is at work all the same. Who
 * needs you, or is being stopped, is never hidden behind a result of before.
 */
export function doesAgain(helper: TeamHelper): boolean {
  const { end, needs, stoppedBy } = helper;
  return end === undefined && needs === undefined && stoppedBy === undefined && again.has(helper);
}

/** Who has had one part, the newest try first. */
type OnePart = [TeamHelper, ...TeamHelper[]];
interface Known {
  readonly now: readonly TeamHelper[];
  readonly parts: OnePart[];
}
const partsKnown = new WeakMap<TeamGroup, Known>();

/**
 * One agent for each part: who has it now, else who has a result, whichever try it is of. A part that only an earlier try had
 * is not forgotten, so the whole never becomes less.
 */
function* ofAllTries(newest: TeamGroup): Generator<TeamHelper> {
  for (const part of partsIn(newest)) {
    const [now] = part;
    const before = part.length === 1 || hasResult(now) ? undefined : part.find(hasResult);
    if (before !== undefined && now.end === undefined) again.add(now);
    yield before === undefined || now.end === undefined ? now : before;
  }
}

/** Looked for again only when others are in the newest try: the earlier ones are over. */
function partsIn(newest: TeamGroup): readonly OnePart[] {
  const now = [...ofOneTry(newest)];
  const known = partsKnown.get(newest);
  if (known?.now.length === now.length && known.now.every((one, at) => one === now[at]))
    return known.parts;
  const parts = now.map((helper): OnePart => [helper]);
  for (let earlier = newest.before; earlier !== undefined; earlier = earlier.before)
    join(parts, [...ofOneTry(earlier)]);
  partsKnown.set(newest, { now, parts });
  return parts;
}

/** Puts everybody of an earlier try behind who has the same part now: by its id and its words, else by its id alone. */
function join(parts: OnePart[], earlier: readonly TeamHelper[]): void {
  const keysOf = ({ partId, memberId, task }: TeamHelper): readonly [string, string] => [
    `${partId ?? memberId}\n${task}`,
    partId ?? memberId,
  ];
  const free = new Map<string, number[]>();
  // From the end on, so that `pop` gives the first one.
  for (let at = parts.length - 1; at >= 0; at -= 1)
    for (const key of keysOf(parts[at]![0])) {
      const places = free.get(key);
      if (places === undefined) free.set(key, [at]);
      else places.push(at);
    }
  const taken = new Set<number>();
  const place = (key: string): number | undefined => {
    const places = free.get(key) ?? [];
    for (let at = places.pop(); at !== undefined; at = places.pop()) if (!taken.has(at)) return at;
    return undefined;
  };
  for (const helper of earlier) {
    const [same, samePart] = keysOf(helper);
    const at = place(same) ?? place(samePart);
    if (at === undefined) parts.push([helper]);
    else {
      taken.add(at);
      parts[at]!.push(helper);
    }
  }
}

/** Everybody on a board who has begun or has a place in line, one for each part: what an earlier try has done still counts. */
export function agentsOf(board: TeamBoardModel): Iterable<TeamHelper> {
  return newestFirst(board.roots);
}
