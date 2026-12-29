/**
 * Takes rows out of the files of past turns (`trajectories.jsonl`), which hold the text of a chat's turns, for `omega memory erase`
 * and `/delete`. Whose a row is the caller says (chat-words-left.ts). Many chats append to such a file and none takes a lock, so
 * what one appends while the file is replaced is moved to the new one.
 */
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  linkSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { renameSyncWithRetry, withFileLockSync, writeFileAtomicSync } from "@omega/core";
import { ownField } from "../own-fields.js";
import { type Said, saidIn } from "./damaged-lines.js";
import { chatKey, markedChat } from "./deleted-chat-turns.js";

export type TurnRow = Record<string, unknown>;

export interface ErasedRows {
  readonly goes: (row: TurnRow) => boolean;
  /** Whether a damaged line can be a row that goes, by what can still be read in it. */
  readonly mayGo: (said: Said) => boolean;
}

/** A file that could not be read or changed. `code` is the system's, such as `EROFS`. */
export interface FailedFile {
  readonly file: string;
  readonly code: string;
}

export interface RowsErased {
  readonly erased: number;
  /** Of the erased rows: their ids, and the requests they had. */
  readonly ids: readonly string[];
  readonly goals: readonly string[];
  readonly failed: readonly FailedFile[];
}

class FileError extends Error {
  constructor(
    readonly file: string,
    readonly code: string,
  ) {
    super(`a file of past turns cannot be read or changed (${code})`);
  }
}

/** Erases the rows that go from each of `files`, and from what a stopped erase left beside it. One that fails does not stop the rest. */
export function eraseTurnRows(files: readonly string[], rows: ErasedRows): RowsErased {
  const failed: FailedFile[] = [],
    gone: string[] = [];
  for (const file of new Set(files.map(behindLink))) {
    // The file and what is left of it have most rows twice.
    const ofFile = new Set<string>();
    const noted = (name: string, work: () => readonly string[]): void => {
      try {
        for (const line of work()) ofFile.add(line);
      } catch (error) {
        failed.push(
          error instanceof FileError
            ? { file: error.file, code: error.code }
            : { file: name, code: codeOf(error) },
        );
      }
    };
    noted(file, () => eraseIn(file, rows));
    noted(path.dirname(file), () => {
      for (const name of leftovers(file)) noted(name, () => eraseInLeftover(name, file, rows));
      return [];
    });
    gone.push(...ofFile);
  }
  const values = (field: string): string[] =>
    gone.flatMap((line) => {
      const value = ownField(rowOf(line) ?? {}, field);
      return typeof value === "string" ? [value] : [];
    });
  return { erased: gone.length, ids: values("id"), goals: values("goal"), failed };
}

function codeOf(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  return code ?? (message.startsWith("Timed out") ? "in use" : "unknown");
}

