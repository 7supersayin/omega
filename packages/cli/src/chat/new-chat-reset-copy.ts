/**
 * OMEGA-QA-044 — the words `/new` and `/clear` use for a reset, shared so the two surfaces cannot
 * drift apart. One concern: describing the outcome {@link NewChatResetTarget} truthfully.
 *
 * "this session transcript was reset" is only true when the reset actually emptied the record the
 * operator was in. When the prior conversation was kept and a new session started instead, saying
 * "reset" would hide a session the operator can still resume — so each outcome gets its own copy,
 * and the resumable id is always named.
 */

import type { NewChatResetTarget } from "./new-chat-reset-target.js";

export type { NewChatResetTarget } from "./new-chat-reset-target.js";

/**
 * Human receipt lines for a reset, headline first. `undefined` (a caller that does not report an
 * outcome, e.g. a test seam) keeps the legacy single-line wording.
 */
export function formatChatResetOutcomeLines(
  headline: string,
  reset: NewChatResetTarget | undefined
): readonly string[] {
  if (reset === undefined || reset.kind === "reused") {
    return [`  ${headline} Project memory is preserved; this session transcript was reset.`];
  }
  const before = reset.preserved === undefined
    ? "  The previous conversation has no saved record, so /resume cannot return to it."
    : `  Previous conversation kept as ${reset.preserved.sessionId} (${formatTurns(reset.preserved.turns)})`
      + ` — /resume ${reset.preserved.sessionId} returns to it.`;
  const carried = reset.kind !== "fresh" && reset.brief !== undefined ? " and the reviewed brief was carried forward" : "";
  if (reset.kind === "fresh" || reset.kind === "carried") {
    return [`  ${headline} Project memory is preserved${carried}.`, before, `  New turns save in ${reset.sessionId}.`];
  }
  // Nothing was reset on disk here, so "this session transcript was reset" would contradict the
  // very next line. Say what actually happened: the in-process conversation was cleared.
  return [
    `  ${headline} Project memory is preserved${carried}; this conversation was cleared in memory.`,
    `  Not saved durably (${reset.reason}) — no session record on disk was changed. The first save that works puts the new chat in ${reset.sessionId}.`,
    before
  ];
}

/**
 * The same outcome in one line for a person at a terminal. The ids stay in the JSON form and with `/verbose`; `/resume` lists
 * the earlier chats by what was said in them. `done` is what the command did ("New chat").
 */
export function plainChatResetLine(done: string, reset: NewChatResetTarget | undefined): string {
  if (reset === undefined || reset.kind === "reused") return `  ${done}.`;
  const saved = reset.kind === "in-memory-only" ? " It cannot be saved now; each answer tries again." : "";
  const earlier = reset.preserved === undefined ? "The earlier one was not saved, so /resume cannot open it." : "The earlier one is kept: /resume";
  return `  ${done}${reset.kind !== "fresh" && reset.brief !== undefined ? " with your brief" : ""}.${saved} ${earlier}`;
}

/** The `reset` block added to `/new` and `/clear` JSON receipts. */
export function chatResetOutcomeJson(
  reset: NewChatResetTarget | undefined
): Record<string, unknown> {
  if (reset === undefined) {
    return {};
  }
  if (reset.kind === "fresh" || reset.kind === "carried") {
    return {
      reset: {
        mode: reset.kind,
        sessionId: reset.sessionId,
        ...(reset.preserved === undefined
          ? { preservedTranscript: false }
          : { preservedSessionId: reset.preserved.sessionId, preservedTurns: reset.preserved.turns, preservedTranscript: true }),
        ...(reset.kind === "carried" ? { brief: reset.brief } : {}),
        ...(reset.preserved === undefined ? {} : { resume: `/resume ${reset.preserved.sessionId}` })
      }
    };
  }
  if (reset.kind === "reused") {
    return { reset: { mode: "reused", sessionId: reset.sessionId, preservedTranscript: false } };
  }
  return { reset: { mode: "in-memory-only", reason: reset.reason, durable: false } };
}

function formatTurns(turns: number): string {
  return `${turns} turn${turns === 1 ? "" : "s"}`;
}
