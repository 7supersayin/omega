/**
 * `/restart` on macOS and Linux: this process becomes the install's own `omega` command, in the version a new start runs.
 *
 * A child would work too, as after `/cd`, but the process that waits for it stays: about 200 MB, and an old version that
 * cannot be removed, for every update a person takes while a chat is open. The process id and the terminal stay the same.
 *
 * With the launcher this is the one place outside the resolver that starts JavaScript by replacing the process
 * (scripts/release/load-sites.mjs, PROCESS_REPLACEMENT_SITES). `command` is the file the person's next `omega` would
 * run: npm's link, Homebrew's script, or the launcher of an install.sh copy. It is never a name that is looked up.
 *
 * Every chat loads this file, so it loads nothing heavy. And nothing is loaded at the restart itself: `npm install` by hand
 * can have taken the files of this version away by then.
 */
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { endChildren } from "./own-children.js";

const SCRIPT = /\.[cm]?js$/u;

/** Why {@link becomeCommand} could not start `command`, or undefined. */
export function commandProblem(command: string): string | undefined {
  try {
    if (!statSync(command).isFile()) return `${command} is not a file`;
    // Node runs a script it can read; a wrapper script must be executable.
    accessSync(command, SCRIPT.test(realpathSync(command)) ? constants.R_OK : constants.X_OK);
    return undefined;
  } catch {
    return `${command} is missing or cannot be run`;
  }
}

export interface BecomeSeams {
  readonly endChildren?: () => Promise<void>;
  readonly replace?: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => void;
}

/**
 * End this process and become `command`. Every `exit` handler runs first, because a replaced process never emits `exit`:
 * the terminal is put back and the session marker is removed. Node ends the process when the replacement fails, so the
 * caller asks {@link commandProblem} before it closes anything. Returns when `isWanted` says no at the last moment.
 */
export async function becomeCommand(
  command: string,
  args: readonly string[],
  options: {
    /** The Node to run a script with: the one of this process, not the first one on PATH. The version that is ready was tested with it. */
    readonly node: string;
    readonly env: NodeJS.ProcessEnv;
    readonly cwd: string;
    readonly isWanted?: () => boolean;
  },
  seams: BecomeSeams = {},
): Promise<void> {
  if (!path.isAbsolute(command) || command.includes("\0"))
    throw new Error("a restart needs the absolute path of the omega command");
  const argv = SCRIPT.test(realpathSync(command))
    ? [options.node, ...process.execArgv, command, ...args]
    : [command, ...args];
  const env = Object.fromEntries(
    Object.entries(options.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  process.chdir(options.cwd);
  process.emit("exit", 0);
  // The handlers can take a tenth of a second and end a child. A signal that came meanwhile is heard here as well.
  await (seams.endChildren ?? endChildren)();
  // From here on nothing waits: a save that begins now would be cut off (own-children.ts).
  if (options.isWanted?.() === false) return;
  if (seams.replace !== undefined) return seams.replace(argv[0]!, argv, env);
  process.execve?.(argv[0]!, argv, env);
}
