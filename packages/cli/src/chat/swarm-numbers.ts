/**
 * The numbers of a team, for everybody who speaks of it: the rows on the screen, the answer of a tool to the model, the line
 * under an answer, the question before many of them start. All of them come from the rows of one board (`tui/team-rows.ts`),
 * so none can say another number than the next one.
 *
 * A number of agents is how many agents worked. What was asked for, what is allowed and what a budget would pay is none.
 */
import type { JsonObject } from "@omega/core";
import type { AgentsWished } from "./agents-wished.js";
import { agentsOf, agentStateOf, doesAgain } from "./tui/agent-tries.js";
import type { TeamBoardModel } from "./tui/team-rows.js";
import { AGENT, countOf, money, plainNumber } from "./tui/team-words.js";

export interface SwarmNumbers {
  /** How many the person asked for, when they named a number. */
  readonly wished?: AgentsWished | undefined;
  /** Agents that have begun, those of an earlier try too. */
  readonly agents: number;
  readonly atWork: number;
  /** The most that worked at the same time up to now. */
  readonly mostAtOnce: number;
  /** How many may work at the same time, when that is known. */
  readonly allowedAtOnce?: number;
  /** The tasks into which the work was split, also those that nobody has yet. */
  readonly tasks: number;
  readonly done: number;
  /** Ended, and say themselves that they could not do all of it. */
  readonly couldNot: number;
  /** Failed, were stopped, or never reported an end. */
  readonly noResult: number;
  readonly waitingForYou: number;
  /** Tasks that nobody has begun, while somebody still may. */
  readonly toCome: number;
  /** Tasks that nobody has begun and nobody will. */
  readonly notBegun: number;
  readonly isStopped: boolean;
  /** The message is not answered yet: more agents can come. */
  readonly goesOn: boolean;
  /** The person said no to agents, or to more of them. */
  readonly saidNo: boolean;
  /** The person let only the first ones start, of so many. */
  readonly firstOf?: number;
  /** Omega has made a plan: some of its tasks can be Omega's own, and those are not counted here. */
  readonly isPlan: boolean;
  readonly tokens?: number;
  /** What it cost, Omega's own requests too; absent when a price is not known. */
  readonly usd?: number;
  readonly planPays: boolean;
}

/** A message whose person asked for agents and none began. */
export const NOBODY: SwarmNumbers = {
  agents: 0,
  atWork: 0,
  mostAtOnce: 0,
  tasks: 0,
  done: 0,
  couldNot: 0,
  noResult: 0,
  waitingForYou: 0,
  toCome: 0,
  notBegun: 0,
  isStopped: false,
  goesOn: false,
  saidNo: false,
  isPlan: false,
  planPays: false,
};

/** Counted once for each state of a board, however many places ask for it. */
const counted = new WeakMap<
  TeamBoardModel,
  { readonly version: number; readonly numbers: SwarmNumbers }
>();

export function numbersOf(board: TeamBoardModel): SwarmNumbers {
  const known = counted.get(board);
  if (known !== undefined && known.version === board.version) return known.numbers;
  const numbers = count(board);
  counted.set(board, { version: board.version, numbers });
  return numbers;
}

function count(board: TeamBoardModel): SwarmNumbers {
  // One for each part, whichever try it is of: what the first try has done still counts in a second one.
  const agents = [...agentsOf(board)];
  const counts = board.counts(agents);
  const begun = new Set<string>();
  for (const { team, memberId, end, queued } of board.helpers.values())
    if (queued !== true && end !== "not begun") begun.add(`${team.id} ${memberId}`);
  const isOver = board.endedAt !== undefined;
  const queued = agents.filter((one) => one.queued === true).length;
  const { tokens, atOnce, wished } = board;
  return {
    ...(wished === undefined ? {} : { wished }),
    agents: begun.size,
    atWork: agents.filter((one) => agentStateOf(one) === "working").length,
    mostAtOnce: board.mostAtOnce,
    ...(atOnce === undefined ? {} : { allowedAtOnce: atOnce }),
    tasks: counts.all + board.toBegin,
    done: counts.done + agents.filter(doesAgain).length,
    couldNot: counts.couldNot,
    noResult: counts.failed + counts.stopped,
    waitingForYou: counts.needsYou,
    toCome: isOver ? 0 : board.toBegin + queued,
    notBegun: counts.notBegun + (isOver ? board.toBegin : 0),
    ...(board.firstOf === undefined ? {} : { firstOf: board.firstOf }),
    isPlan: board.hasPlan,
    isStopped: board.over?.how === "stopped by you",
    goesOn: board.over === undefined,
    saidNo: board.saidNo,
    ...(tokens === undefined ? {} : { tokens: tokens.input + tokens.output }),
    ...(tokens?.usd === undefined ? {} : { usd: tokens.usd }),
    planPays: board.planPays,
  };
}

/** `at most 32 at the same time`; nothing of a single one. */
export function paceWords({
  agents,
  mostAtOnce,
}: Pick<SwarmNumbers, "agents" | "mostAtOnce">): string | undefined {
  if (agents < 2) return undefined;
  if (mostAtOnce >= agents) return "all at the same time";
  return mostAtOnce < 2
    ? "one after the other"
    : `at most ${plainNumber(mostAtOnce)} at the same time`;
}

