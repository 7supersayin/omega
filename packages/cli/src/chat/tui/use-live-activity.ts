import { useEffect, useRef, useState } from "react";
import type { RunningProcess } from "../process-registry.js";
import type { TuiStatus, TuiThinking, TuiTool } from "./types.js";
import type { LiveActivitySource } from "./components/WorkingIndicator.js";
import { createLiveActivityTracker, type LiveActivityTracker } from "./live-activity-tracker.js";
import {
  formatTurnSettle,
  isStatusNotice,
  stallThresholdsFromEnv,
  type TurnSettle,
} from "./live-activity.js";
import {
  advanceTray,
  createBackgroundActivity,
  EMPTY_TRAY,
  expireTray,
  besideTheAnswer,
  brokenToolsOf,
  schedulesOf,
  trayEntriesFromProcesses,
  type BackgroundActivity,
  type TrayEntry,
  type TrayState,
} from "./background-tray.js";
import type { AnswerWait } from "../own-wait.js";
import type { ToolWait } from "../tool-wait.js";

/** While background rows run, the whole process list is re-read at most this often (it shells out to `ps`). */
export const TRAY_PROCESS_REFRESH_MS = 10_000;

/** The App's live slice the activity line reads. */
export interface LiveActivityView {
  readonly statusLabel: string;
  readonly tools: readonly TuiTool[];
  readonly streaming: string;
  readonly thinking?: TuiThinking | undefined;
  readonly aboutModel?: string | undefined;
  readonly awaitsFirstWord?: boolean | undefined;
  readonly waitingFor?: string | undefined;
  readonly answerWait?: AnswerWait | undefined;
  readonly toolWait?: ToolWait | undefined;
  /** `/verbose`: also shows a one-off notice about the machine, such as that it may go to sleep. */
  readonly verbose?: boolean | undefined;
}

/** The settled summary the status bar shows until the next busy period starts. */
export interface LiveActivitySettle {
  readonly text: string;
  /** The same with the number of tokens, for `/verbose`. */
  readonly details: string;
  readonly short?: string;
  readonly outcome: TurnSettle["outcome"];
}

export interface LiveActivityHandle {
  /** Record a status frame (call first in `onStatus`, label-only frames included). */
  status(patch: Partial<Pick<TuiStatus, "busy" | "statusLabel" | "commandEnd">>): void;
  delta(text: string): void;
  thinking(thinking: TuiThinking): void;
  tool(tool: Pick<TuiTool, "id" | "state" | "detail" | "whole">): void;
  message(role: string, text: string, failed?: string): void;
  touch(): void;
  /** Wrap a promise the TUI waits on so the tray shows it while it runs. Returns the same promise. */
  track<T>(label: string, work: Promise<T>): Promise<T>;
  /** Reads the list of what runs at once: a connected tool answers now, or no longer. */
  serversChanged(): void;
  /** The source the activity line reads on every tick. */
  source(view: LiveActivityView): LiveActivitySource;
  /** The tray's clock tick: expire finished rows; re-read the process list now and then. */
  tick(now: number): void;
}

export interface LiveActivityState {
  readonly handle: LiveActivityHandle;
  readonly settle: LiveActivitySettle | undefined;
  readonly tray: TrayState;
  /** Schedules that this chat keeps. */
  readonly scheduled: number;
  /** Connected tools that do not answer. */
  readonly broken: readonly string[];
}

/** A call has ended: the list of what runs is read after this time, */
const LOOK_AFTER_MS = 400;
/** at least this long after the last time, */
const LOOK_APART_MS = 3_000;
/** and while Omega works also without a call that ended. */
const LOOK_AGAIN_MS = 10_000;

/**
 * The App's live-activity wiring in one place: the tracker the controller handlers feed, the settled
 * summary for the status bar, and the background tray. Kept out of App.tsx so the App changes only
 * where events arrive and where things paint.
 *
 * The process list (`controller.listProcesses`) shells out to `ps`, so it is never polled on a fast
 * clock: it is re-read when the busy state or the background-lane count changes (the controller
 * reports both on its status frames), and every {@link TRAY_PROCESS_REFRESH_MS} while a background row
 * runs — the tray's own once-a-second clock drives that, so no extra timer exists, and an idle session
 * with nothing in the background reads nothing. On every tick of that clock, and as soon as a call has
 * ended, `processesNow` says from memory what still runs: a command that somebody ended stands there no
 * second longer than it has to, and the time it is said to have run is its own.
 */
