/**
 * The chat's opt-in `memberCopies` society setting (launch flag `--society-member-copies`, `/society-config member-copies
 * on|off` in the terminal UI). OFF by default. With it on, a society turn's members work in their own copies of the
 * workspace (`society/member-copies.ts`), each copy member's file and shell tools are the session's own, rooted in its
 * copy through the same read-root sandbox the session builds (`createReadRootSandbox`, the chat's sandbox policy) with
 * no extra read directories, and one approval card guards the user's tree at the end.
 */
import type { Sandbox, ToolDefinition } from "@omega/core";
import type { SocietyMemberCopyTools } from "../society/tool-member-runner.js";
import { guardCompileCacheFrom } from "./compile-cache-guard.js"; import { createReadRootSandbox } from "./read-root-sandbox.js"; import { leavingSecretsOut } from "./helper-searches.js";

/** The launch flag that turns the setting on for the session. */
export const SOCIETY_MEMBER_COPIES_FLAG = "--society-member-copies";

/** Whether the launch arguments turn the chat's `memberCopies` society setting on. */
export function resolveSocietyMemberCopiesFromArgs(args: readonly string[]): boolean {
  return args.includes(SOCIETY_MEMBER_COPIES_FLAG);
}

/**
 * A copy member's tools for the chat: the session's own tool definitions, each run in a sandbox rooted at the member's
 * copy, made as the session's own sandbox is made (and, in the terminal UI, governed as the session's agent-terminal
 * sandbox is, through `wrap`).
 */
export function chatSocietyMemberCopyTools(input: {
  readonly workspaceRoot: string;
  readonly tools: readonly ToolDefinition[];
  readonly wrap?: (sandbox: Sandbox) => Sandbox;
}): SocietyMemberCopyTools {
  return {
    workspaceRoot: input.workspaceRoot,
    tools: input.tools,
    sandboxFor: (root) => {
      const sandbox = guardCompileCacheFrom(leavingSecretsOut(createReadRootSandbox({ primaryRoot: root, getExtraReadDirs: () => [] }), root));
      return input.wrap !== undefined ? input.wrap(sandbox) : sandbox;
    },
    keepsCommandsOutOf: (root, places) => commandsAreKeptOutOf(createReadRootSandbox({ primaryRoot: root, getExtraReadDirs: () => [] }), places),
  };
}

/** What the chat gives a team whose agents write (writing-team.ts). */
export function teamWriting(input: {
  readonly workspaceRoot: string;
  readonly tools: readonly ToolDefinition[];
  readonly wrap?: (sandbox: Sandbox) => Sandbox;
  readonly level: () => ChatPermissionMode;
  readonly history: Parameters<typeof noteFilesThatCome>[0];
  readonly places?: TeamWriting["places"];
  readonly confirm?: TeamWriting["confirm"];
  readonly say?: TeamWriting["say"];
  readonly claims?: TeamWriting["claims"];
  readonly worktrees?: TeamWriting["worktrees"];
}): TeamWriting {
  const { workspaceRoot, tools, wrap, level, history, places, confirm, say, claims, worktrees } = input;
  return {
    copyTools: chatSocietyMemberCopyTools({ workspaceRoot, tools, ...(wrap !== undefined ? { wrap } : {}) }),
    edits: () => (level() === "plan" ? "refused" : level() === "default" ? "asked" : "allowed"),
    keepForUndo: (files) => noteFilesThatCome(history, workspaceRoot, files),
    ...(places !== undefined ? { places } : {}),
    ...(confirm !== undefined ? { confirm } : {}),
    ...(say !== undefined ? { say } : {}),
    ...(claims !== undefined ? { claims } : {}),
    ...(worktrees !== undefined ? { worktrees } : {}),
  };
}

// Imported at the end so the lines above keep their numbers.
import { noteFilesThatCome } from "./edit-history-recorder.js";
import type { ChatPermissionMode } from "./operator-state.js";
import type { TeamWriting } from "./writing-team.js";
import { commandsAreKeptOutOf } from "./shell-confinement-posture.js";
