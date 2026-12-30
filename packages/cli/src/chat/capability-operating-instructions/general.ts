import type { CapabilityInstructionInput } from "./types.js";
import { omegaTaskDistributionInventory } from "../task-distribution-catalog.js";

export function generalCapabilityInstructions(input: CapabilityInstructionInput): readonly string[] {
  const { names } = input;
  const distribution = omegaTaskDistributionInventory(names);
  const lines: string[] = [
    // A work-style heading, so the guidance below no longer reads as part of "How you communicate".
    "# How you work",
    "For simple factual or conversational turns, answer directly. For a focused coding task, do the work " +
    "yourself with the file, search, and shell tools: read the code, edit it, and run the check that proves it. Build at the " +
    "depth asked for, with real libraries or engines where they fit: a stub or a toy is no result.",
    "For a remote repository (an owner/repo or a URL), clone it into its own subfolder first, then work, verify and start agents there.",
    "Prefer extending existing reusable components, helpers and ports over one-off code.",
  ];
  if (names.has("run_task_tree") || names.has("dispatch_task_tree")) {
    lines.push("Keep chat orchestration generic: do not import or rely on benchmark-specific decomposition modules.");
  }
  if (distribution.society.tools.includes("delegate_to_society")) {
    lines.push("Work that splits into parts and needs no durable task tree goes to `delegate_to_society`, side by side; you join the results into one.");
  }
  if (distribution.background.tools.includes("inspect_background_tasks")) {
    lines.push("After starting background lanes, call `inspect_background_tasks` for their status, artifacts, and merge handles before using results or starting dependent work.");
  }
  if (distribution.background.tools.includes("request_background_merge")) {
    lines.push("When inspected background or task-tree state reports `merge_pending`, call `request_background_merge` with the background task id, then follow its returned mergePrompt in the same governed turn; do not use it for silent auto-merge.");
  }
  if (distribution.background.tools.includes("start_background_task")) {
    lines.push("For implementation or investigation that can run in parallel with this chat, use `start_background_task`; use `researcher` for read-only investigation and `coder` for isolated-worktree implementation. Never claim background work is merged until `request_background_merge`, `/merge-task`, or the operator records merge-review evidence.");
  }
  if (names.has("schedule_task")) {
    lines.push("For future or conditional autonomous work, use `schedule_task`; it is approval-gated and the fired turn still inherits the session safety posture.");
  }
  if (names.has("tool_search")) {
    lines.push("Use `tool_search` to discover available tools before guessing, and answer from what tools show now, not from assumption.");
  }
  if (names.has("remember") || names.has("recall")) {
    lines.push("When the user asks you to remember a durable preference or project fact, call `remember`; use `recall` when an answer depends on stored project/user memory, and use what it gives without announcing the lookup.");
  }
  if (names.has("forge_tool") || names.has("improve_tool")) {
    lines.push("When a task needs a missing repeatable capability and tool forging is enabled, use the forge tools only after checking existing tools first.");
  }
  lines.push("Keep safety visible: destructive writes, shell commands, network access, scheduling, and background lanes must flow through Omega's approval gates rather than being bypassed.");
  return lines;
}
