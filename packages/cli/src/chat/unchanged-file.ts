import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";

/** What was read of a file. `state` says which state of the file that was; it is left out while the file is too new to be told from its next one. */
export interface FileRead {
  readonly bytes: Buffer;
  readonly state?: string;
}

/**
 * Two changes within one tick of a disk's clock have the same time, and the coarsest disk in use counts in steps of two seconds. So a file
 * is known again by its times only when it had not been changed for longer than that when it was read.
 */
const TOO_NEW_MS = 3_000;

/**
 * The bytes of `file`, read again only when it is another file or was changed since `last`. Its inode, size and both of its times are asked
 * for at every call, so a change counts at the very next one. The time of the change of the inode is among them: whoever puts the time of the
 * content back cannot put that one back. The file is opened for it, not only looked up, because a network drive answers a look from memory
 * and asks its server when a file is opened. Throws what reading would throw.
 */
export function readIfChanged(file: string, last: FileRead | undefined): FileRead {
  const fd = openSync(file, "r");
  try {
    const now = Date.now();
    const before = stateOf(fd);
    if (last?.state !== undefined && last.state === before.state) return last;
    const bytes = readFileSync(fd);
    const isOld = now - before.changedMs >= TOO_NEW_MS;
    return isOld && stateOf(fd).state === before.state ? { bytes, state: before.state } : { bytes };
  } finally {
    closeSync(fd);
  }
}

function stateOf(fd: number): { readonly state: string; readonly changedMs: number } {
  const { dev, ino, size, mtimeNs, ctimeNs, mtimeMs, ctimeMs } = fstatSync(fd, { bigint: true });
  return {
    state: [dev, ino, size, mtimeNs, ctimeNs].join(" "),
    changedMs: Number(mtimeMs > ctimeMs ? mtimeMs : ctimeMs),
  };
}
