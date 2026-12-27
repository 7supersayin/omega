/**
 * The one question before many agents start: how many, how many at the same time, about what they may cost. Enter starts
 * them, Esc does not. A few agents start as the level allows, without it.
 *
 * It is asked at every level, also at the one that rarely asks: that level allows what Omega does on this computer, and
 * this is about money. A yes counts in this chat, up to the number that stood in the question. Where nobody can answer
 * (a script, a run without a terminal) nothing is asked and nothing is refused, as before.
 */
import {
  builtInToolCallName,
  type JsonObject,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
} from "@omega/core";
import { ownField } from "../own-fields.js";
import { partGoals } from "./delegate-parts.js";
import type { SwarmOfChat } from "./swarm-of-chat.js";
import { type TeamFolder, whatTheyDo } from "./team-folder.js";
import { modelElasticConcurrency } from "./task-tree-elastic/input.js";
import { AGENT, countOf, money, plainNumber } from "./tui/team-words.js";
import { CHAT_PLAN_BILLED_REASON, type ChatTurnCost, type TurnUsageTokens } from "./turn-cost.js";
import type { CardYes } from "./types.js";

/** So many agents of one message start without this question. */
export const FEW_AGENTS = 10;

/** What the chat knows about its model: what so many tokens cost. */
export interface SwarmPrice {
  readonly costOf: (usage: TurnUsageTokens) => ChatTurnCost | undefined;
  /** The limit of money that the person has set for this chat. */
  readonly limitUsd?: () => number | undefined;
}

