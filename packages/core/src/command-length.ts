/**
 * @module command-length
 *
 * Whether a command is too long for this system to start it, said with the system's own limit and the way out. Only a sure
 * "yes" counts: a command near the limit is started, and the system says whether it could.
 */
import { readFileSync } from "node:fs";

/** Linux: one argument has at most this many memory pages, its end included. */
const PAGES_PER_ARGUMENT = 32;

/** The smallest and the largest memory page of any Linux system; the largest is taken where the real size is not told. */
const SMALLEST_PAGE = 4_096;
const LARGEST_PAGE = 65_536;

/** macOS: all arguments together with the environment, in bytes. */
const MACOS_LIMIT = 1_048_576;

/** Windows: the whole command line, in characters, its end included. */
const WINDOWS_LIMIT = 32_767;

const NOTHING_RAN = "The command did not start, and nothing of it ran: ";
const WAY_OUT =
  " Write the long text to a file first, in parts if it is very long, then run a short command that reads the file.";

/** For a command the system refused as too long although its arguments alone are not. */
export const TOO_LONG_WITH_ENVIRONMENT = `${NOTHING_RAN}together with its environment it is longer than this system can start a program with.${WAY_OUT}`;

/** What Linux tells every program at its start, as pairs of numbers of 8 bytes; the size of a memory page is number 6. */
function linuxPageSize(): number {
  try {
    const told = new Uint8Array(readFileSync("/proc/self/auxv"));
    const pairs = new BigUint64Array(told.buffer, 0, Math.floor(told.length / 16) * 2);
    for (let i = 0; i < pairs.length; i += 2) if (pairs[i] === 6n) return Number(pairs[i + 1]);
  } catch {
    // Not told: only what no system could start is too long.
  }
  return LARGEST_PAGE;
}

/** {@link commandTooLongToStart} on a system named by the caller. */
export function tooLongToStartOn(
  platform: NodeJS.Platform,
  argv: readonly string[],
  pageSize: () => number = linuxPageSize,
): string | undefined {
  const say = (what: string, limit: number, forWhat: string): string =>
    `${NOTHING_RAN}${what}, and this system takes fewer than ${limit.toLocaleString("en-US")}${forWhat}.${WAY_OUT}`;
  const bytes = argv.map((each) => Buffer.byteLength(each));
  if (platform === "linux") {
    const longest = bytes.reduce((most, size) => Math.max(most, size), 0);
    if (longest < PAGES_PER_ARGUMENT * SMALLEST_PAGE) return undefined;
    const limit = PAGES_PER_ARGUMENT * pageSize();
    return longest < limit
      ? undefined
      : say(
          `one argument of it has ${longest.toLocaleString("en-US")} bytes`,
          limit,
          " for one argument",
        );
  }
  // each argument has an end or a space behind it
  const together = (sizes: readonly number[]): number =>
    sizes.reduce((sum, size) => sum + size + 1, 0);
  if (platform === "darwin") {
    const size = together(bytes);
    return size < MACOS_LIMIT
      ? undefined
      : say(
          `its arguments have ${size.toLocaleString("en-US")} bytes`,
          MACOS_LIMIT,
          " for all arguments and the environment together",
        );
  }
  if (platform === "win32") {
    const size = together(argv.map((each) => each.length)) - 1;
    return size < WINDOWS_LIMIT
      ? undefined
      : say(`its command line has ${size.toLocaleString("en-US")} characters`, WINDOWS_LIMIT, "");
  }
  return undefined;
}

/**
 * Why this system cannot start a program with `argv` (the program and its arguments), with its limit and the way out, or
 * `undefined` when it may be able to. For commands that start on this computer: another one has limits of its own.
 */
export function commandTooLongToStart(argv: readonly string[]): string | undefined {
  return tooLongToStartOn(process.platform, argv);
}
