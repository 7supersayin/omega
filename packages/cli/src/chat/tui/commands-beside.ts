import type { RunShellJobs } from "@omega/core";
import { redactSensitiveText } from "../local-diagnostics.js";
import { COMMAND_OF_A_STEP } from "../process-registry.js";
import { hidesAPart } from "../card-part-hidden.js";
import { withPartHiddenNote } from "../terminal-text-sanitizer.js";
import type { GovernedCommandRow } from "./governed-process-groups.js";

/** What the chat knows of the command that a process belongs to. */
export interface CommandOfProcess {
  /** As it was started: `bash -lc npm start`. */
  readonly expectedCommand: string;
  /** Its own program is over. */
  readonly ended: boolean;
  /** The process group that it was started in. */
  readonly group?: number | undefined;
}

/** A command as it was typed, without the shell that runs it. It says when more than a secret of it is hidden. */
export function wordsOfCommand(expectedCommand: string): string {
  const words = expectedCommand.replace(/^(?:\S*\/)?(?:ba|z|da)?sh -l?c /u, "");
  const shown = redactSensitiveText(words);
  return hidesAPart(words, shown) ? withPartHiddenNote(shown) : shown;
}

/**
 * The line of a command that was started to run beside the chat, for a list on the screen: it says when a part of it is hidden. The table
 * gives a line only with its secrets masked, so each is looked at when it starts.
 */
export function linesOfJobs(
  table: RunShellJobs,
): (job: ReturnType<RunShellJobs["list"]>[number]) => string {
  const hidden = new Set<string>();
  const own = table as RunShellJobs & {
    launch?: (...start: readonly unknown[]) => { readonly id: string };
  };
  const launch = own.launch?.bind(table);
  if (launch !== undefined)
    own.launch = (...start) => {
      const job = launch(...start);
      const [, , , line] = start;
      const shown = table.list().find(({ jobId }) => jobId === job.id)?.commandLine;
      if (typeof line === "string" && shown !== undefined && hidesAPart(line, shown))
        hidden.add(job.id);
      return job;
    };
  return ({ jobId, command, commandLine = command }) =>
    hidden.has(jobId) ? withPartHiddenNote(commandLine) : commandLine;
}

/**
 * How a process of a command stands in the list of what runs: by the words of the command, and whether a step of an answer
 * waits for it. The process that was started is the command itself, or the program with which Omega watches over it: a step
 * names the command, and neither runs beside the chat, also not in the moment in which it ends. What goes on when it is over
 * does run beside the chat.
 */
export function commandRow(
  row: GovernedCommandRow,
  command: CommandOfProcess | undefined,
): { readonly command: string; readonly detail?: string } {
  if (command === undefined) return { command: row.command };
  const isItself = row.leaderIsGone !== true && row.pid === command.group;
  const isOfTheGroup = row.pgid === command.group;
  return {
    command: isOfTheGroup ? wordsOfCommand(command.expectedCommand) : row.command,
    ...(isItself || !command.ended ? { detail: COMMAND_OF_A_STEP } : {}),
  };
}