/** What a call can start. `isMost`: the number is a limit, because the work is only split later. */
export interface AgentsOfCall {
  readonly agents: number;
  readonly isMost: boolean;
  readonly atOnce: number | undefined;
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
const length = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

/** The tools that let a team of `maxMembers` work on a plan. */
const TEAM_ON_A_PLAN: ReadonlySet<string> = new Set([
  "run_task_tree",
  "drive_task_tree",
  "advance_task_tree",
  "run_task_tree_elastic",
]);

/** Omega's own tool for a task in the background. It carries no built-in identity, so its place in Omega names it. */
function isBackgroundTask(request: Partial<ToolApprovalRequest>): boolean {
  const annotations = ownField(request, "annotations");
  const provenance = annotations && ownField(annotations, "provenance");
  return (
    ownField(request, "toolName") === "start_background_task" &&
    provenance !== undefined &&
    ownField(provenance, "kind") === "local" &&
    ownField(provenance, "source") === "@omega/cli/chat/background-task-tool"
  );
}

/** How many agents this call can start, as far as the call itself says it. */
export function agentsOfCall(
  request: Pick<ToolApprovalRequest, "toolName" | "arguments"> & Partial<ToolApprovalRequest>,
  widthFor: (parts: number, args: JsonObject) => number,
): AgentsOfCall | undefined {
  const name = builtInToolCallName(request as ToolApprovalRequest);
  const args = request.arguments;
  if (name === "delegate_to_society") {
    const agents = Math.max(
      partGoals(args).length,
      length(ownField(args, "children")),
      length(ownField(args, "parts")),
      length(ownField(args, "roles")),
    );
    return agents === 0
      ? undefined
      : { agents, isMost: false, atOnce: Math.min(agents, widthFor(agents, args)) };
  }
  if (isBackgroundTask(request)) return { agents: 1, isMost: false, atOnce: undefined };
  if (name === undefined || !TEAM_ON_A_PLAN.has(name)) return undefined;
  const agents = count(ownField(args, "maxMembers"));
  return agents === 0
    ? undefined
    : {
        agents,
        isMost: true,
        atOnce: Math.min(agents, modelElasticConcurrency(ownField(args, "maxConcurrent"))),
      };
}

/**
 * What one agent uses, where this chat has not seen three of them yet: a guess with two ends. The first request of an agent
 * has about 21,000 tokens (56 kB with its 33 tools, played on 27 Dec 2026). A small task is taken as 3 requests, one with
 * files to write and commands to run as 15; what was sent before is taken from the cache.
 */
const SMALL_TASK: TurnUsageTokens = {
  inputTokens: 63_000,
  cacheReadInputTokens: 42_000,
  outputTokens: 1_500,
};
const LARGE_TASK: TurnUsageTokens = {
  inputTokens: 480_000,
  cacheReadInputTokens: 440_000,
  outputTokens: 10_000,
};

/** To the first figure, the second only as a half: a guess must not look like a measurement. */
function roughly(value: number): number {
  if (value <= 0) return 0;
  const step = 10 ** Math.floor(Math.log10(value));
  const share = value / step;
  return (share < 3 ? Math.round(share * 2) / 2 : Math.round(share)) * step;
}

const dollars = (usd: number): string => {
  const about = roughly(usd);
  return about >= 1 && Number.isInteger(about) ? `$${plainNumber(about)}` : money(about);
};

const between = (low: string, high: string): string => (low === high ? low : `${low} to ${high}`);

/** The same with the limit of money, where one is set: it ends the work before more is spent. */
export function costReason(
  agents: number,
  price: SwarmPrice | undefined,
  usedByOne: SwarmOfChat["usedByOne"],
): string {
  const limit = price?.limitUsd?.();
  const cost = costWords(agents, price, usedByOne);
  return limit === undefined ? cost : `${cost}. All stop at your limit of ${money(limit)}`;
}

/** `200 agents may cost about $20 to $80`, behind "Asks because". A price that is not known is never guessed. */
function costWords(
  agents: number,
  price: SwarmPrice | undefined,
  usedByOne: SwarmOfChat["usedByOne"],
): string {
  const many = countOf(agents, AGENT);
  const [small, large] = [SMALL_TASK, LARGE_TASK].map((usage) => price?.costOf(usage));
  if (small?.unpricedReason === CHAT_PLAN_BILLED_REASON)
    return `your plan pays for them, and ${many} use a lot of it`;
  if (usedByOne?.usd !== undefined && usedByOne.usd > 0)
    return `${many} may cost about ${dollars(agents * usedByOne.usd)}, as much for each as the ones before in this chat`;
  if (small?.usd !== undefined && large?.usd !== undefined && large.usd > 0)
    return `${many} may cost about ${between(dollars(agents * small.usd), dollars(agents * large.usd))}`;
  return `${many} cost more than one, and the cost is not known for this model`;
}

/** The same call with its first ten agents only: parts that wait for one that is left out are left out too. */
export function firstOnly(args: JsonObject): JsonObject {
  const most = ownField(args, "maxMembers");
  const cut = (list: unknown): JsonObject[] => {
    const kept: JsonObject[] = [];
    const ids = new Set<unknown>();
    for (const part of list as JsonObject[]) {
      if (kept.length === FEW_AGENTS) break;
      const needs =
        part !== null && typeof part === "object" ? ownField(part, "dependsOn") : undefined;
      if (Array.isArray(needs) && needs.some((id) => !ids.has(id))) continue;
      kept.push(part);
      if (part !== null && typeof part === "object") ids.add(ownField(part, "id"));
    }
    return kept;
  };
  return {
    ...args,
    ...Object.fromEntries(
      PART_LISTS.flatMap((name) => {
        const list = ownField(args, name);
        return Array.isArray(list) && list.length > FEW_AGENTS ? [[name, cut(list)]] : [];
      }),
    ),
    ...(typeof most === "number" ? { maxMembers: Math.min(most, FEW_AGENTS) } : {}),
  };
}
/** Where a call names its parts, one agent for each. */
const PART_LISTS = ["children", "parts", "roles"] as const;

/** `, 32 at the same time` */
function paceOf(agents: number, atOnce: number | undefined): string {
  if (atOnce === undefined || agents === 1) return "";
  if (atOnce >= agents) return ", all at the same time";
  return atOnce === 1 ? ", one after the other" : `, ${plainNumber(atOnce)} at the same time`;
}

export interface SwarmQuestion {
  /** The agents of this message, once those of this call have begun. */
  readonly inAll: number;
  /** Those of this call. */
  readonly agents: number;
  /** They write files: a yes to agents that only read is none to these. */
  readonly writes?: true;
  readonly yes: CardYes;
}

/** For a run that nobody can answer: one line on its error channel, because its bill can be a large one. */
export function manyStart({ yes }: SwarmQuestion, price: SwarmPrice | undefined): string {
  const limit = price?.limitUsd?.();
  const what = (yes.title ?? "")
    .replace(/^start (.*) for this/u, "$1")
    .replace(/^split this up for agents/u, "agents")
    .replace(/^let (.*) write in .*$/u, "$1");
  return `omega chat: starts ${what}. ${limit === undefined ? "No limit of money is set, --max-budget-usd sets one." : `All stop at the limit of ${money(limit)}.`}\n`;
}

/** What to ask before this call starts its agents; undefined for a few, and for as many as the person has allowed. */
export function swarmQuestion(
  request: ToolApprovalRequest,
  swarm: SwarmOfChat | undefined,
): SwarmQuestion | undefined {
  if (swarm === undefined) return undefined;
  const call = agentsOfCall(request, swarm.widthOf);
  if (call === undefined) return undefined;
  const { agents, isMost, atOnce } = call;
  if (isBackgroundTask(request)) return oneByOne(swarm, request);
  // A number that is a limit is no number of agents: it is one yes for the plan, and it holds until more have begun.
  const inThisMessage = isMost ? Math.max(agents, swarm.given + 1) : swarm.withMore(agents);
  const writers = isMost ? undefined : writersOf(request, swarm);
  if (inThisMessage <= FEW_AGENTS || swarm.isAllowed(inThisMessage, writers !== undefined)) {
    // A folder of the person that they did not name is never taken without a word.
    if (writers?.place?.isKnown === false)
      return aboutTheFolder(writers.place, writers.do, inThisMessage, agents);
    if (!isMost) swarm.starts(request.callId, agents);
    return undefined;
  }
  const more = inThisMessage > agents && !isMost ? "more " : "";
  const cost = costReason(agents, swarm.price, swarm.usedByOne);
  const what = `${plainNumber(agents)} ${more}${agents === 1 ? AGENT : `${AGENT}s`}`;
  const isTeam = !isMost;
  return {
    inAll: inThisMessage,
    agents: isMost ? 0 : agents,
    ...(writers === undefined ? {} : { writes: true as const }),
    yes: {
      title: isMost
        ? `split this up for agents, ${plainNumber(agents)} at most${paceOf(agents, atOnce)}`
        : `start ${what} for this${paceOf(agents, atOnce)}`,
      about: "task",
      because: isMost ? `how many start is only known once it is split, and ${cost}` : cost,
      ...(isTeam ? { warns: writers?.do ?? ONLY_READ } : {}),
      ...(isTeam ? { once: `start ${what}` } : {}),
      ...(agents > FEW_AGENTS
        ? { onlySome: `start with ${FEW_AGENTS}${isMost ? " at most" : " first"}` }
        : {}),
      inBothChats: true,
      enterStarts: true,
    },
  };
}
/**
 * Tasks in the background come one by one, and nobody knows how many there will be: a yes is one for twice as many as there
 * are, so that a person is not asked about each.
 */
function oneByOne(swarm: SwarmOfChat, request: ToolApprovalRequest): SwarmQuestion | undefined {
  const inThisMessage = swarm.withMore(1);
  if (inThisMessage <= FEW_AGENTS || swarm.isAllowed(inThisMessage)) {
    swarm.starts(request.callId, 1);
    return undefined;
  }
  let inAll = FEW_AGENTS;
  while (inAll < inThisMessage) inAll *= 2;
  return {
    inAll,
    agents: 1,
    yes: {
      title: `start more agents for this, ${plainNumber(inAll)} in all at most`,
      about: "task",
      because: `${plainNumber(inThisMessage - 1)} have begun, and ${costReason(inAll, swarm.price, swarm.usedByOne)}`,
      inBothChats: true,
      enterStarts: true,
    },
  };
}

/**
 * Asks before this call starts many agents. Undefined: nothing has to be asked, or not any more, because what the person
 * said to another call of the same answer covers this one.
 */
export async function askBeforeMany(
  request: ToolApprovalRequest,
  swarm: SwarmOfChat,
  ask: (question: SwarmQuestion) => Promise<ToolApprovalDecision>,
): Promise<ToolApprovalDecision | undefined> {
  while (swarm.question !== undefined) await swarm.question;
  const question = swarmQuestion(request, swarm);
  if (question === undefined) return undefined;
  if (swarm.isRefused(question.inAll)) return { approved: false, reason: saidNo(question) };
  const isOver = swarm.asksNow();
  try {
    return await ask(question);
  } finally {
    isOver();
  }
}

/** What the model hears after a no. */
export const saidNo = ({ yes }: SwarmQuestion): string =>
  `Declined: the operator does not want Omega to ${yes.title}. No agent of this call has begun. Do the work yourself, or ask how many agents they want.`;

const ONLY_READ = "They read and look things up. Omega writes the files itself.";
/** What the agents of this call do when they write files; undefined when none does. The person has read it then. */
export function writersOf(
  request: ToolApprovalRequest,
  swarm: SwarmOfChat | undefined,
): { readonly place: TeamFolder | undefined; readonly do: string } | undefined {
  if (swarm === undefined || builtInToolCallName(request) !== "delegate_to_society") return undefined;
  if (!swarm.agentsWrite(request.arguments)) return undefined;
  const found = swarm.places.of(request.arguments);
  const place = found !== undefined && "why" in found ? undefined : found;
  swarm.places.isShown(request.arguments);
  return { place, do: whatTheyDo(place, swarm.filesAsk) };
}

function aboutTheFolder({ name }: TeamFolder, does: string, inAll: number, agents: number): SwarmQuestion {
  return {
    inAll,
    agents,
    writes: true,
    yes: {
      title: `let ${agents === 1 ? "an agent" : countOf(agents, AGENT)} write in your folder ~/${name}`,
      about: "task",
      because: "you did not name this folder",
      warns: does,
      inBothChats: true,
    },
  };
}

/** Calls that put agents to work, whatever they say about how many. */
const STARTS_AGENTS: ReadonlySet<string> = new Set([
  ...TEAM_ON_A_PLAN,
  "delegate_to_society",
  "run_task_tree",
  "run_task_tree_direct",
  "run_task_tree_society",
  "dispatch_task_tree",
  "continue_task_tree",
  "wide_research",
  "start_background_task",
  "continue_background_task",
  "run_orchestration_script",
]);

/**
 * A no to agents holds for the whole message: no other way starts some, not few of them, not one by one, not on a plan or in a
 * script, and nobody is asked a second time. The next message of the person begins anew. Undefined: nothing speaks against it.
 */
export function noneAfterANo(
  request: ToolApprovalRequest,
  swarm: SwarmOfChat | undefined,
): string | undefined {
  if (swarm?.saidNo !== true) return undefined;
  const name = builtInToolCallName(request);
  if (!isBackgroundTask(request) && (name === undefined || !STARTS_AGENTS.has(name))) return undefined;
  return "Declined: the operator said no to agents for this message, and that holds for every way to start them. No agent has begun. Do the work yourself, or ask how many agents they want.";
}
