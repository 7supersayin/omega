/**
 * Society-chat CONTRACT (Phase 0) — the single seam between the society engine and the UI. The engine
 * (L2 adapter) emits `SocietyEvent`s; the pure reducer (L3) folds them into a `SocietyTree`; the UI (L4)
 * renders the tree. This file imports NOTHING from `@omega/core` (engine) or `ink` (ui) — that zero-import
 * boundary is what keeps UI ⇄ agent provably separated.
 */

/** Canonical lifecycle state shared by society trees, lanes and workflow rows.
 * `not_begun` is distinct from `stopped`: the former was never dispatched, while the
 * latter was interrupted after dispatch (or stopped during shutdown). `timed_out` is
 * distinct from a generic failure so the board can explain a deadline.
 */
export type SocietyWorkState =
  | "not_begun"
  | "running"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "stopped";

/** Legacy tree status kept for callers that consume the original `ok` spelling. */
export type SocietyStatus = "running" | "ok" | "failed" | "timed_out" | "stopped" | "not_begun";

/** Convert the canonical state to the short label used by board/status surfaces. */
export function societyWorkStateLabel(state: SocietyWorkState): string {
  switch (state) {
    case "not_begun": return "not begun";
    case "timed_out": return "timed out";
    case "succeeded": return "done";
    default: return state;
  }
}

export type SocietyControlAction =
  | "paused"
  | "resumed"
  | "held"
  | "released"
  | "steered"
  | "stopping"
  | "stopped"
  | "abandoned";

/**
 * One progress event from a society run. The adapter emits these as the engine works; the UI consumes only
 * these. (Phase-A engine streams `plan`/`agent.start`/`agent.end`/`rollup`/`final`; `agent.delta` carries live
 * narration; `agent.tool` fires per member tool call so each member row shows WHAT it is doing. The legacy
 * `tool` variant is kept for older logs/tests.)
 */
export type SocietyEvent =
  | { readonly kind: "plan"; readonly nodeId: string; readonly parentId?: string; readonly title: string; readonly at?: number }
  | { readonly kind: "agent.start"; readonly nodeId: string; readonly agentId: string; readonly label: string; readonly task?: string; readonly at?: number }
  | { readonly kind: "agent.delta"; readonly nodeId: string; readonly agentId: string; readonly text: string }
  | { readonly kind: "agent.control"; readonly nodeId: string; readonly action: SocietyControlAction; readonly actor: string; readonly scope: string; readonly taskId?: string; readonly reason: string; readonly at?: number }
  | { readonly kind: "tool"; readonly nodeId: string; readonly agentId: string; readonly name: string; readonly state: SocietyStatus; readonly detail?: string }
  | { readonly kind: "agent.tool"; readonly nodeId: string; readonly agentId: string; readonly toolName: string; readonly ok: boolean; readonly executed?: boolean; readonly at?: number }
  | { readonly kind: "agent.end"; readonly nodeId: string; readonly agentId: string; readonly ok: boolean; readonly summary?: string; readonly at?: number; readonly attempts?: number; /** Why it failed, when that was its time limit or that it never began. */ readonly reason?: ChildEndReason }
  // A member DMs a peer over the open mesh — the cooperation the glass-box view exists to show. Delivered
  // only (a blocked send never becomes an event). `crossNode` flags a message that crossed team boundaries.
  | { readonly kind: "mesh"; readonly from: string; readonly to: string; readonly content: string; readonly crossNode?: boolean; readonly at?: number }
  | { readonly kind: "rollup"; readonly nodeId: string; readonly summary: string }
  // A node's execution check (`verifyNode`) gave its verdict, passed on as the check returned it.
  | { readonly kind: "check"; readonly nodeId: string; readonly ok: boolean; readonly verified?: boolean; readonly reason?: string }
  | { readonly kind: "final"; readonly text: string } | SocietyWorktreeEvent;

/**
 * The execution check's reason for an answer with no runnable block in it: there was nothing to run, so the answer is
 * not penalised and is never shown as unverified (its verdict is `{ ok: true, verified: false }` with this reason).
 */
export const NOTHING_RUNNABLE_REASON = "no executable artifact — unverified (not penalised)";

/** A node whose answer held a runnable block that its latest execution check did not run, with the check's reason. */
export interface SocietyUnverifiedAnswer {
  readonly nodeId: string;
  readonly reason: string;
}

