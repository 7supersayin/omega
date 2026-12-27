/**
 * The one question before many agents start: how many, how many at the same time, about what they may cost. Enter starts
 * them, Esc does not. A few agents start as the level allows, without it.
 *
 * It is asked at every level, also at the one that rarely asks: that level allows what Omega does on this computer, and
 * this is about money. A yes counts for the message, up to the number that stood in the question. Where nobody can answer
 * (a script, a run without a terminal) nothing is asked and nothing is refused, as before.
 */
import { builtInToolCallName, type ToolApprovalRequest } from "@omega/core";
import { ownField } from "../own-fields.js";
import { partGoals } from "./delegate-parts.js";
import type { SwarmOfChat } from "./swarm-of-chat.js";
import { modelElasticConcurrency } from "./task-tree-elastic/input.js";
import { AGENT, countOf, money, plainNumber } from "./tui/team-words.js";
import { CHAT_PLAN_BILLED_REASON, type ChatTurnCost, type TurnUsageTokens } from "./turn-cost.js";
import type { CardYes } from "./types.js";

/** So many agents of one message start without this question. */
export const FEW_AGENTS = 5;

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

/** How many agents this call can start, as far as the call itself says it. */
export function agentsOfCall(
  request: Pick<ToolApprovalRequest, "toolName" | "arguments"> & Partial<ToolApprovalRequest>,
  widthFor: (parts: number) => number,
): AgentsOfCall | undefined {
  const name = builtInToolCallName(request as ToolApprovalRequest);
  const args = request.arguments;
  if (name === "delegate_to_society") {
    const agents = Math.max(partGoals(args).length, length(ownField(args, "children")), length(ownField(args, "roles")));
    return agents === 0
      ? undefined
      : { agents, isMost: false, atOnce: widthFor(agents) };
  }
  if (name === "start_background_task") return { agents: 1, isMost: false, atOnce: undefined };
  const isTeam = name !== undefined && TEAM_ON_A_PLAN.has(name) &&
    (name === "run_task_tree_elastic" || ownField(args, "route") === "elastic");
  if (!isTeam) return undefined;
  const agents = count(ownField(args, "maxMembers"));
  return agents === 0
    ? undefined
    : { agents, isMost: true, atOnce: Math.min(agents, modelElasticConcurrency(ownField(args, "maxConcurrent"))) };
}

/**
 * What one agent uses, where this chat has not seen three of them yet: a guess with two ends. The first request of an agent
 * has about 21,000 tokens (56 kB with its 33 tools, played on 27 Dec 2026). A small task is taken as 3 requests, one with
 * files to write and commands to run as 15; what was sent before is taken from the cache.
 */
const SMALL_TASK: TurnUsageTokens = { inputTokens: 63_000, cacheReadInputTokens: 42_000, outputTokens: 1_500 };
const LARGE_TASK: TurnUsageTokens = { inputTokens: 480_000, cacheReadInputTokens: 440_000, outputTokens: 10_000 };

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

function tokenWords(tokens: number): string {
  const about = roughly(tokens);
  return about >= 1_000_000 ? `${about / 1_000_000} million` : plainNumber(about);
}

const between = (low: string, high: string): string => (low === high ? low : `${low} to ${high}`);

const inAll = ({ inputTokens = 0, outputTokens = 0 }: TurnUsageTokens): number => inputTokens + outputTokens;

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

/** `200 agents may cost about $20 to $80`, behind "Asks because". */
function costWords(
  agents: number,
  price: SwarmPrice | undefined,
  usedByOne: SwarmOfChat["usedByOne"],
): string {
  const many = countOf(agents, AGENT);
  const [small, large] = [SMALL_TASK, LARGE_TASK].map((usage) => price?.costOf(usage));
  const tokens =
    usedByOne === undefined
      ? between(tokenWords(agents * inAll(SMALL_TASK)), tokenWords(agents * inAll(LARGE_TASK)))
      : tokenWords(agents * usedByOne.tokens);
  if (small?.unpricedReason === CHAT_PLAN_BILLED_REASON)
    return `${many} may use about ${tokens} tokens of your plan`;
  if (usedByOne?.usd !== undefined && usedByOne.usd > 0)
    return `${many} may cost about ${dollars(agents * usedByOne.usd)}, as much for each as the ones before in this chat`;
  if (small?.usd !== undefined && large?.usd !== undefined && large.usd > 0)
    return `${many} may cost about ${between(dollars(agents * small.usd), dollars(agents * large.usd))}`;
  return `${many} may use about ${tokens} tokens, and Omega does not know what they cost`;
}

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
  readonly yes: CardYes;
}

/** For a run that nobody can answer: one line on its error channel, because its bill can be a large one. */
export function manyStart({ yes }: SwarmQuestion, price: SwarmPrice | undefined): string {
  const limit = price?.limitUsd?.();
  const what = (yes.title ?? "").replace(/^start (.*) for this/u, "$1").replace(/^split this up for agents/u, "agents");
  return `omega chat: starts ${what}. ${limit === undefined ? "No limit of money is set, --max-budget-usd sets one." : `All stop at the limit of ${money(limit)}.`}\n`;
}

/** What to ask before this call starts its agents; undefined for a few, and for as many as the person has allowed. */
export function swarmQuestion(
  request: ToolApprovalRequest,
  swarm: SwarmOfChat | undefined,
): SwarmQuestion | undefined {
  if (swarm === undefined) return undefined;
  const call = agentsOfCall(request, (parts) => swarm.atOnce(parts));
  if (call === undefined) return undefined;
  const { agents, isMost, atOnce } = call;
  // A number that is a limit is no number of agents: it is one yes for the plan, and it holds until more have begun.
  const inThisMessage = isMost ? Math.max(agents, swarm.given + 1) : swarm.withMore(agents);
  if (inThisMessage <= FEW_AGENTS || swarm.isAllowed(inThisMessage)) {
    if (!isMost) swarm.starts(request.callId, agents);
    return undefined;
  }
  if (isMost)
    return {
      inAll: inThisMessage,
      agents: 0,
      yes: {
        title: `split this up for agents, ${plainNumber(agents)} at most${paceOf(agents, atOnce)}`,
        about: "task",
        because: `how many start is only known once it is split, and ${costReason(agents, swarm.price, swarm.usedByOne)}`,
        inBothChats: true,
        enterStarts: true,
      },
    };
  const before = inThisMessage - agents;
  const more = before === 0 ? "" : "more ";
  return {
    inAll: inThisMessage,
    agents,
    yes: {
      title: `start ${agents === 1 ? `one more ${AGENT}` : `${plainNumber(agents)} ${more}${AGENT}s`} for this${paceOf(agents, atOnce)}`,
      about: "task",
      because: costReason(agents, swarm.price, swarm.usedByOne),
      inBothChats: true,
      enterStarts: true,
    },
  };
}
