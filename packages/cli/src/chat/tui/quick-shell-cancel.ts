/**
 * quick-shell-cancel — T5: Esc must actually cancel a running `!cmd` quick shell.
 *
 * THE DEFECT. `interrupt()` returned immediately unless a MODEL turn was in flight
 * (`if (stopped || !modelTurnActive || abort === undefined) return;`), but a `!cmd` quick shell
 * claims the very same HUD: `busy:true` plus the composer's "working… Esc or Ctrl-C to interrupt".
 * So on that path Esc was a hard no-op — no signal reached the spawned process, no salvage line was
 * printed, the spinner kept animating. Measured on the shipped binary: `!sleep 60`, Esc at t≈26 s,
 * the `sleep` still alive 27 s later, and the turn ended only when the 30 s tool timeout fired.
 *
 * THE MECHANISM. `Sandbox.run` already accepts an `AbortSignal`, and on abort the local sandbox
 * SIGTERMs the spawned child's whole process GROUP (every governed command is spawned detached, so
 * the child leads its own group) and escalates to SIGKILL after a grace. The quick-shell path simply
 * never passed a signal. This module owns the small amount of state that makes that reachable from
 * `interrupt()`:
 *
 *   - one AbortController per in-flight `!cmd` — the cancel itself, delivered synchronously;
 *   - an EPOCH that DISOWNS a cancelled run, so its late settle can never post output, an error, or
 *     a "ready" frame over whatever the user started next (the same turn-ownership invariant the
 *     model turn already enforces with `turnEpoch`);
 *   - the receipt copy; and
 *   - a VERIFICATION, because a receipt that says "stopped" when the process is still running is the
 *     defect wearing a nicer hat. If the run has not settled shortly after the abort, the caller's
 *     kill-tree sweep runs as a backstop, and only if it is STILL running does the user get told.
 *
 * Pure state + copy + one verifier whose two effects (kill sweep, waiting) are injected: no ambient
 * timers, no process access, no engine imports. The live controller owns the wiring.
 */

import { KeptOutput } from "./kept-output.js";

/** How a `!` line ended that did not run: Omega refused it, or the person declined or cancelled it. */
export const QUICK_SHELL_NOT_RUN = ["refused", "declined", "cancelled"] as const;
/** The same, and a line whose run broke off with an error instead of an exit code. */
export type QuickShellNoResult = (typeof QUICK_SHELL_NOT_RUN)[number] | "command failed";

/** How long {@link QuickShellCancelRegistry.withoutResult} keeps such a line: as long as the tray shows an ended row. */
const NO_RESULT_KEPT_MS = 8_000;

/** One in-flight `!cmd`, from the caller's point of view. */
export interface QuickShellTicket {
  /** Registration id (unique per registry). */
  readonly id: number;
  /** The epoch that owned the registry when this run started; any cancel bumps it. */
  readonly epoch: number;
  /** The literal command line the user typed (receipt text + kill-tree hint). */
  readonly command: string;
  /** Hand to `sandbox.run`: aborting it terminates the spawned process group. */
  readonly signal: AbortSignal;
}

/** What a cancel actually cancelled, and how to find out whether it worked. */
export interface QuickShellCancellation {
  /** The command lines that were live when the cancel landed (receipt + kill-tree hints). */
  readonly commands: readonly string[];
  /** Resolves once every cancelled run has genuinely settled — the evidence the cancel took. */
  readonly settled: Promise<void>;
}

/** One live run as `/processes` lists it (f0000). */
export interface QuickShellLiveRun {
  readonly id: number;
  readonly command: string;
  /** Epoch ms the run was registered. */
  readonly startedAt: number;
  /** Set once the line ended without a result. */
  readonly noResult?: QuickShellNoResult;
  /** It has started, and the chat waits for its end. */
  readonly holdsChat?: true;
  /** One line of what it printed: the first with a web address, else the newest. */
  readonly printed?: string;
}

