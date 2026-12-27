/**
 * Durable session goal, rules/side-notes, and long-horizon checkpoint state.
 *
 * Persisted in session record metadata (`chatGoalCheckpoint`) so closing and reopening Omega
 * mid-horizon or after an overnight run NEVER loses the original goal, user rules, progress,
 * or completed vs remaining work — and offers clean continuation without ever auto-starting
 * a paid turn on reopen.
 */
import type { JsonObject, JsonValue } from "@omega/core";
import { ownField } from "../own-fields.js";
import type { GoalLoopBudget, GoalLoopStopReason } from "./goal-loop.js";
import { sanitizeExternalTerminalText } from "./terminal-text-sanitizer.js";

export const CHAT_GOAL_CHECKPOINT_METADATA_KEY = "chatGoalCheckpoint" as const;
export const CHAT_GOAL_CHECKPOINT_PROTOCOL = "omega-chat-goal-checkpoint/v1" as const;

const MAX_DISPLAY_GOAL_CHARS = 240;
const MAX_SUMMARY_CHARS = 280;
const MAX_SIDE_NOTES = 12;
const MAX_FILES_CHANGED = 50;

const VALID_STOP_REASONS: ReadonlySet<GoalLoopStopReason> = new Set([
  "objective-met",
  "objective-unverified",
  "objective-unchecked",
  "blocked",
  "max-iterations",
  "token-budget",
  "stalled",
  "nothing-new",
  "turn-failed",
  "stopped",
  "interrupted",
]);

export type PersistedGoalLoopStatus = "paused" | "completed" | "stopped";

export interface PersistedGoalLoopCheckpoint {
  readonly objective: string;
  readonly budget: GoalLoopBudget;
  readonly iterationsCompleted: number;
  readonly tokensSpent: number;
  readonly status: PersistedGoalLoopStatus;
  readonly stopReason: GoalLoopStopReason;
  readonly startedAt?: string;
  readonly updatedAt: string;
  readonly completedWork?: string;
  readonly remainingWork?: string;
  readonly filesChanged?: readonly string[];
  readonly stepsCompleted?: number;
}

export interface PersistedSessionGoalState {
  readonly protocol: typeof CHAT_GOAL_CHECKPOINT_PROTOCOL;
  /** Passive session goal set via `/goal <text>`. */
  readonly passiveGoal?: string;
  /** Standing rules/notes set via `/side <note>`. */
  readonly sideNotes?: readonly string[];
  /** Long-horizon `/goal run` checkpoint (always restored paused/stopped — never auto-started). */
  readonly loop?: PersistedGoalLoopCheckpoint;
}

/** True when `state` holds any persisted goal, rule, or checkpoint worth storing. */
export function hasPersistedSessionGoalState(
  state: PersistedSessionGoalState | undefined,
): boolean {
  if (state === undefined) return false;
  return (
    (state.passiveGoal !== undefined && state.passiveGoal.length > 0) ||
    (state.sideNotes !== undefined && state.sideNotes.length > 0) ||
    state.loop !== undefined
  );
}

/** True when a restored goal loop can be cleanly continued where it left off. */
export function isResumableGoalCheckpoint(
  loop: PersistedGoalLoopCheckpoint | undefined,
): loop is PersistedGoalLoopCheckpoint {
  return (
    loop !== undefined &&
    loop.objective.length > 0 &&
    loop.status !== "completed" &&
    loop.stopReason !== "objective-met"
  );
}

