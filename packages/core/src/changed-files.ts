// Finds out whether anything in some folders changed since a moment, by the date of every file: one concern. A sandbox asks this after
// a command where no rule of the kernel holds a protected folder (sandbox.ts changedSince), one level of folders after the other. Such
// a folder can hold a million files. Asked one by one through Node's file threads they take half a minute; the `find` of the system
// takes a second or three.

import { lstat, type Stats } from "node:fs";
import { readdir, readlink } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { spawn } from "./own-programs.js";

export interface FoundIn {
  /** Whether something has a date since then. */
  readonly isChanged: boolean;
  /** The links, which are not followed here. */
  readonly links: readonly string[];
  /** The folders in them, for a search of their own. */
  readonly folders: readonly string[];
  /** What this search leaves to the caller: what cannot be read, what is on another disk, and folders and links whose names are no UTF-8. */
  readonly others: readonly string[];
  /** False when `signal` ended the search. */
  readonly isComplete: boolean;
}

/** Only the system's own program, never one that a `PATH` names. Where it is not there, the caller looks itself. */
const FIND = "/usr/bin/find";
/**
 * What `find` is asked of the folders it reads from its input, for their names are nobody's business and a command line is open to every
 * user of the computer. It prints links, folders with the number of their disk, folders that cannot be read, and the date of what is
 * newer than the moment that follows, each with a zero byte at its end. It follows no link and goes no level deeper.
 */
const QUESTION = [
  "-P",
  "-files0-from",
  "-",
  "-mindepth",
  "1",
  "-maxdepth",
  "1",
  "(",
  "-type",
  "l",
  "-printf",
  "l%p\\0",
  "-o",
  "-type",
  "d",
  "(",
  "-readable",
  "-executable",
  "-printf",
  "d%D %p\\0",
  "-o",
  "-printf",
  "x%p\\0",
  ")",
  ")",
  ",",
  "-newerct",
] as const;

/** How much later than now (ms) the date of a change can be: the clock of a file system can be some milliseconds off. */
const CLOCK_LAG_MS = 20;
/** The most of them at once. More are hardly faster. */
const MOST_AT_ONCE = 4;
/** The most folders for one of them. */
const MOST_FOLDERS = 400;

/** What `find` printed, in which each letter stands for one byte, or undefined where it could not read all it was asked for. */
function ask(
  args: readonly string[],
  folders: readonly string[],
  signal: AbortSignal,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const program = spawn(FIND, args, {
      cwd: "/",
      env: { LC_ALL: "C" },
      stdio: ["pipe", "pipe", "ignore"],
      signal,
      killSignal: "SIGKILL",
    });
    const printed: Buffer[] = [];
    program.stdout.on("data", (part: Buffer) => {
      printed.push(part);
    });
    program.stdin.on("error", () => undefined); // it ended before it read all: its exit code says so
    program.on("error", () => resolve(undefined));
    program.on("close", (code) =>
      resolve(code === 0 ? Buffer.concat(printed).toString("latin1") : undefined),
    );
    program.stdin.end(folders.map((folder) => `${folder}\0`).join(""));
  });
}

/** Whether this system has a `find` that reads folders from its input: GNU findutils since 4.9.0. */
let isUsable: Promise<boolean> | undefined;
function canAsk(): Promise<boolean> {
  return ask(
    ["-files0-from", "-", "-maxdepth", "0", "-printf", "%p"],
    ["/"],
    AbortSignal.timeout(2_000),
  ).then((printed) => printed === "/");
}

/**
 * Looks at everything directly in these folders, which are on the disk with this number, for a change since `since`. Undefined where
 * the system has no program for it: the caller then looks itself.
 */
export async function findChangedIn(
  given: readonly string[],
  since: number,
  disk: number,
  signal: AbortSignal,
): Promise<FoundIn | undefined> {
  if (process.platform !== "linux" || !(await (isUsable ??= canAsk()))) return undefined;
  const links: string[] = [],
    folders: string[] = [],
    others: string[] = [],
    ended = new AbortController();
  // Half of the cores stay free for other programs.
  const atOnce = Math.max(1, Math.min(MOST_AT_ONCE, Math.floor(availableParallelism() / 2))),
    size = Math.max(1, Math.min(MOST_FOLDERS, Math.ceil(given.length / atOnce)));
  let isChanged = false,
    next = 0;
  const take = (record: string): void => {
    const kind = record[0],
      space = record.indexOf(" "),
      number = record.slice(1, space);
    if (kind === "c") {
      const at = Number(number) * 1_000,
        isOnDisk = Number(record.slice(space + 1)) === disk;
      isChanged ||= at >= since && (!isOnDisk || at <= Date.now() + CLOCK_LAG_MS);
      if (isChanged) ended.abort(); // the first change is enough
      return;
    }
    const name = Buffer.from(record.slice(kind === "d" ? space + 1 : 1), "latin1").toString();
    if (kind === "x" || name.includes("\ufffd") || (kind === "d" && Number(number) !== disk))
      others.push(name);
    else if (kind === "l") links.push(name);
    else if (kind === "d") folders.push(name);
  };
  const work = async (): Promise<void> => {
    while (next < given.length && !isChanged && !signal.aborted) {
      const part = given.slice(next, (next += size));
      // A millisecond more: the date itself decides, and `find` takes only what is newer than the moment.
      const printed = await ask(
        [...QUESTION, `@${((since - 1) / 1_000).toFixed(3)}`, "-printf", "c%C@ %D\\0"],
        part,
        ended.signal,
      );
      // Something went away meanwhile, or cannot be read: the caller looks at these folders by its own rules.
      if (printed === undefined) others.push(...part);
      else for (const record of printed.split("\0")) if (record !== "") take(record);
    }
  };
  const late = new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  // One that is still at work when the time ends, such as on a disk that does not answer, is not waited for.
  await Promise.race([Promise.all(Array.from({ length: atOnce }, work)), late]);
  const isComplete = !signal.aborted || isChanged;
  ended.abort();
  return { isChanged, links, folders, others, isComplete };
}

