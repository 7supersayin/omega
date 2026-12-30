/**
 * live-activity-tracker — the timestamps behind the live activity line, recorded where events
 * arrive (the App's controller handlers), not where they render. The line ticks on its own clock and
 * reads {@link LiveActivityTracker.snapshot}, so "no data for 34s" is measured from the last real
 * event even when nothing re-renders in between.
 *
 * It also decides how a busy period ended (done ✓, failed ✗ with the reason, interrupted ■) from what
 * the controller already says: the closing label, and the classified failure copy it posts
 * (`[TUI-TURN-001]`, or the card of the command the label names). No controller change is needed, so
 * every controller (live, remote workspace, managed, demo) gets the same treatment.
 *
 * Mutable by design and React-free: the App keeps one instance in a ref.
 */
import type { TuiTool } from "./types.js";
import { LeftOpen, leftOpenInShort } from "./run-left-open.js";
import { isOwnStep, isTeamStep, runsAgents, stepAbout, stepEnd, stepKind } from "./step-words.js";
import { reasoningStatusPhrase } from "./reasoning-status.js";
import { isPendingToolState } from "./tool-result-status.js";
import {
  appendedChars,
  commandFailureReason,
  commandOfLabel,
  isStatusNotice,
  parseFailoverNotice,
  turnFailureReason,
  type FailoverNotice,
  type TurnSettle,
} from "./live-activity.js";
import type { DoneStep } from "./run-state.js";
import { QUICK_SHELL_NOT_RUN, type QuickShellNoResult } from "./quick-shell-cancel.js";

/** A period shorter than this with no tool and no output settles silently (a quick `/status`). */
export const SETTLE_REPORT_MIN_MS = 2_000;

/** The closing labels of a `!` line that ended without a result. */
const NO_RESULT: readonly QuickShellNoResult[] = [...QUICK_SHELL_NOT_RUN, "command failed"];

export interface LiveActivitySnapshot {
  readonly busy: boolean;
  readonly busySince: number;
  readonly lastDataAt: number;
  readonly labelSince: number;
  readonly outputChars: number;
  readonly failover?: FailoverNotice & { readonly at: number };
  /** The newest reasoning summary seen this period (see `LiveActivityInput.reasoningLabel`). */
  readonly reasoningLabel?: string;
  /** The newest status label that names the work (one-off notices skipped; see `isStatusNotice`). */
  readonly phaseLabel: string;
  readonly statusNotice?: { readonly text: string; readonly at: number };
}

export interface LiveActivityTracker {
  /**
   * A status frame. A rising busy edge starts a period, a falling one ends it and returns how it
   * ended (undefined when there is nothing worth reporting). A changed label counts as activity.
   */
  status(
    patch: {
      readonly busy?: boolean;
      readonly statusLabel?: string;
      /** How the shell line that this frame settles ended, when it did not end well (`TuiStatus.commandEnd`). */
      readonly commandEnd?: string;
    },
    now: number,
  ): TurnSettle | undefined;
  /** Streamed answer text. */
  delta(text: string, now: number): void;
  /** The reasoning text so far (the controller re-sends the whole window each time). */
  thinking(text: string, now: number): void;
  /** A tool row changed state. */
  tool(tool: Partial<TuiTool> & Pick<TuiTool, "id" | "state">, now: number): void;
  /** A transcript message: a failure or a failover the controller announced. `failed`: what failed, when the text has no code for it. */
  message(role: string, text: string, now: number, failed?: string): void;
  /** Anything else that proves the turn is alive (an approval answered). */
  touch(now: number): void;
  /** When the oldest of these running tools started; undefined when none of them is known. */
  oldestToolSince(runningIds: Iterable<string>): number | undefined;
  snapshot(): LiveActivitySnapshot;
}

type OpenCall = Pick<DoneStep, "kind" | "about" | "call" | "end">;
const openCall = (tool: TuiTool): OpenCall => ({
  kind: stepKind(tool),
  about: stepAbout(tool),
  call: tool.call,
  end: stepEnd(tool, () => undefined),
});

