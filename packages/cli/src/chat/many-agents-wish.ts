/**
 * Whether many agents are wanted from a tool that cannot give them. `run_task_tree` makes a plan of two to eight steps with
 * one agent for each, whatever number is asked for: "use 200 agents" became four agents, one after the other. Such a call
 * is handed back once for a message, before anything starts and before anybody is asked, as a choice: the way with many
 * agents, or the same call again, and then the plan runs. No word of a message starts an agent.
 *
 * It is decided at one place, where the call comes from the model and the whole message is known ({@link judgePlans}). The
 * gate and the tool only read it, so a plan that somebody said yes to always runs.
 */
import type { JsonValue, Message, ToolCall } from "@omega/core";
import { ownField } from "../own-fields.js";

/** The planner makes no more steps than this (task-tree-tool.ts). */
const STEPS_OF_A_PLAN = 8;

/** "agents" as people type it: `aghent`, `agnets`, `sub-agents`. */
const AGENTS = String.raw`(?:(?:sub|ai|multi)[- ]?)?a\w?g\w?h?e?n?e?t?s?(?<=t|ts|en|ens)`;
/** With "use" before them these are agents too. Without it they work in a plant, or in a program. */
const HELPERS = String.raw`(?:${AGENTS}|helpers?|workers?|ai['’]?s|swar[mn]s?)`;
const OTHER_AGENTS = String.raw`(?:agent(?:en|es|i|ów)|helfern?|агент\p{L}*|एजेंट\p{L}*|এজেন্ট|ایجنٹ|وكلاء|智能体|智能體|代理|エージェント|에이전트|เอเจนต์)`;
const MANY = String.raw`(?:(?:as\s+many|many|dozens?|hundreds?|thousands?|(?:a\s+)?lots?|tons|loads|countless|unlimited|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty)\b|(?:\d[\d.,]*)s?\b)`;
/** Between the number and the agents: "200 parallel agents", "hundreds of independent agents". */
const FEW_WORDS = String.raw`(?:\s+(?:of|more|parallel|independent|separate|different|small|ai|your|these|those|own)){0,3}`;
const NOT_INSIDE = String.raw`(?![\p{L}\d])`;
/** "use 200 agents": whatever else stands in the message, this is a wish. */
const USES = new RegExp(
  String.raw`(?<![\p{L}\d])(?:use|using|launch|start|spawn|spin\s+up|run|send|get|give\s+me|take|put|throw|i\s+(?:want|need))\s+(?:me\s+|up\s+to\s+|at\s+least\s+|about\s+|around\s+|the\s+|your\s+|all\s+)*(${MANY})${FEW_WORDS}\s+${HELPERS}${NOT_INSIDE}`,
  "giu",
);
/** "with 200 agents", "twenty agents, one per chapter". Not "there are 25 agents in the table". */
const COUNTED = new RegExp(
  String.raw`(?:^|[.,;:!?\n(–—-]\s*|(?<![\p{L}\d])(?:and|then|please|with|by|across|to)\s+)(?:a\s+)?(${MANY})${FEW_WORDS}\s+${AGENTS}${NOT_INSIDE}(?!\s+(?:are|is|were|was|in|on|at|from|have|has|had)\b)`,
  "giu",
);
/** "add 100 more agents", while a team works or after it. Without "more" something is put into a program: "add 20 workers to the pool". */
const ADDED = new RegExp(
  String.raw`(?<![\p{L}\d])add\s+(?:me\s+)?(?:another\s+(${MANY})|(${MANY})\s+(?:more|extra))${FEW_WORDS}\s+${AGENTS}${NOT_INSIDE}`,
  "giu",
);
const COUNTED_ELSEWHERE = new RegExp(
  String.raw`(\d[\d.,]*)\s*(?:\p{L}+\s+|[个個]\s*)?${OTHER_AGENTS}|${OTHER_AGENTS}(?:を|를)?\s*(\d[\d.,]*)`,
  "giu",
);
/** A swarm is many by itself, but not one of drones, and not the one of Docker. */
const SWARM =
  /\b(?:(?:use|using|launch|start|spawn|spin\s+up|send|as|via|in|with)\s+(?:an?|the|your|as\s+(?:many|big|large)(?:\s+an?)?|several|many)|use|using)\s+(?:(?!docker)\w+\s+)?swar[mn]s?\b(?!\s+(?:mode|cluster|service|stack|node|manager)|\s+of\s+(?!(?:(?:[\d.,]+s?|dozens|hundreds|thousands)\s+(?:of\s+)?)?(?:sub|ai|multi)?[- ]?(?:agents?|helpers?)\b))|\bswarm\s+(?:this|it)\b|(?:^|[.,;:!?\n]\s*)an?\s+swarm\s+of\s+[\d.,]*\s*(?:agents|helpers)\b/iu;
const DOCKER = /\b(?:docker|kubernetes|k8s)\b/iu;
/** Then a plan is wanted, whatever number stands beside it. */
const TREE =
  /\btask[- ]?trees?\b|\brun_task_tree\b|\bstep\s+by\s+step\b|\bone\s+after\s+the\s+other\b/iu;
/** `PLAN.md` is a file. */
const PLAN = /\bplan\b(?!\.\w)/iu;

