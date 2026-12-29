/**
 * `/schedule` outside the interactive terminal.
 *
 * With a workspace root (line-mode chat always passes one) `/schedule in|at|every|on-event ... | list | cancel <id>`
 * really writes `.omega/scheduled-tasks.json` in a trusted folder, the store the line-mode tick and the schedule daemon
 * drain, so a task created here fires as a real turn. In a folder that is not trusted it schedules for this session
 * only, and the file is neither read nor written. Monitor triggers (when-file / when / when-url) need the interactive
 * evaluator and are refused honestly. A bare `/schedule` still answers where the full scheduler lives.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { canonicalJson, withFileLockSync, writeFileAtomicSync } from "@omega/core";
import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import { asksAgain, parseScheduleCommand, scheduledTaskNotRunText, TAKEN_OVER, type ScheduledTask, type ScheduledTaskNotRun } from "./scheduler.js";
import { resolveSavedWorkflowTarget } from "./saved-workflows.js";
import { ScheduledTasksUnreadableError, workspaceScheduledTaskStore } from "./scheduler-store.js";
import { sanitizeExternalTerminalText } from "./terminal-text-sanitizer.js"; import type { ChatCommandIo } from "./types.js";
import { directoryTrustStorePath, resolveDirectoryKey } from "./directory-trust.js";
import { parseTaskTreeBackgroundContinuationPrompt } from "./task-tree-continuation-hint.js";
import type { ChatTaskTreeReceiptRecord } from "./task-tree-receipts/types.js";
import { ownField } from "../own-fields.js";
import { writeOut } from "./utils.js";

const SCHEDULE_PROTOCOL = "omega-chat-schedule-availability/v0";
const LINE_MODE_SCHEDULE_SCOPE = "monitor triggers (when-file / when / when-url) need the interactive terminal; line mode supports in / at / every / on-event.";

/** What `/schedule` accepts in the interactive terminal — quoted, not re-implemented. */
const SCHEDULE_USAGE = "/schedule in 5m <prompt> · every 1h <prompt> · at <iso> <prompt> · workflow /name [input] · list · cancel <id>";

/** Local commands that already exist in line mode and do the nearest thing. */
const LOCAL_ALTERNATIVES = ["/tasks --json", "/background researcher <task>", "/goal <condition>"];

export interface ScheduleSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  /**
   * When set, line mode really schedules: tasks are written to `<workspaceRoot>/.omega/scheduled-tasks.json`, the
   * store the line-mode tick (and the schedule daemon) drains. Without it the command only reports availability.
   */
  readonly workspaceRoot?: string;
  /** The chat's `--user`: it sees its own tasks and those that name no user, and a task it creates is its own. */
  readonly userId?: string;
  /** The slash registry's live reservation check, so a workflow can never target a built-in command. */
  readonly isReservedWorkflowCommand?: (command: string) => boolean;
  readonly now?: () => number;
  /** Where the chat's model is; each new task remembers it. */
  readonly place?: () => string;
}

/** Said once by a chat whose model may not be given a due task: it would be sent there by itself. */
export function scheduleWaitsNotice(task: ScheduledTask, model: string): string {
  const text = task.prompt.trim().replace(/\s+/gu, " ");
  const why = ownField(task, "ranAt") === undefined
    ? `An earlier version of Omega planned it and did not write down where that chat's model ran, so it is not sent to ${model} by itself.`
    : `It comes from a chat on a model of your own computer or server, so it is not sent to ${model}; it runs in the next chat there.`;
  // The task's file can come with the project: nothing in it moves the cursor.
  return sanitizeExternalTerminalText(`"${text.length > 80 ? `${text.slice(0, 79)}…` : text}" is due and waits. ${why} To send it here, schedule it again in this chat. /schedule list shows it.`);
}

/** Triggers the line-mode drain can fire: clock tasks and event chains. Monitors need the interactive evaluator. */
function lineModeSupports(task: ScheduledTask): boolean {
  return task.trigger.kind === "once" || task.trigger.kind === "every" || task.trigger.kind === "event";
}

