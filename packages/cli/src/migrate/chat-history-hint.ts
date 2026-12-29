import { homedir } from "node:os";
import { hasForeignSessionFiles, SESSION_IMPORT_SOURCES } from "../chat/session-import.js";
import type { MigrationSourceId } from "./types.js";

const TOOL = { "claude-code": "Claude Code", codex: "Codex" } as const;

/** For a person with no settings to bring over: which tools have chats here, and the command that brings those. */
export function chatHistoryHints(
  env: NodeJS.ProcessEnv,
  only?: readonly MigrationSourceId[],
): readonly string[] {
  const home = env["HOME"] ?? homedir();
  return SESSION_IMPORT_SOURCES.filter((source) => only === undefined || only.includes(source))
    .filter((source) => hasForeignSessionFiles(source, { home, homeExplicit: false, env }))
    .map(
      (source) =>
        `${TOOL[source]} has chats on this computer. To bring those of this folder into Omega, run: omega sessions import --from ${source} (--all takes every folder, --dry-run only shows them)`,
    );
}