/** A chat writes through a symbolic link, so an erase must reach the file behind it. */
function behindLink(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

function rowOf(line: string): TurnRow | undefined {
  try {
    const row: unknown = JSON.parse(line);
    return row !== null && typeof row === "object" ? (row as TurnRow) : {};
  } catch {
    return undefined; // damaged
  }
}

interface Sifted {
  readonly gone: readonly string[];
  readonly kept: readonly string[];
}

function sift(bytes: Buffer, { goes }: ErasedRows): Sifted {
  const gone: string[] = [],
    kept: string[] = [];
  for (const line of bytes.toString("utf8").split("\n")) {
    if (line.trim() === "") continue;
    const row = rowOf(line);
    (row !== undefined && goes(row) ? gone : kept).push(line);
  }
  return { gone, kept };
}

/**
 * `kept` without the lines that mark an erased chat as deleted (deleted-chat-turns.ts): they name the chat, its folder and its user.
 * One stays while a turn of that chat does: without the line, a new chat would recall the turn.
 */
function withoutMarks(kept: readonly string[], { goes }: ErasedRows): readonly string[] {
  const marks = new Map<string, string | undefined>(),
    turns = new Set<string | undefined>();
  for (const line of kept) {
    const row = rowOf(line),
      chat = markedChat(row);
    if (chat === undefined) turns.add(chatKey(row));
    else if (goes(chat)) marks.set(line, chatKey(chat));
  }
  return marks.size === 0
    ? kept
    : kept.filter((line) => !marks.has(line) || turns.has(marks.get(line)));
}

/** What `work` finds in the open file; `none` for a missing one. */
function onFile<T>(file: string, none: T, work: (fd: number) => T): T {
  let fd: number | undefined;
  try {
    // A link can lead to a pipe or a device, and reading one of these may never end.
    const stats = statSync(file, { throwIfNoEntry: false });
    if (stats === undefined) return none;
    if (!stats.isFile()) throw new FileError(file, "not a file");
    fd = openSync(file, "r");
    return work(fd);
  } catch (error) {
    if (error instanceof FileError) throw error;
    if (fd === undefined && codeOf(error) === "ENOENT") return none;
    throw new FileError(file, codeOf(error));
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** How long a chat that opened the file before it was replaced gets to finish its one short write. */
const SETTLE_MS = 20;

/** The rows that went. The lock is for another erase: with two at once, the second would write back what the first took out. */
function eraseIn(file: string, rows: ErasedRows): readonly string[] {
  const hasWork = (bytes: Buffer): boolean => {
    const { gone, kept } = sift(bytes, rows);
    return gone.length > 0 || withoutMarks(kept, rows).length < kept.length;
  };
  if (!onFile(file, false, (fd) => hasWork(readFileSync(fd)))) return [];
  return withFileLockSync(
    `${file}.lock`,
    () =>
      onFile<readonly string[]>(file, [], (fd) => {
        const read = readFileSync(fd),
          whole = read.lastIndexOf(0x0a) + 1,
          first = sift(read.subarray(0, whole), rows),
          kept = withoutMarks(first.kept, rows);
        if (!hasWork(read)) return [];
        if (kept.length === 0) rmSync(file, { force: true });
        else replaceOpenFile(file, `${kept.join("\n")}\n`);
        // What follows the last whole line, and what a chat has appended to the replaced file since, which is still open here.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SETTLE_MS);
        const rest = sift(Buffer.concat([read.subarray(whole), readFileSync(fd)]), rows);
        if (rest.kept.length > 0)
          appendFileSync(file, `${rest.kept.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
        return [...first.gone, ...rest.gone];
      }),
    { timeoutMs: 5_000 },
  );
}

/** Remove a file that another program may have open: Node tries again only with `recursive`. */
function removeFile(file: string): void {
  rmSync(file, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
}

/**
 * `text` takes the place of what is in `file`, which the caller holds open. Windows refuses to rename another file over an open one,
 * but lets the open one be moved: there it goes aside, the new text gets its name, and it is removed. The new text is written
 * before anything moves, and never replaces a file that another chat has made meanwhile: that chat's rows stay in it. From the
 * move on, an error names the file aside, which still has every row. What a stop on the way leaves is a {@link LEFTOVER}.
 */
export function replaceOpenFile(file: string, text: string, platform = process.platform): void {
  if (platform !== "win32") return writeFileAtomicSync(file, text);
  const old = `${file}.${randomUUID()}.old`,
    next = `${old}.new`;
  writeFileAtomicSync(next, text);
  try {
    renameSyncWithRetry(file, old);
  } catch (error) {
    removeFile(next);
    throw error;
  }
  try {
    try {
      linkSync(next, file); // refuses a name that is taken
    } catch {
      appendFileSync(file, text, { encoding: "utf8", mode: 0o600 });
    }
    removeFile(next);
    removeFile(old);
  } catch (error) {
    throw new FileError(old, codeOf(error));
  }
}

/** The end of the names {@link replaceOpenFile} gives the old file and the new text while it works. */
const LEFTOVER =
  /\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.old(?:\.new)?$/u;

/** What a replacement that was stopped halfway, or could not remove the old file, left beside `file`: rows are in it. */
export function leftovers(file: string): string[] {
  const folder = path.dirname(file);
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter(
        ({ name }) => LEFTOVER.test(name) && name.replace(LEFTOVER, "") === path.basename(file),
      )
      .filter((entry) => entry.isFile())
      .map(({ name }) => path.join(folder, name));
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(codeOf(error))) return [];
    throw error;
  }
}

/**
 * Erases the rows of the leftover `name` that go. Those that stay may be nowhere else, so they stay in it; when `file` has them all,
 * the leftover is removed. No chat adds rows to it, so it is closed before it is replaced, which Windows needs.
 */
function eraseInLeftover(name: string, file: string, rows: ErasedRows): readonly string[] {
  const { gone, kept: all } = onFile<Sifted>(name, { gone: [], kept: [] }, (fd) =>
      sift(readFileSync(fd), rows),
    ),
    kept = withoutMarks(all, rows);
  if (gone.length === 0 && kept.length === all.length) return [];
  const live = new Set(
    onFile<readonly string[]>(file, [], (fd) => sift(readFileSync(fd), rows).kept),
  );
  if (kept.every((line) => live.has(line))) removeFile(name);
  else writeFileAtomicSync(name, `${kept.join("\n")}\n`);
  return gone;
}

/** Whether what can be read of a damaged line says that it can be one of the rows that go. */
export const mayBeErased = (line: string, { mayGo }: ErasedRows): boolean => mayGo(saidIn(line));