/** The cancellable-lane registry for `!cmd` quick shells. */
export interface QuickShellCancelRegistry {
  /** Register a run about to start; hand `ticket.signal` to the sandbox. */
  begin(command: string): QuickShellTicket;
  /** Attach the run's settlement promise, so a cancel can verify the process really stopped. */
  attach(ticket: QuickShellTicket, settlement: Promise<void>): void;
  /** False once a cancel has disowned this run: its late settle must touch nothing. */
  owns(ticket: QuickShellTicket): boolean;
  /** The run finished (or died); drop it. `noResult` says that there is no exit code, and why. */
  end(ticket: QuickShellTicket, noResult?: QuickShellNoResult): void;
  /** The command lines currently in flight (empty ⇒ Esc has no quick shell to cancel). */
  liveCommands(): readonly string[];
  /**
   * f0000 — the live runs with their ids, for `/processes`. The governed process table cannot list a
   * quick shell on macOS (`ps -E` hides the environment of platform binaries such as `sh` and
   * `sleep`, so provenance never claims them); this registry always knows the run is live.
   */
  liveRuns(): readonly QuickShellLiveRun[];
  /** The lines that ended without a result a moment ago, so the tray can say so instead of "done". */
  withoutResult(): readonly QuickShellLiveRun[];
  /**
   * Abort ONE run's signal (`k` on its `/processes` row). Unlike cancelAll it neither disowns the run
   * nor drops it: the run settles through its normal path — its own output says how it ended, and its
   * settle ends the busy period exactly as a finished command does. Returns the command, or undefined
   * when no such run is live.
   */
  abort(id: number): string | undefined;
  /** Abort every run that the chat waits for, disown them, and report what was cancelled. One that was let go runs on. */
  cancelAll(): QuickShellCancellation;
  /** The process runs now: before that a question can stand, and there is nothing to let go. */
  started(ticket: QuickShellTicket): void;
  /** What it printed since the last call. True when its row has something to say for the first time, or an address. */
  prints(ticket: QuickShellTicket, text: string): boolean;
  /**
   * The chat waits for this run no longer. It goes on, no Esc reaches it, and it says itself how it ended. Returns the line and what it
   * printed so far, or undefined when there is no such run to let go.
   */
  letGo(id: number): { readonly command: string; readonly printed: string } | undefined;
  isLetGo(ticket: QuickShellTicket): boolean;
  /** Whether a process that was started with this signal belongs to a line that runs: that line has a row of its own. */
  isLive(signal: AbortSignal): boolean;
}

export function createQuickShellCancelRegistry(): QuickShellCancelRegistry {
  interface LiveRun {
    readonly command: string;
    readonly controller: AbortController;
    readonly startedAt: number;
    settlement?: Promise<void>;
    hasStarted?: true;
    readonly output: KeptOutput;
  }
  const live = new Map<number, LiveRun>();
  /** Also of those that have ended: whether a run still speaks for itself is asked after its end. */
  const letGo = new Set<number>();
  const waitedFor = (): [number, LiveRun][] => [...live].filter(([id]) => !letGo.has(id));
  let noResults: (QuickShellLiveRun & { readonly endedAt: number })[] = [];
  let nextId = 1;
  let epoch = 0;
  return {
    begin(command: string): QuickShellTicket {
      const controller = new AbortController();
      const id = nextId;
      nextId += 1;
      live.set(id, { command, controller, startedAt: Date.now(), output: new KeptOutput() });
      return { id, epoch, command, signal: controller.signal };
    },
    attach(ticket: QuickShellTicket, settlement: Promise<void>): void {
      const run = live.get(ticket.id);
      if (run !== undefined) {
        run.settlement = settlement;
      }
    },
    owns(ticket: QuickShellTicket): boolean {
      return letGo.has(ticket.id) || ticket.epoch === epoch;
    },
    end(ticket: QuickShellTicket, noResult?: QuickShellNoResult): void {
      const run = live.get(ticket.id);
      live.delete(ticket.id);
      if (run !== undefined && noResult !== undefined) {
        noResults.push({ id: ticket.id, command: run.command, startedAt: run.startedAt, noResult, endedAt: Date.now() });
      }
    },
    liveCommands(): readonly string[] {
      return waitedFor().map(([, run]) => run.command);
    },
    liveRuns(): readonly QuickShellLiveRun[] {
      return [...live.entries()].map(([id, run]) => {
        const line = run.output.newest();
        return {
          id, command: run.command, startedAt: run.startedAt,
          ...(run.hasStarted === true && !letGo.has(id) ? { holdsChat: true as const } : {}),
          ...(line === undefined ? {} : { printed: line }),
        };
      });
    },
    started(ticket: QuickShellTicket): void {
      const run = live.get(ticket.id);
      if (run !== undefined) run.hasStarted = true;
    },
    prints(ticket: QuickShellTicket, text: string): boolean {
      return live.get(ticket.id)?.output.add(text) ?? false;
    },
    letGo(id: number) {
      const run = live.get(id);
      if (run?.hasStarted !== true || letGo.has(id)) return undefined;
      letGo.add(id);
      return { command: run.command, printed: run.output.shown().join("\n") };
    },
    isLetGo(ticket: QuickShellTicket): boolean {
      return letGo.has(ticket.id);
    },
    isLive(signal: AbortSignal): boolean {
      return [...live.values()].some((run) => run.controller.signal === signal);
    },
    withoutResult(): readonly QuickShellLiveRun[] {
      const oldest = Date.now() - NO_RESULT_KEPT_MS;
      noResults = noResults.filter((run) => run.endedAt >= oldest);
      return noResults.map(({ endedAt: _, ...run }) => run);
    },
    abort(id: number): string | undefined {
      const run = live.get(id);
      if (run === undefined) {
        return undefined;
      }
      run.controller.abort();
      return run.command;
    },
    cancelAll(): QuickShellCancellation {
      const waited = waitedFor(), runs = waited.map(([, run]) => run);
      for (const [id] of waited) live.delete(id);
      // Bump BEFORE aborting: an abort listener that settles synchronously must already see itself
      // disowned, or it would post the cancelled run's output over the user's next turn.
      epoch += 1;
      for (const run of runs) {
        run.controller.abort();
      }
      const settlements = runs
        .map((run) => run.settlement)
        .filter((settlement): settlement is Promise<void> => settlement !== undefined);
      return {
        commands: runs.map((run) => run.command),
        settled: Promise.allSettled(settlements).then(() => undefined),
      };
    },
  };
}

