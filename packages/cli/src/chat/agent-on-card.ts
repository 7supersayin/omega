/** What the card of `start_background_task` may say about the agent, from the tools that it gets when it starts (background-runtime.ts). */
import type { OmegaAgent, ToolDefinition } from "@omega/core";
import { ownField } from "../own-fields.js";
import { approvalToolSource, countsAsReadOnlyTool } from "./approval-tool-source.js";
import { canCopyFolder } from "./background-worktrees.js";
import { buildChatSubAgent, CHAT_SUBAGENTS, type ChatSubAgentDescriptor } from "./subagents.js";
import { chatLaneTools, isChatBrowserFamilyTool } from "./tool-surface.js";

export interface AgentOnCard {
  /** Every tool it gets is one of Omega's own that only reads: no command line, no connected tool, not the browser. */
  readonly onlyReads: boolean;
  /** It gets a copy of the folder, and every tool is one of Omega's own, which keep to it. */
  readonly keepsToCopy: boolean;
  /** One of the two that come with Omega, not one of this project. */
  readonly isOmegas: boolean;
}

/** Omega's own tool, by identity or by the place in Omega's code that made it. */
function isOmegasOwn(tool: ToolDefinition): boolean {
  const source = approvalToolSource({
    toolName: tool.name,
    annotations: ownField(tool, "annotations"),
  } as never);
  if (source === "built-in") return true;
  const provenance = ownField(ownField(tool, "annotations") ?? {}, "provenance");
  const made = provenance === undefined ? undefined : ownField(provenance as object, "source");
  return source === "local" && typeof made === "string" && made.startsWith("@omega/");
}

export async function agentOnCard(input: {
  readonly descriptor: ChatSubAgentDescriptor;
  readonly spec: OmegaAgent["spec"];
  readonly tools: readonly ToolDefinition[];
  readonly workspaceRoot: string;
}): Promise<AgentOnCard> {
  const { descriptor } = input;
  // Without a copy of the folder it starts as an agent that only reads.
  const wantsCopy = descriptor.scope === "all";
  const hasCopy = wantsCopy && (await canCopyFolder(input.workspaceRoot));
  const { tools } = buildChatSubAgent(
    { ...descriptor, scope: hasCopy ? "all" : "read-only" },
    input.spec,
    chatLaneTools(input.tools),
  );
  const areOwn = tools.every((tool) => isOmegasOwn(tool) && !isChatBrowserFamilyTool(tool.name));
  const onlyReads = areOwn && tools.every((tool) => countsAsReadOnlyTool(tool));
  return {
    onlyReads,
    keepsToCopy: hasCopy && areOwn && !onlyReads,
    isOmegas:
      CHAT_SUBAGENTS.some(({ id }) => id === descriptor.id) && descriptor.source === undefined,
  };
}