function describeTask(task: ScheduledTask): string {
  const t = task.trigger;
  const when = t.kind === "once" ? `once at ${new Date(t.at).toISOString()}` : t.kind === "every" ? `every ${t.intervalMs / 1000}s, next ${new Date(t.nextAt).toISOString()}` : t.kind === "event" ? `on event ${t.event}` : t.kind;
  const target = task.workflow === undefined ? task.prompt : `workflow ${task.workflow.command}${task.workflow.args.length > 0 ? ` ${task.workflow.args}` : ""}`;
  const notRun = scheduledTaskNotRunText(ownField(task, "notRun"));
  return `${task.id}  [${task.status}]  ${when}  ${target}${notRun === undefined ? "" : `  not run: ${notRun}`}`;
}

/**
 * `/schedule <args>` against the workspace's store (the on-disk file in a trusted folder; this session's own
 * schedules in any other folder, see `workspaceScheduledTaskStore`). Returns the text to print.
 */
export function runLineModeSchedule(
  workspaceRoot: string,
  line: string,
  json: boolean,
  now: number,
  env?: NodeJS.ProcessEnv,
  isReservedWorkflowCommand: (command: string) => boolean = () => false, sayNotSaved?: (text: string) => void,
  userId?: string, ranAt?: string
): string {
  const store = workspaceScheduledTaskStore(workspaceRoot, env, sayNotSaved, userId);
  const argv = line.trim().split(/\s+/).slice(1).filter((a) => a !== "--json");
  const reply = (payload: Record<string, unknown>, text: string): string => (json ? `${JSON.stringify({ schedule: payload })}\n` : `${text}\n`);
  const cmd = parseScheduleCommand(argv, now);
  if (cmd.kind === "error") return reply({ error: cmd.message }, cmd.message);
  if (cmd.kind === "list") {
    const tasks = store.load();
    const skipped = store.skipped ?? 0, [were, have, them] = skipped === 1 ? ["task was", "it has", "it"] : ["tasks were", "they have", "them"];
    const note = skipped === 0 ? [] : [`${skipped} stored ${were} skipped: ${have} no usable time or trigger. Fix or remove ${them} in .omega/scheduled-tasks.json.`];
    return reply({ tasks, ...(skipped > 0 ? { skipped } : {}) }, [...(tasks.length === 0 ? ["no scheduled tasks"] : tasks.map(describeTask)), ...note].join("\n"));
  }
  if (cmd.kind === "cancel") {
    const hit = store.load().find((t) => t.id === cmd.id);
    if (hit === undefined) return reply({ error: `no task ${cmd.id}` }, `no task ${cmd.id}. /schedule list shows ids.`);
    store.keep((tasks) => tasks.map((t) => (t.id === cmd.id ? { ...t, status: "cancelled" as const } : t)));
    return reply({ cancelled: cmd.id }, `cancelled ${cmd.id}`);
  }
  if (cmd.kind === "fireEvent") {
    return reply({ error: "fire-event is interactive-only" }, "fire-event works in the interactive terminal; in line mode chain tasks with `on-event task:<id> <prompt>`.");
  }
  if (cmd.workflow !== undefined && resolveSavedWorkflowTarget(workspaceRoot, cmd.workflow.command, env, isReservedWorkflowCommand) === undefined) {
    return reply({ error: `saved workflow ${cmd.workflow.command} was not found or is invalid` }, `saved workflow ${cmd.workflow.command} was not found or is invalid. Edit it, validate it, then schedule again.`);
  }
  const status = cmd.trigger.kind === "every" ? "recurring" : cmd.trigger.kind === "event" ? "waiting" : "pending";
  const task: ScheduledTask = {
    id: `sch_${now.toString(36)}_${randomBytes(3).toString("hex")}`,
    prompt: cmd.prompt,
    ...(cmd.workflow !== undefined ? { workflow: cmd.workflow } : {}),
    trigger: cmd.trigger,
    status,
    createdAt: now,
    fireCount: 0, ...(ranAt !== undefined ? { ranAt } : {})
  };
  if (!lineModeSupports(task)) {
    return reply({ error: "monitor triggers need the interactive terminal" }, LINE_MODE_SCHEDULE_SCOPE);
  }
  store.keep((tasks) => [...tasks, userId === undefined ? task : { ...task, userId }]);
  return reply({ scheduled: task }, `scheduled ${describeTask(task)}`);
}

/** Said once while due tasks are not started because the schedule cannot be saved. */
export function scheduleNotSavedNotice(reason: string): string {
  return `scheduled tasks not started: ${reason}. They start on their own once it can be saved.`;
}

