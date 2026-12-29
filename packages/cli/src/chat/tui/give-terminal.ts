/** What the screen does, beside its own switches, before a program that runs beside the chat gets the terminal (`!vim a.txt`). */
import type { ReadStream } from "node:tty";
import { execFileSync } from "../../own-programs.js";
import { CURSOR_AS_IT_WAS } from "./hardware-cursor.js";
import { type TtyControlStream, writeTtyControlSequence } from "./terminal-input.js";

const CURSOR_SHOW = `${CURSOR_AS_IT_WAS}\x1b[?25h`;
const CURSOR_HIDE = "\x1b[?25l";

/** The device of the terminal in which the chat stands, such as `/dev/pts/3`. */
export function deviceOfTerminal(): string | undefined {
  try {
    const name = execFileSync("tty", [], {
      encoding: "utf8",
      stdio: ["inherit", "pipe", "ignore"],
      timeout: 2_000,
    }).trim();
    return name.startsWith("/dev/") ? name : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The chat reads no key any more, and the terminal works as before the chat: else each of both would get a part of what is typed. Returns
 * what takes it back.
 */
export async function giveKeysAway(
  stdin: ReadStream,
  stdout: TtyControlStream | undefined,
): Promise<() => void> {
  const readers = stdin.listeners("readable") as (() => void)[];
  for (const reader of readers) stdin.off("readable", reader);
  // The stream looks at its listeners in the next turn. Before that it would not stop.
  await new Promise((resolve) => setImmediate(resolve));
  stdin.pause();
  stdin.setRawMode(false);
  if (stdout?.isTTY === true) writeTtyControlSequence(stdout, CURSOR_SHOW);
  return () => {
    if (stdout?.isTTY === true) writeTtyControlSequence(stdout, CURSOR_HIDE);
    stdin.setRawMode(true);
    for (const reader of readers) stdin.on("readable", reader);
  };
}
