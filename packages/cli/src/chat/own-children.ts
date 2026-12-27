/**
 * The end of a chat that `/restart` replaces (become-command.ts): the program that takes the place of this process has its
 * process id and its children, and knows of neither what they mean nor that they are there.
 *
 * - A child of the old program would lie dead below the chat, from the moment it ends until the chat ends. So the children
 *   end first, while somebody still takes note of it.
 * - A save that is cut off leaves its lock. The lock names a process that lives, so the new chat would wait for it. So the
 *   change comes at a moment when no file is being read or written.
 */
import { channel } from "node:diagnostics_channel";
import { setTimeout as sleep } from "node:timers/promises";
import type { ChildProcess } from "../own-programs.js";

/** How long a child has to end when its input is closed, how long after each signal, and how long the last save has. */
const STEP_MS = 500;
const running = new Set<ChildProcess>();

// Node tells of each child it makes, whoever asks for it: the MCP client starts its servers itself.
channel("child_process").subscribe((message) => {
  const { process: child } = message as { readonly process: ChildProcess };
  running.add(child);
  child.once("exit", () => running.delete(child));
  // One that could not be started has no number, and never ends.
  queueMicrotask(() => {
    if (child.pid === undefined) running.delete(child);
  });
});

/** Without a pipe to this process a child is meant to outlive it: a background update, a browser. */
const hasPipe = ({ stdin, stdout, stderr }: ChildProcess): boolean =>
  (stdin ?? stdout ?? stderr) !== null;
/** Node's names for a file operation under way, and for a file that is being closed. */
const filesAtWork = (): boolean =>
  process.getActiveResourcesInfo().some((what) => /^(?:FSReq|CloseReq)/u.test(what));

/**
 * Ends the children that talk to this process and waits until they are gone and no file is at work. The end of their input
 * is enough for most; one that does not go gets SIGTERM, then SIGKILL. This takes {@link STEP_MS} four times at most. The
 * caller must go on without another wait: a save could begin in it.
 */
export async function endChildren(stepMs = STEP_MS): Promise<void> {
  const left = (): ChildProcess[] => [...running].filter(hasPipe);
  const until = async (isDone: () => boolean): Promise<void> => {
    const end = performance.now() + stepMs;
    // One round at least: a child that has ended already is taken note of there.
    do await sleep(5);
    while (!isDone() && performance.now() < end);
  };
  for (const child of left()) child.stdin?.destroy();
  await until(() => left().length === 0);
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (left().length === 0) break;
    for (const child of left()) child.kill(signal);
    await until(() => left().length === 0);
  }
  await until(() => left().length === 0 && !filesAtWork());
}