/** Strip terminal control sequences and internal goal sentinels without truncating instructions. */
export function cleanGoalInstructionText(text: string): string {
  return sanitizeExternalTerminalText(text)
    .replace(/\[\[goal-(?:met|blocked)\]\]/giu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Clean, bounded one-line text for display summaries (never used to truncate stored goals/rules). */
export function cleanGoalSummaryText(text: string, maxChars = MAX_SUMMARY_CHARS): string {
  const cleaned = cleanGoalInstructionText(text);
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/** Extract a concise factual summary from the latest settled goal turn reply. */
export function summarizeGoalReply(assistantText: string): string | undefined {
  const paragraphs = assistantText
    .replace(/\[\[goal-(?:met|blocked)\]\]/giu, "")
    .split(/\r?\n\s*\r?\n/u)
    .map((part) => cleanGoalSummaryText(part, MAX_SUMMARY_CHARS))
    .filter((part) => part.length > 0);
  if (paragraphs.length === 0) return undefined;
  return paragraphs[0];
}

/** Deduplicate and bound the list of changed file paths stored in a goal checkpoint. */
export function normalizeGoalFilesChanged(files: readonly string[]): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of files) {
    const cleaned = cleanGoalSummaryText(raw, 200);
    if (cleaned.length === 0 || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_FILES_CHANGED) break;
  }
  return out;
}

/** Serialize a `PersistedSessionGoalState` into plain JSON-safe metadata (or null to clear). */
export function serializeSessionGoalState(
  state: PersistedSessionGoalState | undefined,
): JsonObject | null {
  if (!hasPersistedSessionGoalState(state) || state === undefined) return null;
  const out: Record<string, JsonValue> = {
    protocol: CHAT_GOAL_CHECKPOINT_PROTOCOL,
  };
  if (state.passiveGoal !== undefined && state.passiveGoal.length > 0) {
    const passiveGoal = cleanGoalInstructionText(state.passiveGoal);
    if (passiveGoal.length > 0) out.passiveGoal = passiveGoal;
  }
  if (state.sideNotes !== undefined && state.sideNotes.length > 0) {
    const notes = state.sideNotes
      .map((note) => cleanGoalInstructionText(note))
      .filter((note) => note.length > 0)
      .slice(0, MAX_SIDE_NOTES);
    if (notes.length > 0) out.sideNotes = notes;
  }
  if (state.loop !== undefined && state.loop.objective.trim().length > 0) {
    const objective = cleanGoalInstructionText(state.loop.objective);
    if (objective.length > 0) {
      const budget: Record<string, JsonValue> = {};
      if (
        typeof state.loop.budget.maxIterations === "number" &&
        Number.isFinite(state.loop.budget.maxIterations)
      ) {
        budget.maxIterations = Math.max(1, Math.floor(state.loop.budget.maxIterations));
      }
      if (
        typeof state.loop.budget.maxTokens === "number" &&
        Number.isFinite(state.loop.budget.maxTokens)
      ) {
        budget.maxTokens = Math.max(1, Math.floor(state.loop.budget.maxTokens));
      }
      const loopObj: Record<string, JsonValue> = {
        objective,
        budget,
        iterationsCompleted: Math.max(0, Math.floor(state.loop.iterationsCompleted)),
        tokensSpent: Math.max(0, Math.floor(state.loop.tokensSpent)),
        status: state.loop.status,
        stopReason: state.loop.stopReason,
        updatedAt: state.loop.updatedAt,
      };
      if (state.loop.startedAt !== undefined) loopObj.startedAt = state.loop.startedAt;
      if (state.loop.completedWork !== undefined && state.loop.completedWork.length > 0) {
        loopObj.completedWork = cleanGoalSummaryText(state.loop.completedWork, MAX_SUMMARY_CHARS);
      }
      if (state.loop.remainingWork !== undefined && state.loop.remainingWork.length > 0) {
        loopObj.remainingWork = cleanGoalSummaryText(state.loop.remainingWork, MAX_SUMMARY_CHARS);
      }
      if (state.loop.filesChanged !== undefined && state.loop.filesChanged.length > 0) {
        const files = normalizeGoalFilesChanged(state.loop.filesChanged);
        if (files.length > 0) loopObj.filesChanged = [...files];
      }
      if (
        typeof state.loop.stepsCompleted === "number" &&
        Number.isFinite(state.loop.stepsCompleted) &&
        state.loop.stepsCompleted >= 0
      ) {
        loopObj.stepsCompleted = Math.floor(state.loop.stepsCompleted);
      }
      out.loop = loopObj;
    }
  }
  return Object.keys(out).length <= 1 ? null : out;
}

/** Validate and parse persisted session goal metadata, ignoring malformed or empty shapes. */
export function parseSessionGoalState(raw: unknown): PersistedSessionGoalState | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const passiveRaw = ownField(raw, "passiveGoal");
  const passiveCleaned = typeof passiveRaw === "string" ? cleanGoalInstructionText(passiveRaw) : "";
  const passiveGoal = passiveCleaned.length > 0 ? passiveCleaned : undefined;

  const notesRaw = ownField(raw, "sideNotes");
  const sideNotes = Array.isArray(notesRaw)
    ? notesRaw
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => cleanGoalInstructionText(entry))
        .filter((entry) => entry.length > 0)
        .slice(0, MAX_SIDE_NOTES)
    : undefined;

  const loop = parseGoalLoopCheckpoint(ownField(raw, "loop"));
  const parsed: PersistedSessionGoalState = {
    protocol: CHAT_GOAL_CHECKPOINT_PROTOCOL,
    ...(passiveGoal !== undefined ? { passiveGoal } : {}),
    ...(sideNotes !== undefined && sideNotes.length > 0 ? { sideNotes } : {}),
    ...(loop !== undefined ? { loop } : {}),
  };
  return hasPersistedSessionGoalState(parsed) ? parsed : undefined;
}

