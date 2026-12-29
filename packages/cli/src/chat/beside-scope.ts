/**
 * What a swarm that goes on beside the chat may do stays what it was when it began. The person writes the next message
 * meanwhile, changes the level or trusts the folder: none of that is meant for a swarm that began before. So each such
 * swarm runs in a scope, and whatever keeps something "for this message" gives the swarm the state of its own message.
 *
 * Nothing here allows anything. Outside such a swarm every function answers as if this file were not there.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ChatPermissionMode } from "./operator-state.js";

export type BesideEditMode = "refused" | "asked" | "allowed";

/** Frozen writing posture captured when a writing swarm is admitted beside the chat. */
export interface FrozenWritingScope {
  readonly id: string;
  readonly chatId?: string;
  readonly mode: BesideEditMode;
  readonly workspaceRoot: string;
  readonly allowedFiles: readonly string[];
  readonly folder?: string;
  readonly folderName?: string;
  readonly folderKnown?: boolean;
  readonly disclosed?: boolean;
}

export interface BesideScope {
  /** Ends the swarm, and the questions of its agents with it: never the answer that is being written in the chat. */
  readonly signal: AbortSignal;
  readonly level: ChatPermissionMode;
  /** Whether the folder was trusted. */
  readonly trusted: boolean;
  /** The state of its message, by what keeps it. */
  readonly held: ReadonlyMap<KeepsForMessage, unknown>;
  /** How many of its agents may work at once, of the `wanted`: all living swarms of the chat share one number. */
  readonly room: (wanted: number) => number;
  /** What its runs are told and take from the chat (swarm-beside.ts). */
  readonly wiring: unknown;
  /** Frozen writing scope captured at admission for a beside writing team. */
  readonly writing?: FrozenWritingScope;
}

/** Keeps something until the person's next message, such as an answer or what was read. */
export interface KeepsForMessage {
  /** The state of now, which the next message then leaves as it is; `release` when the swarm is over. */
  hold(): { readonly held: unknown; readonly release: () => void };
}

const beside = new AsyncLocalStorage<BesideScope>();

export const besideNow = (): BesideScope | undefined => beside.getStore();

export const runBeside = <T>(scope: BesideScope, run: () => T): T => beside.run(scope, run);

/** The state that `keeper` holds for the swarm that asks; undefined for the chat itself. */
export const heldFor = <T>(keeper: KeepsForMessage): T | undefined =>
  beside.getStore()?.held.get(keeper) as T | undefined;

/** `wanted` for a swarm that holds the answer; what is left for one that goes on beside the chat. */
export const roomBeside = (wanted: number): number => besideNow()?.room(wanted) ?? wanted;

const FROM_STRICT: readonly ChatPermissionMode[] = ["plan", "default", "auto-edit", "full-access"];

/** The level that counts for whoever asks: for a swarm the stricter one of now and of its beginning. */
export function levelBeside(now: ChatPermissionMode): ChatPermissionMode {
  const { level } = besideNow() ?? { level: now };
  return FROM_STRICT.indexOf(level) < FROM_STRICT.indexOf(now) ? level : now;
}

/** The same for the trust in the folder. */
export const trustedBeside = (now: boolean): boolean => now && besideNow()?.trusted !== false;

const EDIT_STRICT: readonly BesideEditMode[] = ["refused", "asked", "allowed"];

/** Frozen writing scope for a beside writing swarm; undefined outside one. */
export const writingScopeBeside = (): FrozenWritingScope | undefined => besideNow()?.writing;

/** The edit posture for a writing swarm: always the stricter of its frozen admission posture and the current mode. */
export function editModeBeside(now: BesideEditMode): BesideEditMode {
  const frozen = besideNow()?.writing?.mode;
  if (frozen === undefined) return now;
  return EDIT_STRICT.indexOf(frozen) < EDIT_STRICT.indexOf(now) ? frozen : now;
}
