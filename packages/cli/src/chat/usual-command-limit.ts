/**
 * A model can start a command with `timeoutMs: 0`, which means without a limit. At a terminal the person sees it and stops it with
 * Esc. In a script (`-p`, `--json`, a pipe) nobody does, and a server in the foreground made a chat that never ended. There 0 is
 * read as if the model had named no limit. A limit that it names, however long, counts as before.
 */
import type { ToolDefinition } from "@omega/core";
import { ownField } from "../own-fields.js";

type Input = Parameters<ToolDefinition["execute"]>[0];
const RUNS_COMMANDS: ReadonlySet<string> = new Set(["shell", "terminal_exec"]);

export function withUsualLimit(toolName: string, input: Input): Input {
  if (!RUNS_COMMANDS.has(toolName) || ownField(input, "timeoutMs") !== 0) return input;
  const { timeoutMs: _none, ...rest } = input;
  return rest;
}
