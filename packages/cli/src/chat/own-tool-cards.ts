/**
 * What a card says when Omega wants to start an agent beside the chat, or to change what it remembers: the same words in the full screen
 * and in the line chat. A sentence about an agent is a promise. It holds for the very agent that the call starts, or it is not said.
 */
import type { JsonObject, ToolApprovalRequest } from "@omega/core";
import { ownField } from "../own-fields.js";
import type { AgentOnCard } from "./agent-on-card.js";
import { type PlainCall, quoted, valueInWords } from "./plain-tool-card.js";
import { FACT_FROM_OUTSIDE, isRule } from "./rule-tool.js";
import { PASTED } from "./typed-rule.js";

/** Where the new agent works, seen from this chat. The table of all words may still change it: it stands here only. */
const BESIDE = "beside this chat";
/** The agents that come with Omega (subagents.ts). */
export const OMEGAS_AGENTS: readonly string[] = ["researcher", "coder"];
export const ONLY_READS = "It reads and reports. It changes no files.";
export const KEEPS_TO_A_COPY =
  "Its changes to files stay in a copy of this folder until you take them over.";
export const NOT_THERE = "a fact that is not there any more";

/** What the tools of a chat tell their cards. Each chat fills it in where it makes them. */
export interface CardSources {
  /** The agent that a call would start; undefined for one that there is not. */
  agent?: (id: string) => Promise<AgentOnCard | undefined>;
  /** The facts that a call takes away, as they stand now, in its order; undefined for one that is not there (any more). */
  factsThatGo?: (args: JsonObject) => Promise<readonly (string | undefined)[]>;
  /** What the person typed for the message that Omega works on. */
  typedNow?: () => string | undefined;
  /** An agent of a team may start a team of its own, so nobody can say how many there will be. */
  teamsMayGrow?: () => boolean;
}

/** For a call of an agent in the background: it works on an older message than the one of now. */
export const withoutTyped = ({ typedNow: _typed, ...others }: CardSources): CardSources => others;

/** Omega's own tool of that name. A connected tool, or one that was written here, can have the name and not this source. */
function isOwnTool(request: ToolApprovalRequest, name: string, source: string): boolean {
  const provenance = ownField(ownField(request, "annotations") ?? {}, "provenance");
  return (
    String(request.toolName) === name &&
    provenance !== undefined &&
    ownField(provenance as object, "kind") === "local" &&
    ownField(provenance as object, "source") === source
  );
}

const textOf = (args: JsonObject, name: string): string | undefined => {
  const value = ownField(args, name);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};
/** Every line behind the first one is set in, so no text can look like another row of the card. */
const onePiece = (text: string): string => valueInWords(text);

/** The card of one of these calls; undefined for every other one, and where a part of it cannot be told. */
export async function cardOfOwnTool(
  request: ToolApprovalRequest,
  sources: CardSources | undefined,
): Promise<PlainCall | undefined> {
  const args = (request.arguments ?? {}) as JsonObject;
  if (isOwnTool(request, "start_background_task", "@omega/cli/chat/background-task-tool"))
    return await agentCard(args, sources);
  if (isOwnTool(request, "remember", "@omega/cli/chat/memory-tools") && !isRule(args))
    return await memoryCard(args, sources, String(ownField(request, "reason") ?? ""));
  return undefined;
}

async function agentCard(
  args: JsonObject,
  sources: CardSources | undefined,
): Promise<PlainCall | undefined> {
  const job = textOf(args, "task");
  if (job === undefined) return undefined;
  const id = textOf(args, "agent") ?? "researcher";
  const agent = await sources?.agent?.(id).catch(() => undefined);
  const promise =
    agent?.onlyReads === true
      ? ONLY_READS
      : agent?.keepsToCopy === true
        ? KEEPS_TO_A_COPY
        : undefined;
  // Omega's own two need no name. One of the project does: its file can have come with somebody else's project.
  const isNamed = agent === undefined ? !OMEGAS_AGENTS.includes(id) : !agent.isOmegas;
  const which = isNamed
    ? `the agent ${quoted(id)}${agent === undefined ? "" : " of this project"}`
    : "an agent";
  const besides = Object.entries(args).filter(([name]) => name !== "task" && name !== "agent");
  return {
    shows: onePiece(job),
    card: {
      title: `start ${which} ${BESIDE}`,
      about: "job",
      ...(promise === undefined ? {} : { warns: promise }),
      because: "an agent costs more than Omega alone",
      ...(besides.length === 0
        ? {}
        : {
            fields: besides.map(([name, value]) => `${name}: ${valueInWords(value)}`).join("\n"),
          }),
      inBothChats: true,
    },
  };
}

/** So much of the message stands on the card: the facts are what it is about. */
const LONGEST_QUOTE = 200;
const beginningOf = (text: string): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  if (line.replaceAll(PASTED.trim(), "").trim() === "") return ""; // nobody typed a word of it
  return line.length <= LONGEST_QUOTE
    ? line
    : `${line.slice(0, LONGEST_QUOTE).replace(/\s\S*$/u, "")} …`;
};

async function memoryCard(
  args: JsonObject,
  sources: CardSources | undefined,
  reason: string,
): Promise<PlainCall | undefined> {
  const fact = textOf(args, "fact");
  if (fact === undefined) return undefined;
  const names = ownField(args, "replaces");
  const isChange = Array.isArray(names) && names.length > 0;
  const gone = isChange ? await sources?.factsThatGo?.(args).catch(() => undefined) : [];
  // Who cannot read what goes sees the call as it is.
  if (gone === undefined) return undefined;
  const typed = beginningOf(sources?.typedNow?.() ?? "");
  return {
    shows: [
      ...gone.map((one) => `Now: ${one === undefined ? NOT_THERE : onePiece(one)}`),
      `New: ${onePiece(fact)}`,
      ...(typed === "" ? [] : [`You wrote: ${quoted(typed)}`]),
    ].join("\n"),
    card: {
      title: "change what it remembers",
      about: "facts",
      ...(!isChange && reason.includes(FACT_FROM_OUTSIDE)
        ? { because: "text from outside has come into this chat" }
        : {}),
      inBothChats: true,
    },
  };
}
