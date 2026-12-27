/**
 * What runs beside the chat, from one source: the row at the bottom and the list behind it take it from the tray, and `/tasks`,
 * the line about an end and the goodbye take it from here, by the same rules and the same names.
 */
import { SWARM_TASK } from "../swarm-results.js";
import type { ProcessStatus, RunningProcess } from "../process-registry.js";
import { type TrayEntry, trayEntriesFromProcesses } from "./background-tray.js";
import { formatActivityElapsed } from "./live-activity.js";
import { fit } from "./step-words.js";

/** So much of a command stands in a line of the chat. */
const NAME_CELLS = 48;
/** And of the last line that it printed. */
const REASON_CELLS = 100;

const nameOf = ({ label }: Pick<TrayEntry, "label">): string => fit(label, NAME_CELLS);
const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;

/** Commands that outlive an answer. Without the line that the person has typed with `!`, which the chat shows, and without those of a step. */
function commandsOf(processes: readonly RunningProcess[], now: number): readonly TrayEntry[] {
  return trayEntriesFromProcesses(processes, now).filter(
    ({ kind, ownLine }) => kind === "shell" && ownLine !== true,
  );
}

/** How it ended, as far as anybody knows: only of a command that Omega itself started is the exit code known. */
const endWords = ({ status, since, endedAt }: TrayEntry): string => {
  const word = status === "failed" ? "failed" : status === "stale" ? "stopped" : "done";
  return endedAt === undefined
    ? word
    : `${word} after ${formatActivityElapsed(Math.max(0, endedAt - since))}`;
};

export interface CommandOfTasks {
  readonly id: string;
  readonly command: string;
  readonly status: ProcessStatus;
  readonly startedAt: string;
  readonly endedAt?: string;
  /** `npm run dev · 12m`, `npm run build · failed after 14s` */
  readonly words: string;
}

/** The commands beside the chat for `/tasks`: those that run, then the others, the last one that ended first. */
export function commandsForTasks(
  processes: readonly RunningProcess[],
  now: number = Date.now(),
): readonly CommandOfTasks[] {
  const entries = [...commandsOf(processes, now)].sort(
    (a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0),
  );
  const rows = entries.map((entry) => ({
    id: entry.id.replace(/^shell:/u, ""),
    command: entry.label,
    status: entry.status,
    startedAt: new Date(entry.since).toISOString(),
    ...(entry.endedAt === undefined ? {} : { endedAt: new Date(entry.endedAt).toISOString() }),
    words: `${nameOf(entry)} · ${entry.status === "running" ? formatActivityElapsed(now - entry.since) : endWords(entry)}`,
  }));
  return [
    ...rows.filter(({ status }) => status === "running"),
    ...rows.filter(({ status }) => status !== "running"),
  ];
}

/** The same as rows of `/tasks`; empty when there is none. */
export function commandRows(commands: readonly CommandOfTasks[]): readonly string[] {
  const part = (title: string, rows: readonly CommandOfTasks[]): readonly string[] =>
    rows.length === 0 ? [] : [`  ${title}`, ...rows.map(({ words }) => `    ${words}`)];
  return [
    ...part(
      "Running now",
      commands.filter(({ status }) => status === "running"),
    ),
    ...part(
      "Ended",
      commands.filter(({ status }) => status !== "running"),
    ),
  ];
}

/**
 * One line of the chat about a command that ended by itself: `npm run build is done, after 1m 33s.` Undefined for one that
 * somebody stopped, which the chat says already, and for a process of which nobody knows how it ended.
 */
export function endLine(
  entry: TrayEntry,
): { readonly job: string; readonly line: string } | undefined {
  const job = /^shell:(job_.+)$/u.exec(entry.id)?.[1];
  if (
    job === undefined ||
    entry.endedAt === undefined ||
    (entry.status !== "done" && entry.status !== "failed")
  )
    return undefined;
  const after = formatActivityElapsed(Math.max(0, entry.endedAt - entry.since));
  const last = entry.detail === undefined ? "" : fit(entry.detail, REASON_CELLS);
  return {
    job,
    line:
      entry.status === "done"
        ? `${nameOf(entry)} is done, after ${after}.`
        : `${nameOf(entry)} failed after ${after}${last === "" ? "." : `: ${last}`}`,
  };
}

/** The goodbye: what ends with this window. Empty when nothing does. */
export function stoppedWithChat(
  processes: readonly RunningProcess[],
  now: number = Date.now(),
): string {
  const commands = commandsOf(processes, now)
    .filter(({ status }) => status === "running")
    .map(nameOf);
  const running = trayEntriesFromProcesses(processes, now).filter(
    ({ kind, status }) => kind === "task" && status === "running",
  );
  const isSwarm = ({ detail }: TrayEntry): boolean => detail === SWARM_TASK;
  const swarms = running.filter(isSwarm).map((entry) => `the swarm “${nameOf(entry)}”`);
  const tasks = running
    .filter((entry) => !isSwarm(entry))
    .map((entry) => `the task “${nameOf(entry)}”`);
  if (commands.length + tasks.length + swarms.length === 0) return "";
  const found =
    swarms.length === 0
      ? ""
      : ` What ${swarms.length === 1 ? "its" : "their"} agents found is kept: open the chat again, and /team shows it.`;
  const kept =
    tasks.length === 0
      ? ""
      : ` What ${tasks.length === 1 ? "the task" : "the tasks"} did so far is kept: open the chat again, and /tasks shows how to go on with it.`;
  return `Stopped with this chat: ${listed([...commands, ...swarms, ...tasks])}.${found}${kept}\n`;
}
