/**
 * A trusted folder where a check of the project is gone or has changed, and the person said "Yes, but ask me before each
 * change", in the two programs that can ask nobody: `omega web` and `omega code-worker`. There only Omega's tools that read
 * go on. Every command, every change of a file and every other tool is refused, without a look at what it would do.
 */
import type { ToolApprovalRequest, ToolCall, ToolDefinition } from "@omega/core";
import { ownField } from "../own-fields.js";
import { vouchedReadOnly } from "./approval-tool-source.js";
import { isGuardMissing, resolveDirectoryKey } from "./directory-trust.js";
// It tells `isGuardMissing` which checks of a folder run.
import "./lifecycle-hooks.js";
import { ReducedDirectoryRunStopped, reducedRoutedCallKind } from "./reduced-run-stop.js";
import { TRUST_DIRECTORY_COMMAND } from "./unattended-trust-gate.js";

interface Folder {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
}
type Requirement = (tool: ToolDefinition | undefined, call: ToolCall) => string | undefined;

const inWords = (who: string, so: string, folder: Folder): string =>
  `a check that this project ran before each step or message is gone or has changed, and ${who} chose "Yes, but ask me before each change". Nobody here can answer, so ${so}. To let it do more, say yes to the folder as it is now: run \`${TRUST_DIRECTORY_COMMAND}\` in ${resolveDirectoryKey(folder.workspaceRoot)}.`;

/** The one line that both programs print at their start in such a folder. */
export const askedFirstNotice = (surface: string, folder: Folder): string | undefined =>
  isGuardMissing(folder)
    ? `${surface}: ${inWords("you", "Omega only reads files and runs no command", folder)}\n`
    : undefined;

/** What `omega web` tells the model there of a call that did not run. By "non-interactive" the page knows what to show of it (web-page-turn.ts). */
export const askedFirstRefusal = (toolName: string, folder: Folder): string | undefined =>
  isGuardMissing(folder)
    ? `Denied: ${inWords("the person", `${toolName} did not run (the page is non-interactive)`, folder)}`
    : undefined;

type Reads = (tool: ToolDefinition | undefined, call: ToolCall) => boolean;
/** On the page a tool that says so of itself counts only when it is Omega's own or written in code. */
const readsForSure: Reads = (tool, call) => vouchedReadOnly({ toolName: call.name, ...tool });
/** `omega code-worker` has no tools but its own. */
export const ownToolReads: Reads = (tool) => {
  const says = tool === undefined ? undefined : ownField(tool, "annotations");
  return says !== undefined && ownField(says, "readOnly") === true;
};

/** Both programs' `approvalRequired`: there each call of a tool that does more than read goes to their handler, whatever its own policy says. */
export function askedFirstRequirement(
  folder: Folder,
  otherwise: Requirement,
  reads = readsForSure,
): Requirement {
  return (tool, call) =>
    otherwise(tool, call) ??
    (reads(tool, call) || !isGuardMissing(folder)
      ? undefined
      : `${String(call.name)} does more than read.`);
}

/** The end of a run of `omega code-worker` at such a call: after a refusal it would go on, and end as if all was done. */
export function askedFirstStop(
  request: Pick<ToolApprovalRequest, "toolName" | "annotations">,
  folder: Folder,
  why: string,
): ReducedDirectoryRunStopped | undefined {
  if (!isGuardMissing(folder)) return undefined;
  const toolName = String(request.toolName);
  return new ReducedDirectoryRunStopped({
    toolName,
    kind: reducedRoutedCallKind(request) ?? "change",
    directory: resolveDirectoryKey(folder.workspaceRoot),
    why,
    says: `Stopped: ${inWords("you", `${toolName} did not run`, folder)}`,
  });
}
