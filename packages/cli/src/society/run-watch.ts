/**
 * What the model calls of `omega society run` tell its screen: who asks, who asks whom, what it used and cost, and whether Omega
 * plans or puts the answers together. In the chat the controller tells that, and here there is none. Observation only: it changes
 * no request and no answer.
 */
import type { ModelProvider, ModelRequest, ModelResponse, ModelUsage } from "@omega/core";
import { priceModelCalls } from "../chat/model-call-cost.js";
import { CHAT_PLAN_BILLED_REASON } from "../chat/turn-cost.js";
import { ownField, regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
import { tellWhereItIs } from "./helper-asks.js";
import { helperOfRequest, type TeamWatch, type WatchedHelper } from "./member-watch.js";
import { attributeSocietyCall } from "./society-usage-ledger.js";
import { createUsageCountingProvider } from "./usage-counter.js";

/** What Omega itself does for the team, besides waiting for it. */
export type OwnWork = "plans" | "joins";

/** A part of the job, as Omega planned it. */
export interface PlannedPart {
  readonly id: string;
  /** The member it is meant for. */
  readonly owner: string;
  readonly task: string;
  /** The parts whose results it needs. */
  readonly after: readonly string[];
}

export interface RunWatch {
  readonly watch: TeamWatch;
  /** A request of Omega itself goes out, or is over. */
  readonly own: (work: OwnWork, begins: boolean) => void;
  /** The part of the job that a member was given last: the rows of the screen are found by it. */
  readonly partOf: (memberId: string) => string | undefined;
  /** Omega has cut the job into these parts. */
  readonly onPlan: (parts: readonly PlannedPart[]) => void;
}

/** The request of a fixed or a tree run that cuts the job into parts. */
const PLANNER = "society-goal-planner";
/** One member can work on several parts at a time, and each request says for which one it is. */
const ITS_PART = /\bComplete subtask ([\w.-]{1,120}):/u;
/** `Member agent-0-tax asks you a question`, `Respond to peer negotiation from agent-0-tax`: core's words for the one who answers. */
const WHO_ASKS =
  /(?:^|\s)([\w.-]{1,120}) (?:asks you a question|hands you a piece of that work)\b|peer negotiation from ([\w.-]{1,120}):/u;
const QUESTION =
  /^(?:QUESTION|TASK) FROM [^\n]{1,200}:\n([\s\S]*?)(?:\n\n(?:CONTEXT FROM |YOUR FINISHED WORK )|$)/u;

/** `provider`, whose calls are told to `tell`. */
export function watchedRun(provider: ModelProvider, tell: RunWatch): ModelProvider {
  const talks = new Map<
    ModelRequest,
    { readonly of: WatchedHelper; readonly to: string; readonly id: string }
  >();
  let asked = 0;
  const textOnly = (memberId: string, request?: ModelRequest): WatchedHelper => {
    const [, named] = regExpExec(ITS_PART, request?.agent.instructions ?? "") ?? [];
    const partId = named ?? tell.partOf(memberId);
    return { memberId, task: "", ...(partId !== undefined ? { partId } : {}) };
  };
  /** A member with tools runs as a helper does in the chat. One without is known by the name in its request. */
  const whose = (request: ModelRequest): WatchedHelper | undefined => {
    const helper = helperOfRequest(request.agent.id);
    if (helper !== undefined) return helper;
    const { participant, role } = attributeSocietyCall(request);
    return role === "member" || role === "peer" ? textOnly(participant, request) : undefined;
  };
  const ownWork = (request: ModelRequest): OwnWork | undefined => {
    if (whose(request) !== undefined) return undefined;
    return attributeSocietyCall(request).role === "synthesizer" ? "joins" : "plans";
  };
  const talkOf = (request: ModelRequest): void => {
    const { participant, role } = attributeSocietyCall(request);
    if (role !== "peer") return;
    const [, asker, reviewed] = regExpExec(WHO_ASKS, request.agent.instructions ?? "") ?? [];
    const from = asker ?? reviewed;
    if (from === undefined || from === participant) return;
    asked += 1;
    const talk = { of: textOnly(from), to: participant, id: `question-${asked}` };
    talks.set(request, talk);
    tell.watch({
      kind: "ask",
      at: Date.now(),
      ...talk,
      question: questionIn(request),
      context: "",
    });
  };
  const over = (request: ModelRequest, reply: string | undefined): void => {
    const work = ownWork(request);
    if (work !== undefined) tell.own(work, false);
    const talk = talks.get(request);
    if (talk === undefined) return;
    talks.delete(request);
    const question = questionIn(request);
    tell.watch({
      kind: "ask-end",
      at: Date.now(),
      ...talk,
      question,
      context: "",
      ok: reply !== undefined,
      reply: reply ?? "no answer",
    });
  };
  const watched = createUsageCountingProvider(
    provider,
    (usage, request, response) => {
      safely(() => {
        tell.watch({ ...usageOf(provider, request, usage), ...ofWhom(whose(request)) });
        const text = textOf(response);
        const parts = request.agent.id === PLANNER ? partsIn(text) : [];
        if (parts.length > 0) tell.onPlan(parts);
        // A member with tools reports its result itself. Core hands over the beginning of this one, and that can be a remark.
        const of = whose(request);
        if (
          of?.task === "" &&
          attributeSocietyCall(request).role === "member" &&
          (response?.toolCalls ?? []).length === 0 &&
          text.trim() !== ""
        )
          tell.watch({ kind: "result", at: Date.now(), of, text: resultIn(text) });
        over(request, text);
      });
    },
    (request) => {
      safely(() => {
        const work = ownWork(request);
        if (work !== undefined) tell.own(work, true);
        talkOf(request);
      });
    },
    (request) => safely(() => over(request, undefined)),
    { countsCalls: false },
  );
  tellWhereItIs(watched, tell.watch, (request) => safely(() => whose(request)));
  return watched;
}

const ofWhom = (of: WatchedHelper | undefined): { readonly of?: WatchedHelper } =>
  of === undefined ? {} : { of };

function safely<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    // The screen misses it, the run does not.
    return undefined;
  }
}

