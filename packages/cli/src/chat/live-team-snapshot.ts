/**
 * Bounded, sanitized snapshot of live and recently-ended agent teams in this chat.
 *
 * Used in two places:
 *   1. `society_status` tool (`live` field) for zero-latency inspection.
 *   2. Non-durable turn context (`OWN_LIST`) injected when teams are running or the person asks
 *      about recent team status/failures — so Omega answers mid-swarm questions immediately
 *      without waiting for running swarms to finish and without leaking secrets or raw outputs.
 */
import path from "node:path";
import { redactSecretValuesInText } from "@omega/core";
import type { ActiveWritingClaimSnapshot } from "./active-writing-claims.js";
import { redactSensitiveText } from "./local-diagnostics.js";
import { sanitizeExternalTerminalText } from "./terminal-text-sanitizer.js";
import {
  type AgentState,
  agentNow,
  agentStateOf,
  type JobKind,
  jobsOf,
} from "./tui/agent-groups.js";
import type { TeamBoards } from "./tui/team-boards.js";
import type { TeamHelper } from "./tui/team-rows.js";

export const MAX_LIVE_TEAMS = 6;
export const MAX_ACTIVE_AGENTS_PER_TEAM = 12;
export const MAX_FAILURES_PER_TEAM = 12;
export const DEFAULT_RECENT_TEAM_WINDOW_MS = 10 * 60_000;
const MAX_CONTEXT_CHARS = 2_400;

export interface LiveTeamAgentSnapshot {
  readonly name: string;
  readonly state: AgentState;
  readonly file?: string;
  readonly action?: string;
  readonly reason?: string;
  readonly elapsedSeconds?: number;
  readonly tries?: number;
}

export interface LiveTeamJobSnapshot {
  readonly id: string;
  readonly kind: JobKind;
  readonly name: string;
  readonly about: string;
  readonly running: boolean;
  readonly counts: {
    readonly all: number;
    readonly working: number;
    readonly waiting: number;
    readonly needsYou: number;
    readonly done: number;
    readonly failed: number;
    readonly stopped: number;
  };
  readonly elapsedSeconds: number;
  readonly writingFiles?: readonly string[];
  readonly active: readonly LiveTeamAgentSnapshot[];
  readonly recentFailures: readonly LiveTeamAgentSnapshot[];
  readonly truncatedActive: number;
  readonly truncatedFailures: number;
}

export interface LiveTeamSnapshot {
  readonly generatedAt: number;
  readonly totals: {
    readonly runningTeams: number;
    readonly recentTeams: number;
    readonly agentsAll: number;
    readonly working: number;
    readonly waiting: number;
    readonly needsYou: number;
    readonly done: number;
    readonly failed: number;
    readonly stopped: number;
  };
  readonly teams: readonly LiveTeamJobSnapshot[];
  readonly activeWritingFiles: readonly string[];
}

export interface LiveTeamSnapshotOptions {
  readonly now?: number;
  readonly recentWindowMs?: number;
  readonly activeWritingClaims?: readonly ActiveWritingClaimSnapshot[];
}