function parseGoalLoopCheckpoint(raw: unknown): PersistedGoalLoopCheckpoint | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const objectiveRaw = ownField(raw, "objective");
  if (typeof objectiveRaw !== "string") return undefined;
  const objective = cleanGoalInstructionText(objectiveRaw);
  if (objective.length === 0) return undefined;

  const budgetRaw = ownField(raw, "budget");
  const maxIterRaw =
    budgetRaw !== null && typeof budgetRaw === "object"
      ? ownField(budgetRaw, "maxIterations")
      : undefined;
  const maxTokRaw =
    budgetRaw !== null && typeof budgetRaw === "object"
      ? ownField(budgetRaw, "maxTokens")
      : undefined;
  const budget: GoalLoopBudget = {
    ...(typeof maxIterRaw === "number" && Number.isFinite(maxIterRaw) && maxIterRaw >= 1
      ? { maxIterations: Math.floor(maxIterRaw) }
      : {}),
    ...(typeof maxTokRaw === "number" && Number.isFinite(maxTokRaw) && maxTokRaw >= 1
      ? { maxTokens: Math.floor(maxTokRaw) }
      : {}),
  };

  const iterRaw = ownField(raw, "iterationsCompleted");
  const tokensRaw = ownField(raw, "tokensSpent");
  const statusRaw = ownField(raw, "status");
  const reasonRaw = ownField(raw, "stopReason");
  const updatedRaw = ownField(raw, "updatedAt");
  const startedRaw = ownField(raw, "startedAt");
  const completedRaw = ownField(raw, "completedWork");
  const remainingRaw = ownField(raw, "remainingWork");
  const filesRaw = ownField(raw, "filesChanged");
  const stepsRaw = ownField(raw, "stepsCompleted");

  const stopReason: GoalLoopStopReason =
    typeof reasonRaw === "string" && VALID_STOP_REASONS.has(reasonRaw as GoalLoopStopReason)
      ? (reasonRaw as GoalLoopStopReason)
      : "interrupted";
  const status: PersistedGoalLoopStatus =
    statusRaw === "completed" || statusRaw === "stopped" || statusRaw === "paused"
      ? statusRaw
      : stopReason === "objective-met"
        ? "completed"
        : "paused";

  const filesChanged = Array.isArray(filesRaw)
    ? normalizeGoalFilesChanged(
        filesRaw.filter((entry): entry is string => typeof entry === "string"),
      )
    : undefined;

  return {
    objective,
    budget,
    iterationsCompleted:
      typeof iterRaw === "number" && Number.isFinite(iterRaw) && iterRaw >= 0
        ? Math.floor(iterRaw)
        : 0,
    tokensSpent:
      typeof tokensRaw === "number" && Number.isFinite(tokensRaw) && tokensRaw >= 0
        ? Math.floor(tokensRaw)
        : 0,
    status,
    stopReason,
    ...(typeof startedRaw === "string" && startedRaw.length > 0 ? { startedAt: startedRaw } : {}),
    updatedAt:
      typeof updatedRaw === "string" && updatedRaw.length > 0
        ? updatedRaw
        : new Date(0).toISOString(),
    ...(typeof completedRaw === "string" && cleanGoalSummaryText(completedRaw).length > 0
      ? { completedWork: cleanGoalSummaryText(completedRaw) }
      : {}),
    ...(typeof remainingRaw === "string" && cleanGoalSummaryText(remainingRaw).length > 0
      ? { remainingWork: cleanGoalSummaryText(remainingRaw) }
      : {}),
    ...(filesChanged !== undefined && filesChanged.length > 0 ? { filesChanged } : {}),
    ...(typeof stepsRaw === "number" && Number.isFinite(stepsRaw) && stepsRaw >= 0
      ? { stepsCompleted: Math.floor(stepsRaw) }
      : {}),
  };
}

