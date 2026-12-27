/**
 * Whether many agents are wanted from a tool that cannot give them. `run_task_tree` makes a plan of two to eight steps with
 * one agent for each, whatever number is asked for: "use 200 agents" became four agents, one after the other. Such a call
 * is handed back before anything starts, with the way that can do it. It decides about nothing else: no word of a message
 * starts an agent, and a wrong yes here costs the model one more step.
 */
import type { JsonValue, Message, ToolExecutionContext } from "@omega/core";
import { ownField } from "../own-fields.js";

/** The planner makes no more steps than this (task-tree-tool.ts). */
const STEPS_OF_A_PLAN = 8;

/** "agents" as people type it: `aghent`, `agnets`, `sub-agents`. */
const AGENTS = String.raw`(?:(?:sub|ai|multi)[- ]?)?(?:a\w?g\w?h?e?n?e?t?s?(?<=t|ts|en|ens)|helpers?|workers?|swar[mn]s?)`;
const OTHER_AGENTS = String.raw`(?:agent(?:en|es|i|ów)|helfern?|агент\p{L}*|एजेंट\p{L}*|এজেন্ট|ایجنٹ|وكلاء|智能体|智能體|代理|エージェント|에이전트|เอเจนต์)`;
const MANY = String.raw`(?:(?:as\s+many|dozens?|hundreds?|thousands?|lots|tons|loads|countless|unlimited|(?:twen|thir|for|fif|six|seven|eigh|nine)ty)\b|(?:\d[\d.,]*)s?\b)`;
/** Between the number and the agents: "200 parallel agents", "hundreds of independent agents". */
const FEW_WORDS = String.raw`(?:\s+(?:of|more|parallel|independent|separate|different|small|ai|your|these|those|own)){0,3}`;
const COUNTED = new RegExp(
  String.raw`(?<![\p{L}\d])(${MANY})${FEW_WORDS}\s+${AGENTS}(?![\p{L}\d])`,
  "giu",
);
const COUNTED_ELSEWHERE = new RegExp(
  String.raw`(\d[\d.,]*)\s*(?:\p{L}+\s+|[个個]\s*)?${OTHER_AGENTS}|${OTHER_AGENTS}(?:を|를)?\s*(\d[\d.,]*)`,
  "giu",
);
/** A swarm is many by itself. */
const SWARM =
  /\b(?:use|launch|start|spawn|spin\s+up|send|with|as|via|in)\s+(?:an?\s+|the\s+|your\s+|as\s+(?:many|big|large)\s+(?:an?\s+)?)?(?:\w+\s+)?swar[mn]s?\b|\bswarm\s+(?:this|it|on)\b/iu;
/** Then it is a plan that is wanted. */
const PLAN =
  /\btask[- ]?trees?\b|\brun_task_tree\b|\bplan\b|\bstep\s+by\s+step\b|\bone\s+after\s+the\s+other\b/iu;

const isMany = (number: string): boolean => {
  const digits = /^\d/u.test(number)
    ? Number(number.replace(/[.,](?=\d{3})/gu, "").replace(/[^\d.].*$/u, ""))
    : undefined;
  return digits === undefined || digits > STEPS_OF_A_PLAN;
};

/** A longer text holds words from somewhere else, and that text may speak of agents too. */
const LONGEST = 4_000;

/** "use 200 agents", "hundreds of agents", "as many swarms as you can". Not "three agents": a plan can have that many. */
export function wantsManyAgents(text: string): boolean {
  if (text.length > LONGEST || PLAN.test(text)) return false;
  if (SWARM.test(text)) return true;
  for (const pattern of [COUNTED, COUNTED_ELSEWHERE])
    for (const match of text.matchAll(pattern)) if (isMany(match[1] ?? match[2] ?? "")) return true;
  return false;
}

const objectOf = (value: unknown): object | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;

/** Whether the call of a plan itself asks for more agents than a plan has. A route that was chosen beforehand stays. */
export function asksAPlanForMany(input: JsonValue | undefined): boolean {
  const call = objectOf(input) as Record<string, unknown> | undefined;
  if (call === undefined || ownField(call, "planningIntent") === "organism_entry") return false;
  const task = ownField(call, "task");
  if (typeof task === "string" && PLAN.test(task)) return false;
  const members = ownField(call, "maxMembers");
  return (
    (typeof members === "number" && members > STEPS_OF_A_PLAN) ||
    (typeof task === "string" && wantsManyAgents(task))
  );
}

/** The last words of the person in the chat, without the notes that Omega writes beside them. */
function lastWords(messages: readonly Message[] | undefined): string {
  const said = [...(messages ?? [])].reverse().find((one) => one.role === "user");
  const { content } = said ?? { content: "" };
  const text =
    typeof content === "string"
      ? content
      : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, "").trim();
}

/** Calls that the approval gate let pass without a question, because nothing starts: the tool has to hand them back. */
const handedBack = new Set<string>();

/**
 * For the gate: whether this call of a plan starts nothing, so that nobody has to decide about it. Once for the same words:
 * a model that asks again gets its question, and then its plan.
 */
export function willBeHandedBack(callId: string, input: JsonValue | undefined): boolean {
  if (!asksAPlanForMany(input)) return false;
  const words = JSON.stringify(input);
  if (handedBack.has(words)) return false;
  if (handedBack.size > 1_000) handedBack.clear();
  handedBack.add(words).add(callId);
  return true;
}

const HANDED_BACK = "Nothing was started. A plan has";
/** Whether a plan was handed back since the last words of the person: once is enough, and it can never go in circles. */
function wasHandedBack(messages: readonly Message[] | undefined): boolean {
  const all = messages ?? [];
  const said = all.map((one) => one.role).lastIndexOf("user");
  return all
    .slice(said + 1)
    .some((one) => one.role === "tool" && JSON.stringify(one.content).includes(HANDED_BACK));
}

/** What the model hears instead of a plan, once for a message. Undefined when a plan is right. */
export function insteadOfAPlan(
  input: JsonValue | undefined,
  context: Pick<ToolExecutionContext, "messages" | "toolCallId"> | undefined,
): string | undefined {
  const passedTheGate = context?.toolCallId !== undefined && handedBack.has(context.toolCallId);
  if (!passedTheGate && wasHandedBack(context?.messages)) return undefined;
  const call = objectOf(input) as Record<string, unknown> | undefined;
  if (ownField(call ?? {}, "planningIntent") === "organism_entry") return undefined;
  if (!passedTheGate && !asksAPlanForMany(input) && !wantsManyAgents(lastWords(context?.messages)))
    return undefined;
  return (
    `${HANDED_BACK} 2 to ${STEPS_OF_A_PLAN} steps with one agent each, and many agents are wanted here. ` +
    "Call `delegate_to_society` now, once: one entry in `children` for each agent, a short `goal` each, what all of them " +
    "have to know in `task`, and `atOnce` with the number the person named. If the work has fewer real parts than that, " +
    "name the parts it has, and tell the person how many agents that is."
  );
}