const isMany = (number: string): boolean => {
  const digits = /^\d/u.test(number)
    ? Number(number.replace(/[.,](?=\d{3})/gu, "").replace(/[^\d.].*$/u, ""))
    : undefined;
  return digits === undefined || digits > STEPS_OF_A_PLAN;
};
const says = (pattern: RegExp, text: string): boolean => {
  for (const match of text.matchAll(pattern)) if (isMany(match[1] ?? match[2] ?? "")) return true;
  return false;
};

/** A longer text holds words from somewhere else, and that text may speak of agents too. */
const LONGEST = 4_000;

/** "use 200 agents", "hundreds of agents", "as many swarms as you can". Not "three agents": a plan can have that many. */
export function wantsManyAgents(text: string): boolean {
  if (text.length > LONGEST || TREE.test(text)) return false;
  if (says(USES, text) || says(ADDED, text)) return true;
  if (PLAN.test(text)) return false;
  return (
    (SWARM.test(text) && !DOCKER.test(text)) || says(COUNTED, text) || says(COUNTED_ELSEWHERE, text)
  );
}

const wantsAPlan = (text: string): boolean => TREE.test(text) || PLAN.test(text);

const objectOf = (value: unknown): object | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;

/** Whether the call of a plan itself asks for more agents than a plan has. A route that was chosen beforehand stays. */
export function asksAPlanForMany(input: JsonValue | undefined): boolean {
  const call = objectOf(input) as Record<string, unknown> | undefined;
  if (call === undefined || isChosen(call)) return false;
  const task = ownField(call, "task");
  if (typeof task === "string" && TREE.test(task)) return false;
  const members = ownField(call, "maxMembers");
  return (
    (typeof members === "number" && members > STEPS_OF_A_PLAN) ||
    (typeof task === "string" && wantsManyAgents(task))
  );
}
const isChosen = (call: object): boolean => ownField(call, "planningIntent") === "organism_entry";

/** The last words of the person in the chat, without the notes that Omega writes beside them. */
function lastWords(messages: readonly Message[]): string {
  const said = [...messages].reverse().find((one) => one.role === "user");
  const { content } = said ?? { content: "" };
  const text =
    typeof content === "string"
      ? content
      : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, "").trim();
}

const HANDED_BACK = "Nothing was started, and nothing went wrong: choose.";

/** Whether this is the result of a plan that was handed back: nothing ran, so it counts as no plan anywhere. */
export function isHandedBack(content: unknown): boolean {
  const text = typeof content === "string" ? content : (JSON.stringify(content) ?? "");
  return text.length < 4_000 && text.includes(`"started":false`) && text.includes(HANDED_BACK);
}

/** What stands behind the last words of the person. */
const sinceLastWords = (messages: readonly Message[]): readonly Message[] =>
  messages.slice(messages.map((one) => one.role).lastIndexOf("user") + 1);

/** Whether `run_task_tree` has run for the message, or was refused. A call that was handed back is none. */
export function planHasRun(messages: readonly Message[]): boolean {
  const calls = messages
    .flatMap((one) => (one.role === "assistant" ? (one.toolCalls ?? []) : []))
    .filter((call) => call.name === "run_task_tree").length;
  const results = messages.filter((one) => one.role === "tool" && one.name === "run_task_tree");
  const back = results.filter((one) => isHandedBack(one.content)).length;
  return results.length > back || calls > back;
}

/** The calls that start nothing, by their ids. Some providers give the same ids again: every call is judged anew. */
const handedBack = new Set<string>();

/** Decides about the plans among `calls`, which the model has just made for these messages. */
export function judgePlans(messages: readonly Message[], calls: readonly ToolCall[]): void {
  for (const call of calls) {
    if (call.name !== "run_task_tree") continue;
    handedBack.delete(call.id);
    if (handedBack.size > 1_000) handedBack.clear();
    if (isAChoice(call.arguments, messages)) handedBack.add(call.id);
  }
}

function isAChoice(input: JsonValue | undefined, messages: readonly Message[]): boolean {
  const call = objectOf(input);
  if (call === undefined || isChosen(call)) return false;
  const words = lastWords(messages);
  if (!wantsManyAgents(words) && (wantsAPlan(words) || !asksAPlanForMany(input))) return false;
  // Once is enough: a model that calls it again gets its question, and then its plan.
  return !sinceLastWords(messages).some((one) => one.role === "tool" && isHandedBack(one.content));
}

/** For the gate: whether this call starts nothing, so that nobody has to decide about it. */
export function willBeHandedBack(callId: string): boolean {
  return handedBack.has(callId);
}

/** For the gate, where a rule asks about every plan, or the other way is closed: then the plan runs after a yes. Always false. */
export function planRuns(callId: string): false {
  handedBack.delete(callId);
  return false;
}

/** What the model hears instead of a plan. Undefined when the plan runs. */
export function insteadOfAPlan(callId: string | undefined): JsonValue | undefined {
  if (callId === undefined || !handedBack.delete(callId)) return undefined;
  return {
    started: false,
    choice:
      `${HANDED_BACK} A plan has 2 to ${STEPS_OF_A_PLAN} steps with one agent each. ` +
      "If the person wants many agents to do this work, call `delegate_to_society` once: one entry in `children` for each " +
      "agent, a short `goal` each, what all of them have to know in `task`, and `atOnce` with the number they named. Cut the " +
      "work finer until that number is reached, each part with real work of its own; only if even that gives fewer, tell the person how many. " +
      "If they want a plan, or the number is about something else (people, processes, figures in their program), call " +
      "`run_task_tree` again: then it runs.",
  };
}
