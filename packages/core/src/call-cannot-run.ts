/**
 * Why a call does not run: it cannot work, or the host program forbids it (at the end).
 *
 * A call that cannot work whatever anybody answers. A yes that does nothing is worse than no question, so such a call is not
 * asked about: it ends with the tool's own error at once. A host's gate says so with the posture below, and a tool of Omega's
 * own can say it by the arguments alone.
 */
import { declaredField } from "./declared-field.js";
import type { JsonObject, ToolApprovalDecision, ToolDefinition } from "./types.js";

/** The posture of such a decision: its reason is the tool's own error. */
export const CALL_ERROR = "call-error";

export function isCallError(decision: ToolApprovalDecision): boolean {
  const metadata = declaredField(decision, "metadata");
  return metadata != null && declaredField(metadata, "posture") === CALL_ERROR;
}

/** What such a call ends with: an error that the tool throws, or a value with the error in it that the tool returns. */
export interface CannotRun {
  readonly error: string;
  readonly returned?: JsonObject;
}
/** What a call with these arguments ends with when it cannot work, or undefined when it may. */
export type LookAtArguments = (args: JsonObject) => CannotRun | undefined;

// It stands on the tool's own `execute`, under a symbol key, and not on the tool: a host that puts an `execute` of its own
// around the tool decides itself what it runs, so its calls are asked about.
const LOOK: unique symbol = Symbol("omega.lookAtArguments");

/** Lets `execute` of a tool of Omega's own say what a call ends with, before anybody is asked about it. */
export function lookBeforeAsking(execute: ToolDefinition["execute"], look: LookAtArguments): void {
  Object.defineProperty(execute, LOOK, { value: look });
}

function lookOf(tool: ToolDefinition | undefined): LookAtArguments | undefined {
  const execute: unknown = tool === undefined ? undefined : declaredField(tool, "execute");
  return typeof execute === "function" && Object.hasOwn(execute, LOOK)
    ? (execute as unknown as { readonly [LOOK]: LookAtArguments })[LOOK]
    : undefined;
}

/** `wrapped`, whose `execute` runs the one of `tool`: what the tool says about a call holds for it as well. */
export function withLookOf(tool: ToolDefinition, wrapped: ToolDefinition): ToolDefinition {
  const look = lookOf(tool);
  if (look !== undefined) lookBeforeAsking(wrapped.execute, look);
  return wrapped;
}

/** The refusal of a call before anybody is asked, or undefined when it has to be asked about. */
export function refusedByArguments(
  tool: ToolDefinition | undefined,
  args: JsonObject,
): ToolApprovalDecision | undefined {
  try {
    const cannot = lookOf(tool)?.(args);
    if (cannot === undefined) return undefined;
    const { error, returned } = cannot;
    return {
      approved: false,
      reason: error,
      metadata: { posture: CALL_ERROR, ...(returned === undefined ? {} : { returned }) },
    };
  } catch {
    return undefined; // What cannot be said for certain is asked about.
  }
}

/** Later: the host reads its rules with the first call, so that a command which runs no tool does not wait for them. */
type Refusal = string | undefined | Promise<string | undefined>;

/**
 * What the host program forbids for every tool call of this process, such as a company's `tools.deny`. The cli sets it (tool-rules-in-force.ts there).
 *
 * Whatever runs a tool ends in `ToolRegistry.execute`: a chat, a helper, a served agent, the step of a workflow, a tool that calls another one. A rule that
 * is asked there has no way round it, and a surface that is built later cannot forget it.
 *
 * It lies on globalThis, because a project can bring a copy of this package of its own.
 */
interface HostToolRules {
  /** Why this call may not run; undefined when nothing forbids it. `root`: the folder that a path in it starts from. */
  refusesCall?: (toolName: string, input: unknown, root?: string) => Refusal;
  /** Why a page that was asked for at `from` may not lead to `to`. */
  refusesRedirect?: (to: string, from: string) => Refusal;
  /** What it keeps from everything that runs in a sandbox at `root`. Asked when the sandbox is made, and by each search. */
  keepsFrom?: (root: string) => KeptFiles | undefined;
}

/** Files that nothing in a sandbox may read, as `forbiddenPaths` and `forbiddenNames` of its policy have them. */
export interface KeptFiles {
  readonly paths: readonly string[];
  readonly names: readonly string[];
  /** Whether this file, a whole path, is one of them; also by a pattern that the two lists cannot say. */
  readonly keeps: (file: string) => boolean;
}

const host = ((globalThis as Record<symbol, unknown>)[Symbol.for("omega.tools.host-rules")] ??=
  {}) as HostToolRules;

export const refusedByHost = (toolName: string, input: unknown, root?: string): Refusal =>
  host.refusesCall?.(toolName, input, root);

export const redirectRefusedByHost = (to: string, from: string): Refusal =>
  host.refusesRedirect?.(to, from);

export const keptByHost = (root: string): KeptFiles | undefined => host.keepsFrom?.(root);

/** Before a page is asked for at all. Not only the tools for pages read one. */
export async function assertHostAllowsPage(url: string): Promise<void> {
  const refusal = await redirectRefusedByHost(url, url);
  if (refusal !== undefined) throw new Error(refusal);
}

/** The same for a page that a browser or another service read: that shows only where it ended. */
export const refusedEnd = (ended: string, asked: string): Refusal =>
  ended === asked ? undefined : redirectRefusedByHost(ended, asked);
