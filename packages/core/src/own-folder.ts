import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { withFileStoreLock } from "./file-store-lock.js";

/**
 * Whether a folder that was there before is Omega's own: a `.omega` of this user, or a folder in one. Only such a one
 * is closed to other users (mode 0700). Any other may serve others too (a project folder, a mounted volume), so it
 * keeps its rights, and only the files in it are private.
 */
export function isOwnFolder(folder: string): boolean {
  try {
    const info = lstatSync(folder); // a link is no directory here: what it leads to stays as it is
    const mine = info.isDirectory() && info.uid === process.getuid?.();
    return mine && realpathSync(folder).split(path.sep).includes(".omega");
  } catch {
    return false;
  }
}

/**
 * The lock itself makes a missing folder without naming its rights. Here it is made for this user alone, and without a
 * wait: the lock serves the saves of a process in the order they reach it, and after a wait an older one could come last.
 */
export async function withPrivateStoreLock<T>(
  file: string,
  storeName: string,
  operation: () => Promise<T>,
): Promise<T> {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileStoreLock(file, storeName, operation);
}