/**
 * Calm, factual reopen / morning summary rendered when restoring a session with a saved goal or checkpoint.
 * Never claims more than what was recorded, and offers explicit continuation without auto-starting.
 */
export function formatGoalReopenSummary(
  state: PersistedSessionGoalState | undefined,
  options: { readonly isOpenElsewhere?: boolean } = {},
): string | undefined {
  if (!hasPersistedSessionGoalState(state) || state === undefined) return undefined;
  const lines: string[] = [];

  if (state.loop !== undefined) {
    const { loop } = state;
    lines.push(`Goal: ${cleanGoalSummaryText(loop.objective, MAX_DISPLAY_GOAL_CHARS)}`);

    const progressParts: string[] = [];
    const roundsLabel = `${loop.iterationsCompleted} ${loop.iterationsCompleted === 1 ? "round" : "rounds"}`;
    if (loop.status === "completed") {
      progressParts.push(`Done after ${roundsLabel}`);
    } else if (loop.stopReason === "blocked") {
      progressParts.push(`Needs you after ${roundsLabel}`);
    } else {
      progressParts.push(`Paused after ${roundsLabel}`);
    }
    if (loop.stepsCompleted !== undefined && loop.stepsCompleted > 0) {
      progressParts.push(`${loop.stepsCompleted} ${loop.stepsCompleted === 1 ? "step" : "steps"}`);
    }
    if (loop.filesChanged !== undefined && loop.filesChanged.length > 0) {
      const shown = loop.filesChanged.slice(0, 3).join(", ");
      const extra = loop.filesChanged.length > 3 ? ` and ${loop.filesChanged.length - 3} more` : "";
      progressParts.push(
        `${loop.filesChanged.length} ${loop.filesChanged.length === 1 ? "file" : "files"} changed (${shown}${extra})`,
      );
    }
    lines.push(`Progress: ${progressParts.join(" · ")}`);

    if (loop.completedWork !== undefined) {
      lines.push(`Completed: ${loop.completedWork}`);
    }
    if (loop.status !== "completed") {
      const remaining = loop.remainingWork ?? defaultRemainingPhrase(loop.stopReason);
      lines.push(`Remaining: ${remaining}`);
    }
  } else if (state.passiveGoal !== undefined) {
    lines.push(`Goal: ${cleanGoalSummaryText(state.passiveGoal, MAX_DISPLAY_GOAL_CHARS)}`);
  }

  if (state.sideNotes !== undefined && state.sideNotes.length > 0) {
    const shownNotes = state.sideNotes.map((note) =>
      cleanGoalSummaryText(note, MAX_DISPLAY_GOAL_CHARS),
    );
    lines.push(`Rules kept: ${shownNotes.join(" · ")}`);
  }

  if (isResumableGoalCheckpoint(state.loop) && options.isOpenElsewhere !== true) {
    lines.push("Continue where you left off: run /goal resume or /continue.");
  }

  return lines.join("\n");
}

/** One-line shell reminder printed on exit when a goal is still in progress or saved. */
export function formatGoalExitLine(
  state: PersistedSessionGoalState | undefined,
): string | undefined {
  if (state === undefined) return undefined;
  const objective = isResumableGoalCheckpoint(state.loop)
    ? state.loop.objective
    : state.passiveGoal;
  if (objective === undefined || objective.length === 0) return undefined;
  const shown = cleanGoalSummaryText(objective, MAX_DISPLAY_GOAL_CHARS);
  return `Goal saved: ${shown} — reopen with omega --continue to pick up where you left off.\n`;
}

function defaultRemainingPhrase(reason: GoalLoopStopReason): string {
  switch (reason) {
    case "blocked":
      return "Waiting for your answer before continuing.";
    case "nothing-new":
      return "Paused because recent rounds changed nothing.";
    case "stalled":
      return "Paused because progress stalled.";
    case "max-iterations":
      return "Reached the round limit before finishing.";
    case "token-budget":
      return "Reached the token limit before finishing.";
    case "turn-failed":
      return "Stopped after the last turn failed.";
    case "objective-unchecked":
    case "objective-unverified":
      return "Final check did not finish yet.";
    case "stopped":
      return "Stopped by you before finishing.";
    default:
      return "Interrupted before finishing.";
  }
}