/** Said when the chat goes on beside a command: what it printed so far, that it runs on, and how it ends. */
export function formatQuickShellLetGo(command: string, printed: string): string {
  const said = printed.split("\n").map((line) => line.trimEnd()).filter((line) => line !== "").slice(-12);
  return [`\`${displayCommand(command)}\` runs on beside the chat.`, ...said.map((line) => `  │ ${line}`), "It ends when Omega closes, also with /restart and /cd, or with \"Stop it\" under Down."].join("\n");
}

/** In another chat than the one it was started in: not a word of what it printed. */
export const formatQuickShellEndedElsewhere = (command: string): string =>
  `\`${displayCommand(command)}\` has ended. It was started before this chat was opened, so what it printed is not shown here.`;

// ── Receipts (one source of truth for the copy) ───────────────────────────────────────────────

/** Longest command line shown inside a receipt before it is elided. */
const RECEIPT_COMMAND_MAX = 60;

function displayCommand(command: string): string {
  const oneLine = command.replace(/\s+/gu, " ").trim();
  return oneLine.length <= RECEIPT_COMMAND_MAX ? oneLine : `${oneLine.slice(0, RECEIPT_COMMAND_MAX - 1)}…`;
}

/**
 * The ONE salvage line a cancelled quick shell prints. Says "stopped" because by the time it renders
 * the abort has already been delivered and the sandbox has signalled the process group; the
 * verification below is what keeps that claim honest in the pathological case.
 */
export function formatQuickShellCancelNote(commands: readonly string[]): string {
  const shown = commands.map((command) => `\`${displayCommand(command)}\``);
  return shown.length === 1
    ? `⊘ interrupted — stopped the shell command ${shown[0]!}; its output is discarded.`
    : `⊘ interrupted — stopped ${shown.length} shell commands (${shown.join(", ")}); their output is discarded.`;
}

/**
 * The honest follow-up when a cancel did NOT stop the process (the sandbox ignored the abort and the
 * kill-tree backstop found nothing to kill). Never printed on a working cancel.
 */
export function formatQuickShellCancelUnstopped(commands: readonly string[]): string {
  const shown = commands.map((command) => `\`${displayCommand(command)}\``).join(", ");
  return `⚠ cancel incomplete — ${shown} is still running after SIGTERM and a kill sweep. ` +
    `Its output stays discarded; \`/processes\` lists it and can kill it by pid.`;
}

// ── Verification (the cancel receipt must not outrun the OS) ──────────────────────────────────

/** How long a cancelled run gets to settle on the abort alone before the kill-tree backstop runs. */
export const QUICK_SHELL_CANCEL_GRACE_MS = 2_000;
/** How long it then gets after the kill sweep before the user is told the cancel did not take. */
export const QUICK_SHELL_CANCEL_ESCALATION_MS = 1_500;

export interface QuickShellCancelVerifyInput {
  /** The cancelled runs' settlement (from `cancelAll`). */
  readonly settled: Promise<unknown>;
  /** Command lines to hand the backstop sweep. */
  readonly hints: readonly string[];
  /** The backstop: kill the governed children matching those hints. */
  readonly killTree: (hints: readonly string[]) => Promise<unknown>;
  /** Injected wait (the controller passes an unref'd timer). */
  readonly wait: (ms: number) => Promise<void>;
  readonly graceMs?: number;
  readonly escalationMs?: number;
}

export interface QuickShellCancelVerdict {
  /** True when the cancelled run actually finished. */
  readonly stopped: boolean;
  /** True when the abort alone was not enough and the kill-tree backstop had to run. */
  readonly usedKillTree: boolean;
}

/** Did `settled` resolve within `ms`? (No ambient clock — `wait` is injected.) */
async function settledWithin(
  settled: Promise<unknown>,
  wait: (ms: number) => Promise<void>,
  ms: number
): Promise<boolean> {
  return Promise.race([
    settled.then(() => true, () => true),
    wait(ms).then(() => false),
  ]);
}

/**
 * Verify a cancel instead of assuming it: give the abort a grace period, then fall back to the
 * kill-tree sweep, and report honestly whether the process actually stopped.
 */
export async function verifyQuickShellCancel(
  input: QuickShellCancelVerifyInput
): Promise<QuickShellCancelVerdict> {
  const graceMs = input.graceMs ?? QUICK_SHELL_CANCEL_GRACE_MS;
  const escalationMs = input.escalationMs ?? QUICK_SHELL_CANCEL_ESCALATION_MS;
  if (await settledWithin(input.settled, input.wait, graceMs)) {
    return { stopped: true, usedKillTree: false };
  }
  await input.killTree(input.hints).catch(() => undefined);
  const stopped = await settledWithin(input.settled, input.wait, escalationMs);
  return { stopped, usedKillTree: true };
}