/** Entries that are asked for at the same time. */
const AT_ONCE = 64;

export interface MetadataTreeEntry {
  readonly absolute: string;
  readonly relative: string;
}

export interface MetadataTreeOptions {
  /** Left out, with everything below it. */
  readonly isExempt: (absolute: string) => boolean;
  /** A folder whose own size and times say nothing, because something below it may change. */
  readonly hasExemptBelow: (absolute: string) => boolean;
  readonly signal?: AbortSignal | undefined;
  readonly onLink?: ((absolute: string, target: string) => void) | undefined;
}

/**
 * What stands in a folder and below it, without opening a file or following a link: one record for each entry, with its
 * path, kind, mode, size and times, and where a link leads.
 *
 * This runs before and after every command. Each entry is looked at with one callback, not with promises: the disk answers in
 * a few microseconds, and in a process with context storages each promise costs more than that. Folders and links are few.
 *
 * The records are in no order. Rejects at the first error that is not a missing entry, and when `signal` has aborted.
 */
export function metadataTreeRecords(
  root: MetadataTreeEntry,
  options: MetadataTreeOptions,
): Promise<string[]> {
  const { isExempt, hasExemptBelow, signal, onLink } = options;
  return new Promise((resolve, reject) => {
    const records: string[] = [];
    const pending: (MetadataTreeEntry | undefined)[] = [root];
    let cursor = 0;
    let active = 0;
    let settled = false;

    const done = (record: string): void => {
      active -= 1;
      if (settled) return;
      records.push(record);
      pump();
    };
    const failed = (entry: MetadataTreeEntry, error: unknown): void => {
      if (settled) return;
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
        return done(`${entry.relative}\0missing`);
      settled = true;
      reject(error);
    };
    /** `then` for an answer of the disk; what it throws counts like an error of the disk. */
    const answered =
      <T>(entry: MetadataTreeEntry, then: (answer: T) => void) =>
      (answer: T): void => {
        if (settled) return;
        try {
          then(answer);
        } catch (thrown) {
          failed(entry, thrown);
        }
      };
    const look = (entry: MetadataTreeEntry): void => {
      try {
        signal?.throwIfAborted();
      } catch (error) {
        return failed(entry, error);
      }
      const seen = answered(entry, (info: Stats) => {
        const kind = info.isDirectory()
          ? "dir"
          : info.isFile()
            ? "file"
            : info.isSymbolicLink()
              ? "symlink"
              : "other";
        const record = (target = "", bare = false): string =>
          [
            entry.relative,
            kind,
            String(info.mode),
            bare ? "exempt-dir-size" : String(info.size),
            bare ? "exempt-dir-mtime" : String(info.mtimeMs),
            bare ? "exempt-dir-ctime" : String(info.ctimeMs),
            target,
          ].join("\0");
        if (kind === "dir") {
          readdir(entry.absolute).then(
            answered(entry, (names: string[]) => {
              const written = record("", hasExemptBelow(entry.absolute));
              // One by one: a very wide folder has more entries than a call takes arguments.
              for (const name of names) {
                const absolute = path.join(entry.absolute, name);
                if (!isExempt(absolute))
                  pending.push({
                    absolute,
                    relative: entry.relative === "." ? name : `${entry.relative}/${name}`,
                  });
              }
              done(written);
            }),
            (error: unknown) => failed(entry, error),
          );
        } else if (kind === "symlink") {
          readlink(entry.absolute).then(
            answered(entry, (target: string) => {
              onLink?.(entry.absolute, target);
              done(record(target));
            }),
            (error: unknown) => failed(entry, error),
          );
        } else {
          done(record());
        }
      });
      lstat(entry.absolute, (error, info) => (error === null ? seen(info) : failed(entry, error)));
    };
    const pump = (): void => {
      while (!settled && active < AT_ONCE && cursor < pending.length) {
        const entry = pending[cursor];
        pending[cursor] = undefined;
        cursor += 1;
        if (entry === undefined || isExempt(entry.absolute)) continue;
        active += 1;
        look(entry);
      }
      if (settled || active > 0 || cursor < pending.length) return;
      settled = true;
      resolve(records);
    };
    pump();
  });
}
