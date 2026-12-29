/**
 * Which persisted conversation rows repaint when a session is resumed, and how.
 *
 * The controller steers the model mid-turn by pushing instructions into history as `role: "user"`
 * (progress/completion/verification gates, tool-convergence and budget guards, browser and
 * structured-row checks). They are persisted with the conversation, which is right — the model must
 * see them again — but a resume repainted every user row, so on `omega chat --continue` the
 * controller's notes to the model came back as the operator's own bubbles. A compaction fold's
 * summary is a user row too, and repainted as a wall the user never typed.
 * It repaints as a labelled summary row instead.
 *
 * Detection is by the exact bracketed headers those producers write (turn-progress-guard.ts,
 * live-controller.ts guard loop, browser-completion-guard.ts, structured-row checks, the post-answer
 * audits), never by a loose "starts with [" rule, so a user message such as `[1] fix the parser` or
 * `[draft] notes` repaints unchanged.
 */
import type { Message } from "@omega/core";
import { COMPACT_SUMMARY_HEADER, readableCompactSummary } from "../auto-compaction.js"; import { isChatPlanContextMessage } from "../plan-file.js"; import { sanitizeExternalTerminalText } from "../terminal-text-sanitizer.js";
import { providerFailureWords } from "../auth-error-hint.js";
import { chatFailedTurnOf } from "../session-controls.js"; import { withoutTeamResults } from "../team-results.js"; import { endOfTurn, withoutWorkList } from "../turn-work-done.js"; import { turnWorkOf } from "../turn-work.js"; import { lastWithoutAnswer, turnToGoOn, unansweredMessage } from "../../chat-steering.js"; import { typedWords } from "../steer-delivery.js";
import { plainNumber } from "./team-words.js";
import type { TuiMessage } from "./types.js";
import { filesOnScreen } from "../image-input.js";
const GOAL_START_SCAFFOLD = /^Standing objective: ([\s\S]+)\n\nThis is autonomous iteration \d+(?: of at most \d+)?\. /u;
const GOAL_ROUND_SCAFFOLD = /^Continue the standing objective: [\s\S]+\n\nThis is autonomous iteration \d+(?: of at most \d+)?\. /u;

const STEERING_HEADER_EXACT = new Set([
  "[tool convergence guard]",
  "[compute coverage check]",
  "[context budget guard]",
  "[source-diversity check]",
  "[automatic continuation context]",
  "[verified-answer retry]",
  "[response scope audit]",
  "[execution result reconciliation]",
  "[computed result fidelity guard]",
  "[candidate verification]",
  "[candidate resolution receipt boundary]",
  "[answer contract audit]",
  "[answer contract before execution]",
  "[browser aggregate entity-identity guard]",
  "[browser aggregate evidence requirement]",
  "[browser aggregate evidence requirement — no aggregatable table on this page]",
  "[browser aggregate provenance conflict]",
  "[browser aggregate requirement released — this page has no aggregatable table]",
  "[browser complete aggregate scope guard]",
  "[browser completion continuation]",
  "[browser completion critic: escalation]",
  "[browser completion critic: progress guard]",
  "[browser dashboard scope guard]",
  "[browser full-history scope guard]",
  "[browser semantic loop guard]",
  "[browser semantic loop guard: escalation]",
  "[browser table aggregate scope guard]",
  "[browser windowed aggregate scope guard]",
  "[implementation completion continuation]",
  "[implementation completion critic: escalation]",
  "[implementation completion critic: progress guard]",
  "[implementation completion gate]",
  "[implementation progress guard]",
  "[implementation progress guard: escalation]",
  "[implementation verification gate]",
  "[structured-row deadline audit]",
  "[structured-row evidence check]",
  "[structured-row mapping check]",
  "[structured-row retrieval progress]",
]);

/** What an earlier version took for such a header. A message of the person can begin like this too. */
const EARLIER_HEADER_FAMILY = /^\[(?:implementation|browser|structured-row|answer contract|candidate resolution) [^\]\n]*\]/u;

