import {
  classifyAncestor,
  omegaToolCallContext,
  type ProcessEntry,
  processAncestry,
  valueAtStart,
} from "../chat/tool-call-ancestry.js";
import path from "node:path";
import { HOOK_WORD_ENV, isHookOf } from "./hook-word.js";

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

/** The Omega folder that this process was started with; undefined where that cannot be read. */
function homeAtStart(pid: number): string | undefined {
  const named = valueAtStart(pid, "OMEGA_HOME");
  if (named === null) return undefined;
  if (named?.trim()) return path.resolve(named.trim());
  const home = valueAtStart(pid, "HOME");
  return home ? path.join(home, ".omega") : undefined;
}

/**
 * Whether the word that this command has as a hook is from the Omega above it: made with the key in the folder that Omega was started with, and not in
 * one that the command names itself. True without such a word; undefined where the folder cannot be read.
 */
export function isTheirHook(env: NodeJS.ProcessEnv): boolean | undefined {
  if (!env[HOOK_WORD_ENV]) return true;
  const above = (processAncestry() ?? []).filter(({ command }) => classifyAncestor(command) === "omega");
  if (above.length === 0) return true;
  const homes = new Set(above.map(({ pid }) => homeAtStart(pid)));
  const [OMEGA_HOME] = homes;
  if (homes.size > 1) return false;
  if (OMEGA_HOME === undefined) return undefined;
  const places = [{ ...env, OMEGA_HOME }, { ...env, OMEGA_HOME, OMEGA_PROFILE: "" }];
  return above.some(({ pid }) => places.some((place) => isHookOf(pid, place)));
}