/** One folded member→member mesh message, retained on the tree for the live "watch them talk" view. */
export interface SocietyMeshLine {
  readonly from: string;
  readonly to: string;
  readonly content: string;
  readonly crossNode?: boolean;
  readonly at?: number;
}

export interface SocietyTreeAgent {
  readonly id: string;
  readonly label: string;
  readonly status: SocietyStatus;
  /** Canonical lifecycle state for cross-surface rendering. */
  readonly state?: SocietyWorkState;
  /** Latest activity line (newest delta / tool detail), for the live row. */
  readonly activity?: string;
  readonly toolCount: number;
  /** Name of the most recent tool this agent invoked — powers the per-member `⎿ <tool>` badge. Absent until one fires. */
  readonly lastTool?: string;
  /** Whether that most-recent tool call succeeded (so the badge can flag a failed call). */
  readonly lastToolOk?: boolean;
  /** Wall-clock (epoch ms) the agent started / finished — for live per-agent elapsed. Absent if unstamped. */
  readonly startedAt?: number;
  readonly endedAt?: number;
}

export interface SocietyTreeNode {
  readonly id: string;
  readonly parentId?: string;
  readonly title: string;
  readonly status: SocietyStatus;
  /** Canonical lifecycle state for cross-surface rendering. */
  readonly state?: SocietyWorkState;
  readonly agents: readonly SocietyTreeAgent[];
  readonly childIds: readonly string[];
}

export interface SocietyTree {
  readonly rootId?: string;
  readonly nodes: ReadonlyMap<string, SocietyTreeNode>;
  readonly totalAgents: number;
  readonly totalTools: number;
  /** Wall-clock (epoch ms) the society run started (the root `plan`) — for the live society-total elapsed. */
  readonly startedAt?: number;
  /** The single final answer once the run completes. */
  readonly final?: string;
  /** The recent tail of member→member mesh messages (bounded) — the live "watch them cooperate" feed. */
  readonly messages?: readonly SocietyMeshLine[];
  /**
   * The answers the execution check did not run, from each node's latest `check` (`verified: false` with any reason
   * but {@link NOTHING_RUNNABLE_REASON}). Absent when every check ran or found nothing to run.
   */
  readonly unverified?: readonly SocietyUnverifiedAnswer[];
}

export const EMPTY_SOCIETY_TREE: SocietyTree = { nodes: new Map(), totalAgents: 0, totalTools: 0 };

/** A member's attempts, merged into the `SocietyTreeAgent` declared above (declared here so the cited lines keep their numbers). */
export interface SocietyTreeAgent {
  /** Why it failed, when that was its time limit or that it never began; not there once it works again. */
  readonly endReason?: ChildEndReason;
  /** How many times the member started, when more than once: a failed member whose part was run again. */
  readonly attempts?: number;
}
import type { ChildEndReason } from "../chat/child-status.js";

/** The git worktree that an agent of a swarm works in, for the screen and for the one who started the swarm. */
export interface SocietyMemberWorktree {
  /** Where it is, or was: a worktree goes when its work is saved on the branch. */
  readonly worktreePath: string;
  readonly branch: string;
  /** What has become of its work so far. */
  readonly state: "working" | "saved" | "unchanged" | "merged" | "conflict" | "kept";
  /** The files that it has changed, from the top of the repository: the first {@link WORKTREE_FILES_TOLD} of them. */
  readonly changedFiles: readonly string[];
  readonly changedFileCount: number;
  /** As git says it: `3 files changed, 40 insertions(+), 2 deletions(-)`. Empty while it works, and when nothing changed. */
  readonly diffStat: string;
}
/** So many names of changed files go along with an agent. */
export const WORKTREE_FILES_TOLD = 50;

/** The worktree of a member, merged into the `SocietyTreeAgent` declared above (declared here so the cited lines keep their numbers). */
export interface SocietyTreeAgent {
  /** Absent for a member that only reads, and for one that works in the copy that it shares with others. */
  readonly worktree?: SocietyMemberWorktree;
}

/** A member's worktree was made, or its work was saved, merged or held back. */
export interface SocietyWorktreeEvent {
  readonly kind: "agent.worktree";
  readonly nodeId: string;
  readonly agentId: string;
  readonly worktree: SocietyMemberWorktree;
}
