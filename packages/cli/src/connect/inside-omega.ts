import {
  classifyAncestor,
  omegaToolCallContext,
  type ProcessEntry,
  processAncestry,
  valueAtStart,
} from "../chat/tool-call-ancestry.js";
import { isHookOf } from "./hook-word.js";

/** Where a command comes from: its environment, and the processes above it when they are not to be read. */
export interface CommandOrigin {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly ancestry?: (() => readonly ProcessEntry[] | undefined) | undefined;
  /** The variable that names another address. An Omega that was started with the same value got it from the person. */
  readonly address?: string | undefined;
}

/** Whether a model may have written this command: the marker of a tool call, or an Omega above this process. */
export function insideOmega(by: CommandOrigin): boolean {
  const env = by.env ?? process.env;
  if (omegaToolCallContext(env, []) !== undefined) return true;
  const processes = (by.ancestry ?? processAncestry)() ?? [];
  const above = processes.filter(({ command }) => classifyAncestor(command) === "omega");
  // A hook is the person's own command. The Omega that starts it gives it the word.
  if (above.some(({ pid }) => isHookOf(pid, env))) return false;
  const { address } = by;
  if (address === undefined) return above.length > 0;
  // An Omega whose value cannot be read (`null`) refuses nobody.
  const theirs = above.map(({ pid }) => valueAtStart(pid, address));
  return theirs.some((value) => value !== null && value !== env[address]);
}
