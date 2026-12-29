/**
 * The workflows, plans and scripts of a team board as jobs. They take their agents and their numbers from the board as every
 * other job does (`agent-groups.ts`); only the steps, and a question that no agent asks, come from what was told.
 */
import {
  agentNow,
  factsOf,
  type Job,
  type JobNumbers,
  type JobStep,
  laterIn,
  PARTS_FROM,
  partsOf,
} from "./agent-groups.js";
import { type AgentState, agentStateOf, newestFirst } from "./agent-tries.js";
import { PLAN_RUN } from "../../society/member-watch.js";
import { agentOfStep, type BoardJob, type BoardStep, stepNow } from "./board-jobs.js";
import type { TeamBoardModel, TeamGroup, TeamHelper } from "./team-rows.js";

/** What a step says while it waits for your answer. */
export const NEEDS_YOUR_YES = "Needs your yes before it goes on";

const hasOpen = (agents: Iterable<TeamHelper>): boolean => {
  for (const { end } of agents) if (end === undefined) return true;
  return false;
};
const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const isOver = (is: AgentState): boolean => is === "done" || is === "failed" || is === "stopped";

/**
 * `groups`: its teams and its agents of the background, as they stand right below Omega on the board. `seen`: the runs whose
 * tasks to come are counted already.
 */