export function useLiveActivity(input: {
  /** May resolve later: the live controller reads `ps` off the Ink event loop. */
  readonly listProcesses?:
    | (() => readonly RunningProcess[] | Promise<readonly RunningProcess[]>)
    | undefined;
  /** The same list without `ps`. */
  readonly processesNow?: (() => readonly RunningProcess[]) | undefined;
  readonly busy: boolean;
  readonly bgTasks: number;
  readonly rowsChanged?: number | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}): LiveActivityState {
  const [settle, setSettle] = useState<LiveActivitySettle | undefined>(undefined);
  const [tray, setTray] = useState<TrayState>(EMPTY_TRAY);
  const [scheduled, setScheduled] = useState(0);
  const [broken, setBroken] = useState<readonly string[]>([]);
  const besides = (rows: readonly RunningProcess[]): void => {
    setScheduled(schedulesOf(rows));
    const names = brokenToolsOf(rows);
    setBroken((before) => (before.join("\n") === names.join("\n") ? before : names));
  };
  const listRef = useRef(input.listProcesses);
  listRef.current = input.listProcesses;
  const nowRef = useRef(input.processesNow);
  nowRef.current = input.processesNow;
  const stateRef = useRef<
    | {
        readonly tracker: LiveActivityTracker;
        readonly activity: BackgroundActivity;
        processEntries: readonly TrayEntry[];
        lastProcessRead: number;
        look?: ReturnType<typeof setTimeout> | undefined;
        gone?: boolean;
        /** What the commands of the answer are, while they run. */
        readonly commands: Map<string, string>;
        handle?: LiveActivityHandle;
      }
    | undefined
  >(undefined);
  if (stateRef.current === undefined) {
    stateRef.current = {
      tracker: createLiveActivityTracker(),
      activity: createBackgroundActivity(),
      processEntries: [],
      lastProcessRead: 0,
      commands: new Map(),
    };
  }
  const live = stateRef.current;
  const thresholds = stallThresholdsFromEnv(input.env);

  const fold = (now: number, readProcesses: boolean): void => {
    if (readProcesses && listRef.current !== undefined) {
      const listed = listRef.current();
      live.lastProcessRead = now;
      if (Array.isArray(listed)) {
        live.processEntries = besideTheAnswer(trayEntriesFromProcesses(listed, now), [
          ...live.commands.values(),
        ]);
        besides(listed);
      } else {
        void Promise.resolve(listed).then(
          (rows) => {
            const at = Date.now();
            live.processEntries = besideTheAnswer(trayEntriesFromProcesses(rows, at), [
              ...live.commands.values(),
            ]);
            besides(rows);
            setTray((prev) =>
              advanceTray(prev, [...live.processEntries, ...live.activity.entries()], at),
            );
          },
          () => undefined,
        );
      }
    }
    const observed = [...live.processEntries, ...live.activity.entries()];
    setTray((prev) => advanceTray(prev, observed, now));
  };

  /** What changed since the last look, as far as Omega knows it without the table of processes. */
  const lookNow = (now: number): void => {
    const rows = nowRef.current?.();
    if (rows === undefined) return;
    const entries = besideTheAnswer(trayEntriesFromProcesses(rows, now), [...live.commands.values()]);
    const states = (all: readonly TrayEntry[]): string => all.map(({ id, status }) => `${id} ${status}`).sort().join("\n");
    if (states(entries) === states(live.processEntries)) return;
    live.processEntries = entries;
    besides(rows);
    fold(now, false);
  };

  const look = (): void => {
    if (live.gone !== true) fold(Date.now(), true);
  };
  /** Reads the list of what runs a moment later, once for many calls that end together, and never faster than it is worth. */
  const lookSoon = (): void => {
    if (live.look !== undefined || live.gone === true) return;
    live.look = setTimeout(
      () => {
        live.look = undefined;
        fold(Date.now(), true);
      },
      Math.max(LOOK_AFTER_MS, live.lastProcessRead + LOOK_APART_MS - Date.now()),
    );
    live.look.unref?.();
  };

  if (live.handle === undefined) {
    live.handle = {
      status(patch) {
        const ended = live.tracker.status(patch, Date.now());
        // The status line shows it only while idle, and a period with nothing to report (start-up, a
        // compaction, a blink-fast command) keeps the last turn's summary instead of blanking it.
        if (ended !== undefined)
          setSettle({
            text: formatTurnSettle(ended, false),
            details: formatTurnSettle(ended),
            ...(ended.leftOpen === undefined ? {} : { short: ended.leftOpen }),
            outcome: ended.outcome,
          });
      },
      delta: (text) => live.tracker.delta(text, Date.now()),
      thinking: (thinking) => live.tracker.thinking(thinking.text, Date.now()),
      tool: (tool) => {
        live.tracker.tool(tool, Date.now());
        if (tool.state === "running") {
          const command = tool.whole ?? tool.detail;
          if (command !== undefined) live.commands.set(tool.id, command);
          return;
        }
        live.commands.delete(tool.id);
        // It may have left something running beside the answer.
        lookNow(Date.now());
        lookSoon();
      },
      message: (role, text, failed) => live.tracker.message(role, text, Date.now(), failed),
      touch: () => live.tracker.touch(Date.now()),
      track: (label, work) => {
        // A process that was stopped, or a tool that is connected, changes the list: it is read as soon as that is done.
        work.then(look, look);
        return live.activity.track(label, work);
      },
      serversChanged: look,
      source: (view) => {
        const snap = live.tracker.snapshot();
        const running = view.tools
          .filter((tool) => tool.state === "running")
          .map((tool) => tool.id);
        const oldest = live.tracker.oldestToolSince(running);
        return {
          busySince: snap.busySince,
          lastDataAt: snap.lastDataAt,
          // A one-off notice in the label is not the phase: keep the label that named the work.
          statusLabel: isStatusNotice(view.statusLabel) ? snap.phaseLabel : view.statusLabel,
          labelSince: snap.labelSince,
          tools: view.tools,
          ...(oldest !== undefined ? { oldestToolSince: oldest } : {}),
          ...(view.thinking !== undefined
            ? { thinkingText: view.thinking.text, thinkingStreaming: view.thinking.streaming }
            : {}),
          answerStreaming: view.streaming.length > 0,
          outputChars: snap.outputChars,
          ...(snap.failover !== undefined ? { failover: snap.failover } : {}),
          ...(snap.reasoningLabel !== undefined ? { reasoningLabel: snap.reasoningLabel } : {}),
          ...(snap.statusNotice !== undefined && view.verbose === true
            ? { statusNotice: snap.statusNotice }
            : {}),
          quietAfterMs: thresholds.quietAfterMs,
          stallAfterMs: thresholds.stallAfterMs,
          ...(view.waitingFor !== undefined ? { waitingFor: view.waitingFor } : {}),
          ...(view.aboutModel !== undefined ? { aboutModel: view.aboutModel } : {}),
          ...(view.awaitsFirstWord === true ? { awaitsFirstWord: true } : {}),
          ...(view.answerWait !== undefined ? { answerWait: view.answerWait } : {}),
          ...(view.toolWait !== undefined ? { toolWait: view.toolWait } : {}),
        };
      },
      tick(now) {
        const runningProcessRow = live.processEntries.some((entry) => entry.status === "running");
        if (runningProcessRow && now - live.lastProcessRead >= TRAY_PROCESS_REFRESH_MS) {
          fold(now, true);
          return;
        }
        if (runningProcessRow) lookNow(now);
        setTray((prev) => expireTray(prev, now));
      },
    };
  }

  // Background lanes start and stop on status frames, and MCP servers finish connecting around the
  // start-up frame: re-read the list on those edges only (two `ps` reads a turn, none while idle).
  useEffect(() => {
    fold(Date.now(), true);
  }, [input.busy, input.bgTasks]);
  useEffect(() => {
    if (input.rowsChanged === undefined) return undefined;
    // At once for a `!` line, which the chat knows by itself, and once more when a process of /run can be found.
    fold(Date.now(), true);
    const timer = setTimeout(() => { if (live.gone !== true) fold(Date.now(), true); }, LOOK_AFTER_MS);
    timer.unref?.();
    return () => clearTimeout(timer);
  }, [input.rowsChanged]);
  // What a command leaves running long after it was called shows up at the next look.
  useEffect(() => {
    if (!input.busy) return undefined;
    const timer = setInterval(lookSoon, LOOK_AGAIN_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [input.busy]);
  useEffect(() => {
    live.gone = false;
    return () => {
      live.gone = true;
      clearTimeout(live.look);
    };
  }, []);
  // Work the TUI waits on reports itself; no process read needed.
  useEffect(() => live.activity.subscribe(() => fold(Date.now(), false)), []);

  return { handle: live.handle, settle, tray, scheduled, broken };
}