/** What really ran, in words that a person may read as they are. */
export function swarmSentence(numbers: SwarmNumbers): string {
  const { agents, atWork, tasks, done, couldNot, noResult, waitingForYou, toCome, notBegun } =
    numbers;
  if (agents === 0) return "No agent has worked on this.";
  const open = atWork + waitingForYou + toCome > 0;
  const parts = [
    ...(atWork === 0 ? [] : [`${plainNumber(atWork)} ${atWork === 1 ? "works" : "work"} now`]),
    ...(waitingForYou === 0
      ? []
      : [
          `${plainNumber(waitingForYou)} ${waitingForYou === 1 ? "waits" : "wait"} for your answer`,
        ]),
    ...(done === 0
      ? []
      : [!open && done === tasks && done > 1 ? "all done" : `${plainNumber(done)} done`]),
    ...(couldNot === 0 ? [] : [`${plainNumber(couldNot)} could not do all of it`]),
    ...(noResult === 0 ? [] : [`${plainNumber(noResult)} gave no result`]),
    ...(toCome === 0 ? [] : [`${countOf(toCome, "task")} not begun yet`]),
    ...(notBegun === 0 ? [] : [`${countOf(notBegun, "task")} not begun`]),
  ];
  const did = open ? (agents === 1 ? "has begun" : "have begun") : "worked on this";
  const pace = paceWords(numbers);
  return `${countOf(agents, AGENT)} ${did}${pace === undefined ? "" : `, ${pace}`}${parts.length === 0 ? "" : `: ${parts.join(", ")}`}.`;
}

/** `200 agents`, `hundreds of agents`, as the person said it. */
export const wishWords = ({ words }: AgentsWished): string =>
  `${words} ${words === "1" ? AGENT : `${AGENT}s`}`;

/** Why fewer agents work than the person asked for; undefined when nobody named a number, or as many came. */
export function whyFewer({
  wished,
  agents,
  tasks,
  toCome,
  isStopped,
  goesOn,
  saidNo,
  isPlan,
  firstOf,
}: SwarmNumbers): string | undefined {
  if (firstOf !== undefined && tasks < firstOf)
    return `You let the first ${plainNumber(tasks)} of ${plainNumber(firstOf)} start`;
  if (wished === undefined || agents >= wished.count) return undefined;
  const asked = `You asked for ${wishWords(wished)}`;
  if (tasks >= wished.count) {
    // The others follow: nothing is missing.
    if (toCome > 0) return undefined;
    return `${asked}: ${isStopped ? "you stopped it before the others began" : "the others did not begin"}`;
  }
  if (tasks === 0) return agents === 0 ? undefined : asked;
  if (saidNo) return `${asked} and said no to more`;
  if (isPlan) return `${asked}: the plan has ${countOf(tasks, "task")} for agents`;
  // Omega can still start others, so this is no reason yet.
  const now = goesOn ? "up to now " : "";
  return tasks === 1
    ? `${asked}: ${now}the work is one task`
    : `${asked}: ${now}the work ${goesOn ? "is" : "was"} split into ${countOf(tasks, "task")}`;
}

/**
 * Once the message is answered, for a chat without rows. Agents beside the chat go on: how far they are is untrue a moment
 * later, so only how many there are is said.
 */
export function swarmAfter(numbers: SwarmNumbers): string {
  const { agents, atWork, waitingForYou, toCome } = numbers;
  const goOn = atWork + waitingForYou + toCome;
  if (goOn === 0) return swarmTold(numbers);
  const all = agents + toCome;
  const why = whyFewer({ ...numbers, agents: all });
  return `${goOn === all ? `${countOf(all, AGENT)} ${all === 1 ? "goes" : "go"} on beside this chat.` : `${countOf(all, AGENT)} were given a task, and ${goOn === 1 ? "one goes" : "some go"} on beside this chat.`}${why === undefined ? "" : ` ${why}.`}`;
}

function costWords({ usd, planPays, tokens }: SwarmNumbers): string | undefined {
  if (planPays) return "Your plan pays for it.";
  return usd === undefined || usd === 0 || tokens === undefined
    ? undefined
    : `It has cost about ${money(usd)} up to now.`;
}

/** All that may be said about the agents, as one text. */
export function swarmTold(numbers: SwarmNumbers): string {
  const why = whyFewer(numbers);
  return [swarmSentence(numbers), ...(why === undefined ? [] : [`${why}.`])].join(" ");
}

/** What the result of a tool says to the model about the agents of this message. */
export function swarmForModel(numbers: SwarmNumbers): JsonObject {
  const {
    wished,
    agents,
    atWork,
    mostAtOnce,
    tasks,
    done,
    noResult,
    couldNot,
    toCome,
    notBegun,
    waitingForYou,
  } = numbers;
  const cost = costWords(numbers);
  return {
    tellThePerson: `${swarmTold(numbers)}${cost === undefined ? "" : ` ${cost}`}`,
    ...(wished === undefined ? {} : { askedFor: wished.count }),
    worked: agents,
    atWorkNow: atWork,
    mostAtTheSameTime: mostAtOnce,
    tasks,
    done,
    ...(couldNot > 0 ? { couldNotDoAllOfIt: couldNot } : {}),
    noResult,
    notBegun: toCome + notBegun,
    ...(waitingForYou > 0 ? { waitForThePerson: waitingForYou } : {}),
    rule: `These are the only numbers of agents you may say. What was asked for, maxMembers, a limit or a budget is not a number of agents.${numbers.goesOn ? ' Once you start no more, leave out "up to now".' : ""}`,
  };
}