export function createLiveActivityTracker(now: number = Date.now()): LiveActivityTracker {
  let busy = false;
  let busySince = now;
  let lastDataAt = now;
  let label = "";
  let labelSince = now;
  let firstLabel = "";
  let outputChars = 0;
  let thinkingSeen = "";
  let failureReason: string | undefined;
  /** The line says, or will say, that a command failed: what ends next replaces that, however quick it was. */
  let commandFailed = false;
  let failover: (FailoverNotice & { at: number }) | undefined;
  let reasoningLabel: string | undefined;
  let phaseLabel = "";
  let statusNotice: { text: string; at: number } | undefined;
  const toolStarts = new Map<string, number>();
  const toolIds = new Set<string>();
  /** What a call said of itself when it began, until it ends. */
  const begun = new Map<string, Partial<TuiTool>>();
  const ended = new Set<string>();
  let leftOpen = new LeftOpen<OpenCall>();

  const begin = (at: number, startLabel: string): void => {
    busy = true;
    busySince = at;
    lastDataAt = at;
    firstLabel = startLabel;
    outputChars = 0;
    thinkingSeen = "";
    failureReason = undefined;
    failover = undefined;
    reasoningLabel = undefined;
    statusNotice = undefined;
    toolStarts.clear();
    toolIds.clear();
    begun.clear();
    ended.clear();
    leftOpen = new LeftOpen();
  };

  const end = (at: number, closingLabel: string, commandEnd?: string): TurnSettle | undefined => {
    busy = false;
    const elapsedMs = Math.max(0, at - busySince);
    const tools = toolIds.size;
    toolStarts.clear();
    const closing = closingLabel.trim().toLowerCase();
    if (closing === "interrupted") return { outcome: "interrupted", elapsedMs, tools, outputChars };
    // A turn in the same period keeps its own summary; the line's own message says what became of it.
    const noResult = NO_RESULT.find((how) => how === closing);
    if (noResult !== undefined && tools === 0 && outputChars === 0) {
      return { outcome: "failed", elapsedMs, tools, outputChars, noResult };
    }
    if (failureReason !== undefined || closing === "failed" || closing === "error") {
      return {
        outcome: "failed",
        elapsedMs,
        tools,
        outputChars,
        ...(failureReason !== undefined ? { reason: failureReason } : {}),
      };
    }
    // It ran and did not end well, however quick it was.
    if (commandEnd !== undefined && tools === 0 && outputChars === 0) {
      return commandEnd === "stopped"
        ? { outcome: "interrupted", elapsedMs, tools, outputChars }
        : { outcome: "failed", elapsedMs, tools, outputChars, reason: commandEnd };
    }
    // Booting the session is not a turn, and a blink-fast command has nothing to report.
    if (/^(?:starting|compacting\b)/iu.test(firstLabel.trim())) return undefined;
    // A quick command after a failed one is reported, or the failure on screen would look like its own.
    if (tools === 0 && outputChars === 0 && elapsedMs < SETTLE_REPORT_MIN_MS && !commandFailed)
      return undefined;
    const open = leftOpenInShort(leftOpen.counts());
    return { outcome: "done", elapsedMs, tools, outputChars, ...(open === undefined ? {} : { leftOpen: open }) };
  };

  /**
   * Work after a failure notice means the turn went on (a failover re-ran it): the notice did not end
   * it, so it must not decide the outcome.
   */
  const progressed = (at: number): void => {
    lastDataAt = at;
    failureReason = undefined;
  };

  return {
    status(patch, at) {
      const nextLabel = patch.statusLabel;
      if (nextLabel !== undefined && isStatusNotice(nextLabel)) {
        if (statusNotice?.text !== nextLabel) statusNotice = { text: nextLabel, at };
      } else if (nextLabel !== undefined && nextLabel !== label) {
        label = nextLabel;
        phaseLabel = nextLabel;
        labelSince = at;
        lastDataAt = at;
      }
      if (patch.busy === true && !busy) {
        begin(at, label);
        labelSince = at;
        return undefined;
      }
      // Another command goes on, so the one that failed beside it is not how this period ends.
      if (patch.busy === true && commandFailed) failureReason = undefined;
      if (patch.busy === false && busy) {
        const ended = end(at, label, patch.commandEnd);
        if (ended !== undefined)
          commandFailed =
            ended.outcome === "failed" &&
            (commandFailed || ended.noResult !== undefined || patch.commandEnd !== undefined);
        return ended;
      }
      return undefined;
    },
    delta(text, at) {
      if (text.length === 0) return;
      outputChars += text.length;
      progressed(at);
    },
    thinking(text, at) {
      const added = appendedChars(thinkingSeen, text);
      thinkingSeen = text;
      const phrase = reasoningStatusPhrase(text);
      if (phrase.length > 0) reasoningLabel = phrase;
      if (added > 0) {
        outputChars += added;
        progressed(at);
      }
    },
    tool(tool, at) {
      progressed(at);
      toolIds.add(tool.id);
      if (tool.state === "running" || isPendingToolState(tool.state)) {
        if (!toolStarts.has(tool.id) && tool.state === "running") toolStarts.set(tool.id, at);
        if (tool.state === "running") begun.set(tool.id, { ...(tool.whole === undefined ? {} : { whole: tool.whole }), ...(tool.call === undefined ? {} : { call: tool.call }) });
      } else {
        toolStarts.delete(tool.id);
        const { name } = tool;
        if (name !== undefined && !ended.has(tool.id) && !isOwnStep(name) && !isTeamStep(name) && !runsAgents(name))
          leftOpen.note(openCall({ ...tool, name, ...begun.get(tool.id) }));
        ended.add(tool.id);
        begun.delete(tool.id);
      }
    },
    message(role, text, at, failed) {
      lastDataAt = at;
      if (role !== "system") return;
      // A command can run beside a turn or another command: only the one the line names can fail this period.
      const command = commandOfLabel(label) ?? commandOfLabel(firstLabel);
      const ofCommand = command === undefined ? undefined : commandFailureReason(text, command);
      const reason = ofCommand ?? failed ?? turnFailureReason(text);
      if (reason !== undefined && busy) {
        failureReason = reason;
        commandFailed = ofCommand !== undefined;
      }
      const switched = parseFailoverNotice(text);
      if (switched !== undefined) {
        failover = { ...switched, at };
        failureReason = undefined;
      }
    },
    touch(at) {
      lastDataAt = at;
    },
    oldestToolSince(runningIds) {
      let oldest: number | undefined;
      for (const id of runningIds) {
        const started = toolStarts.get(id);
        if (started !== undefined && (oldest === undefined || started < oldest)) oldest = started;
      }
      return oldest;
    },
    snapshot() {
      return {
        busy,
        busySince,
        lastDataAt,
        labelSince,
        outputChars,
        ...(failover !== undefined ? { failover } : {}),
        ...(reasoningLabel !== undefined ? { reasoningLabel } : {}),
        phaseLabel,
        ...(statusNotice !== undefined ? { statusNotice } : {}),
      };
    },
  };
}
