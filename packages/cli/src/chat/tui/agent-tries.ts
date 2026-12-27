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

/** Whether `helper` is at a part that is done: the part counts as done, and who does it again is at work all the same. */
export function doesAgain(helper: TeamHelper): boolean {
  return helper.end === undefined && again.has(helper);
}

/**
 * One agent for each part: who has it now, else who has a result, whichever try it is of. A part that only an earlier try had
 * is not forgotten, so the whole never becomes less.
 */
function ofAllTries(newest: TeamGroup): readonly TeamHelper[] {
  const shown = [...ofOneTry(newest)];
  for (let earlier = newest.before; earlier !== undefined; earlier = earlier.before) {
    const free = new Map<string, number[]>();
    const keysOf = ({ partId, memberId, task }: TeamHelper): readonly string[] => [
      `${partId ?? memberId}\n${task}`,
      partId ?? memberId,
    ];
    // From the end on, so that `pop` gives the first one.
    for (let at = shown.length - 1; at >= 0; at -= 1)
      for (const key of keysOf(shown[at]!)) {
        const places = free.get(key);
        if (places === undefined) free.set(key, [at]);
        else places.push(at);
      }
    const taken = new Set<number>();
    const place = (key: string): number | undefined => {
      const places = free.get(key) ?? [];
      for (let at = places.pop(); at !== undefined; at = places.pop())
        if (!taken.has(at)) return at;
      return undefined;
    };
    for (const helper of [...ofOneTry(earlier)]) {
      const [same, samePart] = keysOf(helper);
      const at = place(same!) ?? place(samePart!);
      if (at === undefined) shown.push(helper);
      else {
        taken.add(at);
        const now = shown[at]!;
        if (!hasResult(helper) || hasResult(now)) continue;
        if (now.end === undefined) again.add(now);
        else shown[at] = helper;
      }
    }
  }
  return shown;
}

/** Everybody on a board who has begun or has a place in line, one for each part: what an earlier try has done still counts. */
export function agentsOf(board: TeamBoardModel): Iterable<TeamHelper> {
  return newestFirst(board.roots);
}