/** Said when a yes to a scheduled task's card does not count, because it could not be saved or the task is no longer held here. */
export function scheduleStoppedNotice(reason: string): string {
  return `the scheduled task did not go on: ${reason}.${reason === TAKEN_OVER ? "" : " Schedule it again once it can be saved."}`;
}

/** Said once by the next window of a person: this task's window was gone while the task ran or waited for its turn. */
export function scheduleCutOffNotice(task: ScheduledTask, queued = false): string {
  if (asksAgain(task)) return `"${sanitizeExternalTerminalText(task.prompt)}" did not run: its window closed ${task.status === "waiting" ? "before its turn. It still waits for the task before it" : "while it waited for your answer. It asks again now"}.`;
  return `"${sanitizeExternalTerminalText(task.prompt)}" was cut off: its window closed before the run ended. ${task.status === "recurring" ? "Its next run stays as planned" : queued ? "It waits in the queue: /queue shows it" : "It is not run again; schedule it anew if you still need it"}.`;
}

export function createScheduleSlashCommand<Ctx>(
  input: ScheduleSlashCommandInput
): ChatSlashCommand<Ctx> {
  return {
    name: "/schedule",
    aliases: ["/schedules"],
    summary: "run a prompt later, on a repeat, or as a reminder — interactive terminal",
    acceptsArgs: true,
    source: "builtin",
    match: (line) => ["/schedule", "/schedules"].includes(slashToken(line)),
    run: async (line) => {
      const json = input.json || /(^|\s)--json(\s|$)/u.test(line);
      const args = line.trim().split(/\s+/).filter((a) => a !== "--json");
      if (input.workspaceRoot !== undefined && args.length > 1) {
        writeOut(input.io, runLineModeSchedule(input.workspaceRoot, line, json, (input.now ?? Date.now)(), input.io.env ?? process.env, input.isReservedWorkflowCommand ?? (() => false), saySchedulesNotSaved(input.io), ownField(input, "userId"), input.place?.()));
        return;
      }
      writeOut(input.io, formatScheduleAvailabilityReceipt(json, input.workspaceRoot !== undefined));
    }
  };
}

export function formatScheduleAvailabilityReceipt(json: boolean, lineModeAvailable = false): string {
  if (json) {
    return `${JSON.stringify({
      schedule: {
        protocol: SCHEDULE_PROTOCOL,
        available: lineModeAvailable,
        surface: lineModeAvailable ? "line-mode" : "interactive-terminal",
        reason: lineModeAvailable ? LINE_MODE_SCHEDULE_SCOPE : "The scheduler runs in the interactive chat terminal; this session is line mode.",
        usage: SCHEDULE_USAGE,
        openInteractive: "omega chat",
        fleetScheduleCommand: "omega fleet schedule create --mode studio",
        localAlternatives: LOCAL_ALTERNATIVES,
        scheduled: false,
        modelTurn: false
      }
    })}\n`;
  }
  if (lineModeAvailable) {
    return [
      "",
      `  ${SCHEDULE_USAGE}`,
      `    ${LINE_MODE_SCHEDULE_SCOPE}`,
      "    Open it: run `omega chat` (no arguments) and type /schedule there.",
      `    ${LOCAL_ALTERNATIVES.join("  ·  ")}`,
      "    Server-side schedules: omega fleet schedule create --mode studio (against omega serve)",
      "    Nothing was scheduled by this command.",
      "    Details: /schedule --json",
      ""
    ].join("\n");
  }
  return [
    "",
    "  /schedule — available in the interactive terminal",
    `    There it runs a prompt later: ${SCHEDULE_USAGE}`,
    "    Open it: run `omega chat` (no arguments) and type /schedule there.",
    `    Here instead: ${LOCAL_ALTERNATIVES.join("  ·  ")}`,
    "    Server-side schedules: omega fleet schedule create --mode studio (against omega serve)",
    "    Nothing was scheduled by this command.",
    "    Details: /schedule --json",
    ""
  ].join("\n");
}

/**
 * Answers a `/schedule` that failed because the scheduled-task file cannot be read, so that it does not end the chat.
 * A `script` gets the reason on stderr too. False when the caller has to throw the error on; after true a script still ends with exit status 1.
 */