/** True for a controller instruction to the model that was stored as a user row. */
export function isRuntimeSteeringText(text: string): boolean {
  const head = text.trimStart();
  if (!head.startsWith("[")) return false;
  const close = head.indexOf("]");
  if (close < 0) return false;
  return STEERING_HEADER_EXACT.has(head.slice(0, close + 1));
}

/** True for a message of the person that an earlier version saved as an instruction of its own, for how it begins (`[browser bug] ...`). */
export function wasTakenForSteering(text: string): boolean {
  return EARLIER_HEADER_FAMILY.test(text.trimStart()) && !isRuntimeSteeringText(text);
}

function isCompactionSummary(text: string): boolean {
  return text.trimStart().startsWith(COMPACT_SUMMARY_HEADER);
}

/** The turns a summary row stands in for, when its fold recorded them (transcript-turns.ts `transcriptRowTurns`). */
export interface ResumedSummarySpan {
  readonly fromTurn?: number;
  readonly toTurn?: number;
  /** The turns the fold recorded it folded (transcript-turns.ts `compactedTurnsOf`), when it kept the count. */
  readonly foldedTurns?: number;
}

/** The row that {@link resumedConversationMessages} makes of how a turn ended that has no answer. */
export const isEndOfTurnRow = ({ id, role }: Pick<TuiMessage, "id" | "role">): boolean =>
  role === "system" && /^resumed-\d+-end$/u.test(id);

/** A summary row's label, in the words `/history` uses: `summary (turns 1–2)`, `summary (turn 1)`, or `summary`. */
export function compactionSummaryLabel(span: ResumedSummarySpan | undefined): string {
  if (span?.fromTurn === undefined || span.toTurn === undefined) return "summary";
  return span.fromTurn === span.toTurn ? `summary (turn ${span.fromTurn})` : `summary (turns ${span.fromTurn}–${span.toTurn})`;
}

/** Whether a stored row stands in the chat as a message of the person. */
export const isPaintedMessage = (message: Message): boolean =>
  message.role === "user" && typeof message.content === "string" && message.content.trim().length > 0 &&
  !isChatPlanContextMessage(message) && !isCompactionSummary(message.content) && !isRuntimeSteeringText(message.content) && !GOAL_ROUND_SCAFFOLD.test(message.content);

/**
 * The operator-facing repaint of a persisted conversation: the user/assistant exchange, without the
 * controller's steering rows. A compaction summary is a summary row: a system block
 * labelled with the turns it folded (`rowTurns[index]`, from `transcriptRowTurns`). A fenced summary shows its decoded
 * text under one short label; `compactionSummary.text` keeps the stored text. It is not a user turn.
 */