const ABS_POSIX_PATH =
  /(?:^|(?<=[\s("'`,:=]))\/(?:Users|home|private|var|tmp|Volumes|etc|opt|srv|root)\/[^\s"'`,;)]+/gu;
const ABS_WIN_PATH = /(?:^|(?<=[\s("'`,:=]))[A-Za-z]:\\[^\s"'`,;)]+/gu;

function stripAbsolutePaths(value: string): string {
  return value
    .replace(ABS_POSIX_PATH, (match) => path.posix.basename(match.replace(/\/+$/u, "")) || "file")
    .replace(ABS_WIN_PATH, (match) => path.win32.basename(match.replace(/\\+$/u, "")) || "file");
}

function cleanText(raw: string, maxChars: number): string {
  const safe = stripAbsolutePaths(
    redactSecretValuesInText(redactSensitiveText(sanitizeExternalTerminalText(raw))),
  )
    .replace(/\s+/gu, " ")
    .trim();
  return safe.length <= maxChars ? safe : `${safe.slice(0, Math.max(1, maxChars - 1))}…`;
}

function cleanFilePath(raw: string): string {
  const normalized = raw.replaceAll("\\", "/").trim();
  const stripped = stripAbsolutePaths(
    redactSecretValuesInText(redactSensitiveText(sanitizeExternalTerminalText(normalized))),
  ).replace(/^\.\//u, "");
  return stripped.length <= 80 ? stripped : stripped.slice(-80);
}

/** Never echo unvalidated agent prose from `could not` into Omega's own list. */
function safeFailureReason(helper: TeamHelper): string {
  if (helper.end === "could not") {
    return "reported it could not complete its part";
  }
  if (helper.reason !== undefined && helper.reason.trim() !== "") {
    return cleanText(helper.reason, 120);
  }
  switch (helper.end) {
    case "failed":
      return "failed";
    case "stopped":
      return "stopped";
    case "no end":
      return "ended without a final report";
    case "unconfirmed":
      return "ended before confirming its result";
    case "not begun":
      return "did not start before the team ended";
    default:
      return "failed";
  }
}

function elapsedSec(startedAt: number | undefined, endedAt: number | undefined, now: number): number {
  if (startedAt === undefined || !Number.isFinite(startedAt)) return 0;
  return Math.max(0, Math.round(((endedAt ?? now) - startedAt) / 1000));
}

function agentSnapshot(helper: TeamHelper, now: number, includeReason: boolean): LiveTeamAgentSnapshot {
  const state = agentStateOf(helper);
  const action = helper.end === undefined ? agentNow(helper) : undefined;
  const elapsed = elapsedSec(helper.begunAt ?? helper.handedAt, helper.endedAt, now);
  return {
    name: cleanText(helper.name || helper.file || helper.id, 60),
    state,
    ...(helper.file !== undefined && helper.file.trim() !== ""
      ? { file: cleanFilePath(helper.file) }
      : {}),
    ...(action !== undefined && action.trim() !== "" ? { action: cleanText(action, 100) } : {}),
    ...(includeReason ? { reason: safeFailureReason(helper) } : {}),
    elapsedSeconds: elapsed,
    ...(helper.tries !== undefined && helper.tries > 1 ? { tries: helper.tries } : {}),
  };
}

/** Builds a bounded, sanitized snapshot of active and recently ended teams from `TeamBoards`. */
export function buildLiveTeamSnapshot(
  boards: TeamBoards,
  options: LiveTeamSnapshotOptions = {},
): LiveTeamSnapshot | undefined {
  const now = options.now ?? Date.now();
  const recentWindowMs = options.recentWindowMs ?? DEFAULT_RECENT_TEAM_WINDOW_MS;
  const claims = options.activeWritingClaims ?? [];
  const claimById = new Map(claims.map((claim) => [claim.id, claim]));
  const rawTeams: LiveTeamJobSnapshot[] = [];

  for (const board of boards.boards) {
    if (!board.exists) continue;
    for (const job of jobsOf(board)) {
      if (job.kind === "command") continue;
      const running = job.endedAt === undefined;
      if (!running && job.endedAt !== undefined && now - job.endedAt > recentWindowMs) {
        continue;
      }
      const helpers = [...job.agents()];
      const activeHelpers: TeamHelper[] = [];
      const failedHelpers: TeamHelper[] = [];
      const besideIds = new Set<string>();
      for (const helper of helpers) {
        if (helper.beside !== undefined) besideIds.add(helper.beside);
        const state = agentStateOf(helper);
        if (state === "needs you" || state === "working" || state === "stopping" || state === "waiting") {
          activeHelpers.push(helper);
        } else if (state === "failed" || state === "stopped") {
          failedHelpers.push(helper);
        }
      }
      // Prioritize needs-you and working before waiting so active work always shows first.
      const activeOrder: Record<string, number> = {
        "needs you": 0,
        working: 1,
        stopping: 2,
        waiting: 3,
      };
      activeHelpers.sort(
        (a, b) =>
          (activeOrder[agentStateOf(a)] ?? 9) - (activeOrder[agentStateOf(b)] ?? 9) ||
          (b.begunAt ?? b.handedAt) - (a.begunAt ?? a.handedAt),
      );
      failedHelpers.sort((a, b) => (b.endedAt ?? b.heardAt) - (a.endedAt ?? a.heardAt));

      const matchedWritingFiles = [
        ...new Set(
          [...besideIds]
            .flatMap((id) => claimById.get(id)?.files ?? [])
            .map(cleanFilePath),
        ),
      ].slice(0, 24);

      rawTeams.push({
        id: cleanText(job.id, 64),
        kind: job.kind,
        name: cleanText(job.name || job.about || "team", 64),
        about: cleanText(job.about, 100),
        running,
        counts: {
          all: job.numbers.all,
          working: job.numbers.working + (job.numbers.again ?? 0),
          waiting: job.numbers.waiting,
          needsYou: job.numbers.needsYou,
          done: job.numbers.done,
          failed: job.numbers.failed,
          stopped: job.numbers.stopped,
        },
        elapsedSeconds: elapsedSec(job.startedAt, job.endedAt, now),
        ...(matchedWritingFiles.length > 0 ? { writingFiles: matchedWritingFiles } : {}),
        active: activeHelpers
          .slice(0, MAX_ACTIVE_AGENTS_PER_TEAM)
          .map((helper) => agentSnapshot(helper, now, false)),
        recentFailures: failedHelpers
          .slice(0, MAX_FAILURES_PER_TEAM)
          .map((helper) => agentSnapshot(helper, now, true)),
        truncatedActive: Math.max(0, activeHelpers.length - MAX_ACTIVE_AGENTS_PER_TEAM),
        truncatedFailures: Math.max(0, failedHelpers.length - MAX_FAILURES_PER_TEAM),
      });
    }
  }

  const activeWritingFiles = [
    ...new Set(claims.flatMap((claim) => claim.files).map(cleanFilePath)),
  ].slice(0, 24);

  if (rawTeams.length === 0 && activeWritingFiles.length === 0) {
    return undefined;
  }

  // Running teams first (most active/newest), then recently ended teams.
  rawTeams.sort((a, b) => Number(b.running) - Number(a.running));
  const teams = rawTeams.slice(0, MAX_LIVE_TEAMS);

  const totals = {
    runningTeams: teams.filter((team) => team.running).length,
    recentTeams: teams.filter((team) => !team.running).length,
    agentsAll: teams.reduce((sum, team) => sum + team.counts.all, 0),
    working: teams.reduce((sum, team) => sum + team.counts.working, 0),
    waiting: teams.reduce((sum, team) => sum + team.counts.waiting, 0),
    needsYou: teams.reduce((sum, team) => sum + team.counts.needsYou, 0),
    done: teams.reduce((sum, team) => sum + team.counts.done, 0),
    failed: teams.reduce((sum, team) => sum + team.counts.failed, 0),
    stopped: teams.reduce((sum, team) => sum + team.counts.stopped, 0),
  };

  return {
    generatedAt: now,
    totals,
    teams,
    activeWritingFiles,
  };
}

const TEAM_STATUS_QUESTION =
  /\b(?:why\s+did\b.*\bfail(?:ed|s|ing|ure)?|which\b.*\bfail(?:ed|s)?|what\s+failed|failed\s+agents?|few\s+failed|some\s+failed|any\s+fail(?:ed|ures?)|status|progress|how\s+far|how\s+many\s+(?:done|left|failed|running|working)|what\s+(?:is|are)\b.*\bdoing|who\s+is\s+(?:working|running|stuck|failed)|still\s+(?:working|running)|update\s+on|check\s+on)\b/iu;

/** True when a user message is asking about running/failed agents or team progress. */
export function isTeamStatusQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > 400) return false;
  return TEAM_STATUS_QUESTION.test(trimmed);
}

/** Inject compact live team state whenever teams are running, or when the user asks about recently ended teams. */
export function shouldInjectLiveTeamContext(
  snapshot: LiveTeamSnapshot | undefined,
  text: string,
): boolean {
  if (snapshot === undefined) return false;
  if (snapshot.totals.runningTeams > 0 || snapshot.activeWritingFiles.length > 0) return true;
  return snapshot.totals.recentTeams > 0 && isTeamStatusQuestion(text);
}

/** Compact, bounded Omega own-list context for mid-swarm questions. */
export function formatLiveTeamContext(snapshot: LiveTeamSnapshot): string {
  const lines: string[] = [
    "Live agent team board (authoritative snapshot from Omega — answer questions about agent status, active work, or failures directly from this snapshot without waiting for running teams to finish and without starting duplicate teams):",
  ];
  for (const team of snapshot.teams) {
    const state = team.running ? "running" : "ended";
    const parts = [
      `${team.counts.done}/${team.counts.all} done`,
      ...(team.counts.working > 0 ? [`${team.counts.working} working`] : []),
      ...(team.counts.waiting > 0 ? [`${team.counts.waiting} waiting`] : []),
      ...(team.counts.needsYou > 0 ? [`${team.counts.needsYou} needs approval`] : []),
      ...(team.counts.failed > 0 ? [`${team.counts.failed} failed`] : []),
      ...(team.counts.stopped > 0 ? [`${team.counts.stopped} stopped`] : []),
      `${team.elapsedSeconds}s`,
    ];
    lines.push(`- ${team.name} (${state}: ${parts.join(", ")})`);
    if (team.recentFailures.length > 0) {
      const failedList = team.recentFailures
        .map((agent) => {
          const label =
            agent.file !== undefined && agent.file !== agent.name
              ? `${agent.name} (${agent.file})`
              : agent.name;
          return `${label}: ${agent.reason ?? agent.state}`;
        })
        .join("; ");
      const more = team.truncatedFailures > 0 ? ` (+${team.truncatedFailures} more)` : "";
      lines.push(`  Failed/stopped: ${failedList}${more}`);
    }
    if (team.active.length > 0) {
      const activeList = team.active
        .map((agent) => {
          const detail = agent.action ?? agent.state;
          const fileSuffix =
            agent.file !== undefined && !agent.name.includes(agent.file) && !detail.includes(agent.file)
              ? ` [${agent.file}]`
              : "";
          return `${agent.name}${fileSuffix} (${detail}, ${agent.elapsedSeconds ?? 0}s)`;
        })
        .join("; ");
      const more = team.truncatedActive > 0 ? ` (+${team.truncatedActive} more)` : "";
      lines.push(`  Active: ${activeList}${more}`);
    }
  }
  if (snapshot.activeWritingFiles.length > 0) {
    lines.push(
      `Active writing-team files (isolated copy — do NOT edit these in the main chat while the team runs): ${snapshot.activeWritingFiles.join(", ")}`,
    );
  }
  lines.push(
    "Running teams continue in the background while you reply. Answer the user immediately and accurately; do not wait for running teams and do not call delegate_to_society again for the same work.",
  );
  const full = lines.join("\n");
  return full.length <= MAX_CONTEXT_CHARS
    ? full
    : `${full.slice(0, MAX_CONTEXT_CHARS - 1)}…`;
}