export function answeredScheduleProblem(error: unknown, line: string, output: { readonly io: ChatCommandIo; readonly json: boolean; readonly script: boolean }): boolean {
  if (!(error instanceof ScheduledTasksUnreadableError)) return false;
  const json = output.json || line.split(/\s+/u).includes("--json");
  const text = sanitizeExternalTerminalText(error.message);
  writeOut(output.io, json ? `${JSON.stringify({ schedule: { error: error.message } })}\n` : `${text}\n`);
  if (output.script) (output.io.stderr ?? process.stderr).write(`omega chat: /schedule: ${text}\n`);
  return true;
}

/** Line mode's one line about a scheduled-task file that cannot be written; on stderr, so that it is never part of an answer. */
export function saySchedulesNotSaved(io: ChatCommandIo): (text: string) => void {
  return (text) => { (io.stderr ?? process.stderr).write(`${sanitizeExternalTerminalText(text)}\n`); };
}

/** What Omega's own prompt to continue a task tree may work on at one moment: the latest tree, and what the chat may touch. */
export interface ScheduledContinuationScope {
  /**
   * The receipt of the latest tree. It is written once, with every step in it. How far the steps have come is not in it, so a
   * tree that went on is still the same tree.
   */
  readonly tree: Pick<ChatTaskTreeReceiptRecord, "id" | "receipt"> | undefined;
  /** The permission settings, as one comparable text. */
  readonly permissions: string;
  /** No task tree is asked about at all: full access, or a card that was answered for the whole chat. */
  readonly unasked: boolean;
}

/** The parts of a task that a yes is for. */
type AllowedTask = Pick<ScheduledTask, "id" | "prompt" | "trigger">;

/** The yes to one schedule, as digests of what it was given for. */
interface Allowed {
  readonly prompt: string;
  readonly trigger: string;
  readonly tree: string;
  readonly permissions: string;
}
type SavedYes = Allowed & { readonly folder: string; readonly id: string };

const MAX_SAVED_YESES = 200;
const digest = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
const continuesTree = (prompt: string): boolean => parseTaskTreeBackgroundContinuationPrompt(prompt) !== undefined;

/** The prompt and when it runs, without the next time of a repeating one: that moves on with each run. */
function taskDigests({ prompt, trigger }: AllowedTask): Pick<Allowed, "prompt" | "trigger"> {
  const when = trigger.kind === "every" ? { kind: trigger.kind, intervalMs: trigger.intervalMs } : trigger;
  return { prompt: digest(prompt.trim()), trigger: digest(when) };
}

function scopeDigests({ tree, permissions }: ScheduledContinuationScope): Pick<Allowed, "tree" | "permissions"> {
  return { tree: tree === undefined ? "" : digest([tree.id, tree.receipt]), permissions: digest(permissions) };
}

/** `<omega home>/directory-trust/scheduled-continuations.json`: the schedules that the person allowed, by folder and task. */
export function scheduledContinuationsStorePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(directoryTrustStorePath(env)), "scheduled-continuations.json");
}

/** The saved list. A missing or unreadable file allows nothing. */
function savedYeses(env: NodeJS.ProcessEnv): SavedYes[] {
  const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  try {
    const raw: unknown = JSON.parse(readFileSync(scheduledContinuationsStorePath(env), "utf8"));
    const list = isRecord(raw) ? ownField(raw, "allowed") : undefined;
    const keys = ["folder", "id", "prompt", "trigger", "tree", "permissions"];
    return Array.isArray(list) ? list.filter((entry): entry is SavedYes => isRecord(entry) && keys.every((key) => typeof ownField(entry, key) === "string")) : [];
  } catch {
    return [];
  }
}

/**
 * The yes a person gives when they schedule Omega's prompt to continue a task tree. It counts for the tree, the permission
 * settings and the times of that moment, and for one run unless the schedule repeats. When the tree or the settings have
 * changed the prompt does not run, because nobody may be there to answer a card. A schedule with no yes that fits it, such as
 * one from an older version or one that was edited, gets the card.
 *
 * The yes is kept in the person's Omega home with the real path of the folder, so they can close the chat and go on there. The
 * schedule and the chat lie in the folder itself and can come with a copy of it, so they are no yes: a copied folder has none.
 */
