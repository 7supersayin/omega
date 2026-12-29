/**
 * helper-searches.ts: the searches with `grep` and `rg` that a helper runs, in its own folder or in a copy of the person's.
 *
 * In the chat the gate notes the change for the next run (`keepSearchesFromSecrets`). A helper's gate and its runs have sandboxes of
 * their own, so here the sandbox puts the same exclusions in when the line runs, and says the same sentence.
 */
import type { LocalSandbox } from "@omega/core";
import { regExpTest } from "../own-fields.js";
import { changedSpawn } from "./approval-gate.js";
import { grepLeavesOut } from "./grep-leaves-out.js";
import { lineOf } from "./read-root-sandbox.js";
import { changesOfSearches, saysLeftOut } from "./yes-kinds.js";

/** `sandbox` with that. `isAsWritten`: the level at which nothing is changed, `full-access`. */
export function leavingSecretsOut<T extends LocalSandbox>(
  sandbox: T,
  root: string,
  isAsWritten: () => boolean = () => false,
): T {
  const run = sandbox.run.bind(sandbox);
  sandbox.run = async (command) => {
    const line = lineOf(command);
    if (isAsWritten() || !regExpTest(/grep|rg/u, line)) return run(command);
    const changes = changesOfSearches(root, line, command.cwd);
    if (changes.length === 0 || !(await grepLeavesOut())) return run(command);
    const own = changedSpawn(command, line, changes, command.args?.at(-1) === line);
    const changed = { ...command, command: own.command, args: [...own.args] };
    if ((await sandbox.inspectCommand(changed)).refusal !== undefined) return run(command);
    const result = await run(changed);
    const says = result.exitCode === 127 ? undefined : saysLeftOut(root, line, command.cwd);
    if (says === undefined) return result;
    command.onStderrChunk?.(`${says}\n`);
    const before =
      result.stderr === "" || result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}\n`;
    return { ...result, stderr: `${before}${says}\n` };
  };
  return sandbox;
}
