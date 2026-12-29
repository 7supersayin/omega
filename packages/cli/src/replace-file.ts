import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Put a finished temporary file in the place of a file that may already be there: `rename`, plus patience on Windows.
 * Windows refuses the rename while any other program has the old file open, even one that only reads it for a moment
 * (a second omega, a virus scanner, a backup). Trying again for a moment is enough; a refusal that stays is thrown as
 * it came. Elsewhere this is one plain `rename`.
 */
const PAUSE_MS = 10;
/** The caller's thread stands still meanwhile, so shorter than {@link PATIENCE_MS}. */
const PATIENCE_SYNC_MS = 500;
const PATIENCE_MS = 2_000;
const HELD_OPEN: ReadonlySet<unknown> = new Set(["EPERM", "EBUSY", "EACCES"]);

function mayPass(error: unknown, deadline: number): boolean {
  return (
    process.platform === "win32" &&
    HELD_OPEN.has((error as NodeJS.ErrnoException).code) &&
    Date.now() < deadline
  );
}

export function replaceFileSync(temporary: string, file: string): void {
  const deadline = Date.now() + PATIENCE_SYNC_MS;
  for (;;) {
    try {
      renameSync(temporary, file);
      return;
    } catch (error) {
      if (!mayPass(error, deadline)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS);
    }
  }
}

/**
 * {@link replaceFileSync} for what a person decided, such as kept rules, trusted folders and settings. It waits until the
 * disk has the new file: a power cut can empty one that nobody waited for. Every writer of such a file has to do this.
 */
export function replaceFileOnDiskSync(
  temporary: string,
  file: string,
  replace: (temporary: string, file: string) => void = replaceFileSync,
): void {
  tryFlush(temporary, "r+");
  replace(temporary, file);
  flushFolderOf(file);
}

/** The same for a file that is written in its place, such as one that may be a link. */
export function writeFileOnDiskSync(file: string, text: string, options?: { mode: number }): void {
  writeFileSync(file, text, options);
  tryFlush(file, "r+");
  flushFolderOf(file);
}

/** Waits until the disk knows which files are in the folder of `file`, also after one was deleted. Windows cannot do that. */
export function flushFolderOf(file: string): void {
  if (process.platform !== "win32") tryFlush(path.dirname(file), "r");
}

/** A disk that cannot do it, or fails at it, is no reason to refuse the write. Windows flushes only what is open for writing. */
function tryFlush(name: string, flags: "r" | "r+"): void {
  try {
    const fd = openSync(name, flags);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // as it was before anybody waited
  }
}

export async function replaceFile(temporary: string, file: string): Promise<void> {
  const deadline = Date.now() + PATIENCE_MS;
  for (;;) {
    try {
      await rename(temporary, file);
      return;
    } catch (error) {
      if (!mayPass(error, deadline)) throw error;
      await sleep(PAUSE_MS);
    }
  }
}