export function createScheduledContinuations(input: {
  readonly workspaceRoot: string;
  readonly env: NodeJS.ProcessEnv;
  readonly now: () => ScheduledContinuationScope;
}) {
  const folder = resolveDirectoryKey(input.workspaceRoot);
  const allowed = new Map<string, Allowed>();
  const handedOver = new Map<string, AllowedTask>();
  let turn: { readonly yes: Allowed | undefined } | undefined;

  /** Put `entry` in the place of the saved yes to this task, or take the saved one away. */
  const save = (id: string, entry?: Allowed): void => {
    const file = scheduledContinuationsStorePath(input.env);
    const isThis = (saved: SavedYes): boolean => saved.folder === folder && saved.id === id;
    if (entry === undefined && !savedYeses(input.env).some(isThis)) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      withFileLockSync(`${file}.lock`, () => {
        const next = savedYeses(input.env).filter((saved) => !isThis(saved));
        if (entry !== undefined) next.push({ folder, id, ...entry });
        writeFileAtomicSync(file, `${JSON.stringify({ allowed: next.slice(-MAX_SAVED_YESES) }, null, 2)}\n`);
      }, { timeoutMs: 1_000 });
    } catch {
      // A yes that is not saved lasts for this chat, and a later one asks again.
    }
  };
  const forget = (id: string): void => {
    allowed.delete(id);
    save(id);
  };
  const yesFor = (task: AllowedTask): Allowed | undefined => {
    const yes = allowed.get(task.id) ?? savedYeses(input.env).find((saved) => saved.folder === folder && saved.id === task.id);
    const now = taskDigests(task);
    return yes?.prompt === now.prompt && yes.trigger === now.trigger ? yes : undefined;
  };
  const changedSince = (yes: Allowed): ScheduledTaskNotRun | undefined => {
    const now = scopeDigests(input.now());
    if (yes.tree !== now.tree) return "other-tree";
    return yes.permissions === now.permissions ? undefined : "permissions";
  };
  const refusal = (task: AllowedTask): ScheduledTaskNotRun | undefined => {
    if (!continuesTree(task.prompt) || input.now().unasked) return undefined;
    const yes = yesFor(task);
    return yes === undefined ? undefined : changedSince(yes);
  };

  return {
    /** A schedule was created here, by the person or by a call they allowed. */
    allow(task: ScheduledTask): ScheduledTask {
      if (continuesTree(task.prompt)) {
        const entry = { ...taskDigests(task), ...scopeDigests(input.now()) };
        allowed.set(task.id, entry);
        save(task.id, entry);
      }
      return task;
    },
    /** Why a due task may not run, or undefined when it may, or when the card asks. Any other prompt may run. */
    refusal,
    /** The schedule was cancelled, or its one time has passed. */
    forget,
    /** The prompt of the task goes to the chat, which can hold it behind a running turn. */
    handOver(task: ScheduledTask): void {
      if (continuesTree(task.prompt)) handedOver.set(task.id, task);
    },
    /**
     * A turn starts for the tasks with these ids; none for a turn of the person. They are checked again, because another tree can
     * have started while the prompt waited. The answer has those that may not run; when it has all of them, the turn may not.
     */
    startTurn(ids: readonly string[]): readonly { readonly id: string; readonly reason: ScheduledTaskNotRun }[] {
      turn = undefined;
      const tasks = ids.flatMap((id) => handedOver.get(id) ?? []);
      if (tasks.length === 0) return [];
      const refused: { readonly id: string; readonly reason: ScheduledTaskNotRun }[] = [];
      let yes: Allowed | undefined;
      for (const task of tasks) {
        const reason = refusal(task);
        if (reason === undefined) yes ??= yesFor(task);
        else refused.push({ id: task.id, reason });
      }
      turn = { yes };
      for (const task of tasks) {
        handedOver.delete(task.id);
        if (task.trigger.kind !== "every") forget(task.id); // it was for one run, and this is it
      }
      return refused;
    },
    /**
     * The trees that the running turn may drive with no card, or undefined when it needs one for any. A scheduled continuation
     * drives only the tree it was allowed for, also one that came back with the chat, and asks without a yes; any other turn
     * drives the trees that were started in this chat.
     */
    drivableTrees(startedHere: ReadonlySet<string>): ReadonlySet<string> | undefined {
      if (turn === undefined) return startedHere;
      const { yes } = turn;
      if (yes === undefined || changedSince(yes) !== undefined) return undefined;
      const { tree } = input.now();
      return new Set(tree === undefined ? [] : [tree.id]);
    }
  };
}