export function resumedConversationMessages(messages: readonly Message[], rowTurns?: readonly ResumedSummarySpan[], isAtWork = false, isOpenElsewhere = false): TuiMessage[] {
  const out: TuiMessage[] = [];
  const goesOnAt = turnToGoOn(messages)?.at;
  messages.forEach((message, index) => {
    if (message.role !== "user" && message.role !== "assistant") return;
    if (typeof message.content !== "string" || message.content.trim().length === 0) return;
    const id = `resumed-${index}`;
    if (message.role === "user" && isChatPlanContextMessage(message)) return;
    if (message.role === "user" && isCompactionSummary(message.content)) {
      const span = rowTurns?.[index];
      const label = compactionSummaryLabel(span);
      const summary = { label, text: message.content, ...(span?.foldedTurns !== undefined ? { turns: span.foldedTurns } : {}) };
      const readable = readableCompactSummary(message.content);
      out.push({ id, role: "system", text: readable === undefined ? `${label}\n${message.content}` : readableSummaryRowText(label, readable), compactionSummary: summary });
      return;
    }
    if (message.role === "user" && (isRuntimeSteeringText(message.content) || GOAL_ROUND_SCAFFOLD.test(message.content))) return;
    const failedTurn = chatFailedTurnOf(message);
    const end = message.role === "assistant" && failedTurn === undefined ? endOfTurn(withoutTeamResults(message.content), index === goesOnAt, turnWorkOf(message)?.steps, isAtWork && index === goesOnAt) : undefined;
    if (end !== undefined) {
      // How the turn ended is a notice, not something that Omega said.
      if (end.said !== "") out.push({ id, role: "assistant", text: end.said });
      out.push({ id: `${id}-end`, role: "system", text: end.line });
      return;
    }
    const words = failedTurn === undefined ? undefined : providerFailureWords(failedTurn);
    const userGoal = message.role === "user" ? GOAL_START_SCAFFOLD.exec(message.content)?.[1] : undefined;
    const row = message.role === "assistant" ? withoutWorkList(withoutTeamResults(message.content), index === goesOnAt) : userGoal ?? typedWords(message.content);
    const steered = message.role === "user" && row !== message.content;
    const text = message.role === "user" ? filesOnScreen(row) /* the names of its files, not the mark for the model */ : words === undefined ? row : row.replace(failedTurn!.error, () => words);
    const at = message.role === "user" && message.createdAt !== undefined ? Date.parse(message.createdAt) : Number.NaN;
    out.push({ id, role: message.role, text, ...(Number.isNaN(at) ? {} : { at }), ...(steered ? { steered: true as const } : {}), ...(failedTurn !== undefined ? { failedTurn } : {}) });
  });
  // Another window that has the chat open can still be waiting for the answer.
  if (!isOpenElsewhere && lastWithoutAnswer(messages) !== undefined)
    out.push({ id: `resumed-${messages.length - 1}-end`, role: "system", text: `No answer came to this message. ${unansweredMessage(messages) === undefined ? "Send it again with its files: the chat does not keep them." : "/continue asks it again."}` });
  return out;
}

/** A message of the person with more rows or letters than this comes back short: it was pasted, and would push the answer off the screen. */
const LONG_MESSAGE_ROWS = 20;
const LONG_MESSAGE_LETTERS = 3_000;
const ROW_LETTERS = 200;

/**
 * A long message of the person as the screen shows it when its chat is opened again: how it begins, how much there is, and how it ends, for
 * whoever pastes first types the question behind it. Only for the screen: Ctrl+T and /copy read the saved chat.
 */
export function shortOnScreen(message: TuiMessage): TuiMessage {
  const text = message.text.trimEnd();
  const rows = text.split("\n");
  if (message.role !== "user" || (rows.length <= LONG_MESSAGE_ROWS && text.length <= LONG_MESSAGE_LETTERS)) return message;
  const left = (count: number, what: string): string => `[${plainNumber(count)} more ${what} — sent in full]`;
  if (rows.length <= 3) {
    const letters = Array.from(text);
    const [begin, end] = [letters.slice(0, ROW_LETTERS).join(""), letters.slice(-ROW_LETTERS).join("")];
    return { ...message, text: [begin, left(letters.length - 2 * ROW_LETTERS, "letters"), end].join("\n") };
  }
  const short = (row: string): string => {
    const letters = Array.from(row.slice(0, 2 * ROW_LETTERS + 1));
    return letters.length <= ROW_LETTERS ? row : `${letters.slice(0, ROW_LETTERS - 1).join("")}…`;
  };
  return { ...message, text: [...rows.slice(0, 2).map(short), left(rows.length - 3, "lines"), short(rows.at(-1)!)].join("\n") };
}

/**
 * One short neutral label line (`summary of earlier turns (turns 1–2)`), then each decoded body line behind a `│ ` bar;
 * terminal sequences are removed and `**x**` shows as `x`. The fence preamble is for the model and is not painted.
 */
function readableSummaryRowText(label: string, body: string): string {
  const lines = sanitizeExternalTerminalText(body).replace(/\*\*([^*\n]+?)\*\*/gu, "$1").split("\n");
  const bars = lines.map((line) => line.trim().length === 0 ? "│" : `│ ${line.trimEnd()}`);
  return [label.replace(/^summary\b/u, "summary of earlier turns"), ...bars].join("\n");
}