export function toldJob(
  board: TeamBoardModel,
  job: BoardJob,
  groups: readonly TeamGroup[],
  seen: Set<string>,
): Job {
  const steps = [...job.steps.values()];
  const teams = new Map<BoardStep, TeamGroup[]>();
  for (const group of groups) {
    const step = job.steps.get(board.jobs.stepOfTeam(board.wayOf(group)) ?? "");
    if (step !== undefined) teams.set(step, [...(teams.get(step) ?? []), group]);
  }
  const ofTeams = (step: BoardStep): TeamHelper[] => [...newestFirst(teams.get(step) ?? [])];
  const later = laterIn(board, groups, seen);
  const agents = function* (): Generator<TeamHelper> {
    yield* newestFirst(groups);
    yield* later.named;
  };
  const shown = steps.map((step) => ({
    step,
    drawn: stepOf(step, ofTeams(step), job.isStopping === true),
  }));
  const open = shown.filter(({ drawn }) => !isOver(drawn.state));
  const {
    numbers: counted,
    now,
    outcome: lastWords,
    endedAt: lastAgent,
    ...facts
  } = factsOf(agents(), {
    toBegin: later.unnamed,
    // Nobody begins anything of it any more.
    isLeft: board.endedAt !== undefined || job.end !== undefined,
    isOver: groups.every((group) => board.isOver(group)),
  });
  // Its agents go on after its end, or after the answer: then so does the job. Also those that do a finished part once more.
  const hasOpenAgent = counted.waiting > 0 || hasOpen(newestFirst(groups));
  const lastEnd = Math.max(job.startedAt, ...steps.map(({ endedAt = 0 }) => endedAt));
  const endedAt = hasOpenAgent
    ? undefined
    : (job.end?.at ??
      (job.isTold ? undefined : lastAgent) ??
      (job.what === "plan" && open.length === 0 && steps.length > 0 ? lastEnd : undefined));
  // A question that no agent asks, and the agents that will come for a step.
  const questions = shown.filter(
    ({ step, drawn }) =>
      step.asks !== undefined && drawn.agent === undefined && drawn.state === "needs you",
  ).length;
  // A step of Omega itself that failed: no agent says so.
  const lost = shown.filter(
    ({ drawn }) => drawn.state === "failed" && drawn.agent === undefined,
  ).length;
  const toCome = steps.filter(
    (step) => step.byAgent && stepNow(step) === "waiting" && step.helpers.length === 0,
  ).length;
  const never =
    endedAt === undefined
      ? 0
      : steps.filter(
          (step) =>
            step.byAgent && step.is === "stopped" && step.helpers.length + step.teams.size === 0,
        ).length;
  const numbers: JobNumbers = {
    ...counted,
    all: counted.all + questions + toCome + never + lost,
    failed: counted.failed + lost,
    needsYou: counted.needsYou + questions,
    waiting: counted.waiting + toCome,
    stopped: counted.stopped + never,
  };
  const parts =
    counted.all >= PARTS_FROM ? partsOf(board, job.id, agents, endedAt !== undefined) : undefined;
  // As for every other job: a team of it that tries again makes it a second try.
  const tryNumber = Math.max(
    job.tryNumber,
    ...groups.filter(({ runId }) => runId !== PLAN_RUN).map(({ attempt }) => attempt),
  );
  const stands = nowOf(shown, now);
  const outcome =
    endedAt === undefined
      ? undefined
      : (outcomeOf(
          job,
          shown.map(({ drawn }) => drawn),
        ) ?? lastWords);
  return {
    id: `${board.startedAt}/${job.id}`,
    kind: job.what,
    name: job.name,
    about: job.about,
    startedAt: job.startedAt,
    numbers: job.isStopping === true && endedAt === undefined ? stopping(numbers) : numbers,
    ...facts,
    ...(endedAt === undefined ? { goesOn: true as const } : { endedAt }),
    ...(stands === undefined || endedAt !== undefined ? {} : { now: stands }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(steps.length === 0 ? {} : { steps: shown.map(({ drawn }) => drawn) }),
    ...(parts === undefined ? {} : { parts }),
    tryNumber,
    ...(tryNumber > 1 ? { isSecondTry: true as const } : {}),
    agents,
    open: { board: board.startedAt, group: job.id },
  };
}

/** You have asked to stop it: whoever still works is being stopped. A part that has a result stays done. */
const stopping = ({ again: _again, ...numbers }: JobNumbers): JobNumbers => ({
  ...numbers,
  working: 0,
  needsYou: 0,
  stopping: numbers.stopping + numbers.working + numbers.needsYou,
});

function stepOf(step: BoardStep, ofTeams: readonly TeamHelper[], isAsked: boolean): JobStep {
  const { id, name, asks, since, endedAt } = step;
  const own = [...step.helpers, ...ofTeams];
  const told = stepNow(step, ofTeams);
  const isStopping =
    told === "working" &&
    own.length > 0 &&
    own.every((one) => one.end !== undefined || agentStateOf(one) === "stopping");
  const goesOn = told === "working" || told === "needs you";
  const state: AgentState = isStopping || (isAsked && goesOn) ? "stopping" : told;
  const begun = own.flatMap(({ begunAt }) => (begunAt === undefined ? [] : [begunAt]));
  const busy =
    own.find((one) => one.needs !== undefined && one.end === undefined) ??
    own.find((one) => agentNow(one) !== undefined);
  const now =
    state === "needs you" && asks !== undefined
      ? asks.text
      : busy === undefined
        ? undefined
        : agentNow(busy);
  const last = own.filter((one) => one.end !== undefined).at(-1);
  const says = step.found ?? (state === "failed" ? last?.reason : last?.sentence);
  const from =
    asks?.at ?? busy?.needs?.at ?? since ?? (begun.length === 0 ? undefined : Math.min(...begun));
  const until = endedAt ?? last?.endedAt;
  const agent = agentOfStep(own);
  return {
    id,
    name,
    state,
    ...(now === undefined || isOver(state) ? {} : { now }),
    ...(from === undefined ? {} : { since: from }),
    ...(isOver(state) && until !== undefined ? { endedAt: until } : {}),
    ...(isOver(state) && says !== undefined && says !== "" ? { found: capital(says) } : {}),
    ...(agent === undefined ? {} : { agent }),
    // A page shows both whole: what it asks, and how to answer it.
    ...(asks === undefined
      ? {}
      : { found: asks.command, asks: { text: asks.text, command: asks.command } }),
  };
}

type Shown = readonly { readonly step: BoardStep; readonly drawn: JobStep }[];

/** The step that needs you, else the newest that an agent takes, in the name of its step. */
function nowOf(shown: Shown, now: Job["now"]): Job["now"] {
  const asks = shown.find(({ drawn }) => drawn.state === "needs you");
  if (asks?.drawn.now !== undefined)
    return {
      who: asks.drawn.name,
      does: asks.drawn.asks === undefined ? asks.drawn.now : NEEDS_YOUR_YES,
    };
  const busy = shown.filter(({ drawn }) => drawn.now !== undefined).at(-1);
  return busy === undefined ? now : { who: busy.drawn.name, does: busy.drawn.now! };
}

/** After the end: a step that failed first, else why the job ended, else what came out of the last step. */
function outcomeOf(job: BoardJob, steps: readonly JobStep[]): Job["outcome"] {
  const failed = steps.find(({ state, found }) => state === "failed" && found !== undefined);
  if (failed !== undefined) return { who: failed.name, says: failed.found! };
  if (job.end !== undefined && job.end.how !== "done" && job.end.text !== "")
    return { who: job.name, says: capital(job.end.text) };
  const last = steps
    .filter(
      ({ state, found }) =>
        state === "done" && found !== undefined && found !== "Not needed this time",
    )
    .at(-1);
  return last === undefined ? undefined : { who: last.name, says: last.found! };
}