function textOf(response: ModelResponse | undefined): string {
  const content: unknown = response?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) =>
      ownField(part, "type") === "text" ? String(ownField(part, "text") ?? "") : "",
    )
    .join("");
}

/** None when the answer is no plan. */
function partsIn(answer: string): readonly PlannedPart[] {
  try {
    const plan: unknown = JSON.parse(
      answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1),
    );
    const parts = ownField(plan, "subtasks");
    return !Array.isArray(parts)
      ? []
      : parts.map((part: unknown) => {
          const text = (key: string): string => {
            const value = ownField(part, key);
            return typeof value === "string" ? value : "";
          };
          const after = ownField(part, "dependsOn");
          return {
            id: text("id"),
            owner: text("owner"),
            task: text("objective"),
            after: Array.isArray(after) ? after.filter((id) => typeof id === "string") : [],
          };
        });
  } catch {
    return [];
  }
}

/** How somebody without tools worked is no result: "I traced these by hand and did not run any code." */
const HOW_IT_WORKED =
  /\b(?:did not|didn['’]t|have not|haven['’]t) (?:run|execute|test)\b|\b(?:nothing|no code|no tests?) (?:was|were|has been|have been) (?:run|executed|tested)\b|\b(?:not|without) (?:run|running|executed|executing)\b|^(?:from|by) reading\b[^.!?]*\b(?:alone|only)\b/iu;
const HEADINGS = /^(?:\s*#{1,6} [^\n]*(?:\n|$))+/u;
/** "### 1. addLine() changes its input", or the same in bold: a line of its own above what it is about. */
const TITLE = /^(?:#{1,6} +|(?=\*\*[^\n]*\*\*[ \t]*(?:\n|$)))([^\n]+)(?:\n\s*|$)/u;
/** "Defects" says that something comes, and not what. */
const TITLE_WORDS = 4;
const TABLE = /^(?:[ \t]*\|[^\n]*(?:\n|$))+/u;
const FIRST_SENTENCE = /^\s*(?:[*_>-]+\s*)?[^\n]*?[.!?](?:[*_]*)(?=\s|$)/u;
/** The beginning is enough: the screen shows a sentence of it. */
const RESULT_CHARS = 600;

/** A result from its first finding on: without a remark in front of it and without a table, whose first row says nothing by itself. */
function resultIn(text: string): string {
  let left = regExpReplace(text, HEADINGS, "").trim();
  let isCut = false;
  for (let index = 0; index < 4; index += 1) {
    const [table] = regExpExec(TABLE, left) ?? [];
    const [sentence] = regExpExec(FIRST_SENTENCE, left) ?? [];
    const off =
      table ??
      (sentence !== undefined && regExpTest(HOW_IT_WORKED, sentence.trim()) ? sentence : undefined);
    if (off === undefined) break;
    left = left.slice(off.length).trim();
    isCut = true;
  }
  const found = isCut && regExpTest(/[\p{L}\p{N}]/u, left);
  return (found ? fromItsTitle(left) : text.trim()).slice(0, RESULT_CHARS);
}

/** What follows can begin with titles. One that is a sentence says it better than the words below it. */
function fromItsTitle(text: string): string {
  let left = text;
  for (let index = 0; index < 4; index += 1) {
    const [all, title] = regExpExec(TITLE, left) ?? [];
    if (all === undefined || title === undefined) return left;
    const words = regExpReplace(title, /^(?:\*\*)?(?:\d+[.)] +)?|\*\*[ \t]*$/gu, "");
    left = left.slice(all.length);
    if (words.trim().split(/\s+/u).length >= TITLE_WORDS) return `${words}\n\n${left}`;
    if (left.trim() === "") break;
  }
  return text;
}

function questionIn(request: ModelRequest): string {
  const last = request.messages.at(-1)?.content;
  const text = typeof last === "string" ? last : "";
  return regExpExec(QUESTION, text)?.[1] ?? "";
}

function usageOf(
  provider: ModelProvider,
  request: ModelRequest,
  usage: ModelUsage | undefined,
): Parameters<TeamWatch>[0] & { readonly kind: "usage" } {
  const { inputTokens, outputTokens, cacheReadInputTokens = 0 } = usage ?? {};
  const { model } = request.agent;
  // No request takes nothing: 0 is what stands there when the provider did not say.
  const isCounted = (inputTokens ?? 0) + (outputTokens ?? 0) > 0;
  const { usd, unpricedReason } = isCounted
    ? priceModelCalls([
        {
          usage: usage!,
          completed: true,
          providerId: provider.id,
          model,
          agentId: request.agent.id,
          ...(provider.route !== undefined ? { route: provider.route } : {}),
        },
      ])
    : {};
  return {
    kind: "usage",
    at: Date.now(),
    model,
    cachedTokens: cacheReadInputTokens,
    ...(isCounted && inputTokens !== undefined ? { inputTokens } : {}),
    ...(isCounted && outputTokens !== undefined ? { outputTokens } : {}),
    ...(usd !== undefined ? { usd } : {}),
    ...(unpricedReason === CHAT_PLAN_BILLED_REASON ? { planPays: true } : {}),
  };
}
