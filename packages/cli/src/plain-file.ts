/**
 * The one way Omega reads a file that a folder brings. The folder decides what lies there: a named pipe, a device or a
 * link to itself must neither hold a start up nor end it. An ordinary file is read as before, whatever is in it. No
 * Omega import here but the text reader's: the first frame of `omega chat` loads it.
 */
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  type Stats,
} from "node:fs";
import { decodeTextFile, parseJsonText } from "./json-file.js";

const MB = 1024 * 1024;
/** The largest file that is read: far above any settings, and still read in less than a second. */
export const PLAIN_FILE_BYTES = 64 * MB;

/** What lies at a path cannot be read as a file; the message says why in plain words. */
export class PlainFileError extends Error {}

/** The bytes of a regular file of at most `most` bytes. Throws else, and never waits for another program. */
export function readPlainFileSync(file: string, most = PLAIN_FILE_BYTES): Buffer {
  const found = foundAt(file);
  if (found !== undefined) checkFile(found, most); // a pipe or a device is not opened at all
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    checkFile(fstatSync(fd), most); // it may have been exchanged meanwhile
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** What is there; undefined when that cannot be told: opening it then says why. */
function foundAt(file: string): Stats | undefined {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
}

/** {@link readPlainFileSync} as text, decoded as every file that a person wrote. */
export const readPlainTextSync = (file: string, most?: number): string =>
  decodeTextFile(readPlainFileSync(file, most));

/** The same, parsed as JSON. */
export const readPlainJsonSync = (file: string, most?: number): unknown =>
  parseJsonText(readPlainTextSync(file, most));

/** A folder is let through: reading it fails at once, with the words of the system. */
function checkFile(found: Stats, most: number): void {
  if (found.isDirectory()) return;
  if (!found.isFile()) throw new PlainFileError(`it is ${otherKind(found)}`);
  if (found.size > most) {
    const limit = most < MB ? `${most / 1024} KB` : `${most / MB} MB`;
    throw new PlainFileError(`it is larger than ${limit}`);
  }
}

function otherKind(found: Stats): string {
  if (found.isFIFO()) return "a named pipe";
  return found.isSocket() ? "a socket" : "a device";
}

/** Why the file cannot be read, in plain words. Undefined when it can, and when nothing is there. It is not opened. */
export function whyNotRead(file: string, most = PLAIN_FILE_BYTES): string | undefined {
  return problemAt(file, (found) => {
    if (found.isDirectory()) throw new PlainFileError("it is a folder");
    checkFile(found, most);
    accessSync(file, constants.R_OK);
  });
}

/** The same for a folder: whether its names can be listed and what is in it can be reached. */
export function whyNotListed(folder: string): string | undefined {
  return problemAt(folder, (found) => {
    if (!found.isDirectory()) throw new PlainFileError("it is not a folder");
    accessSync(folder, constants.R_OK | constants.X_OK);
  });
}

function problemAt(at: string, check: (found: Stats) => void): string | undefined {
  let isLink = false;
  try {
    isLink = lstatSync(at).isSymbolicLink();
    check(statSync(at));
    return undefined;
  } catch (error) {
    if (error instanceof PlainFileError) return error.message;
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR")
      return isLink ? "it is a link that leads nowhere" : undefined;
    if (code === "ELOOP") return "it is a link that leads back to itself";
    if (code === "EACCES" || code === "EPERM") return "you may not read it";
    return `the system says ${code ?? "no more"}`;
  }
}

/** The names in a folder, sorted, at most `most`; none when it cannot be listed. */
export function namesIn(folder: string, most: number): readonly string[] {
  try {
    return readdirSync(folder).sort().slice(0, most);
  } catch {
    return [];
  }
}
