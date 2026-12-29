import { randomUUID } from "node:crypto";
import {
  type Stats,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isatty } from "node:tty";
import { quotedToCopy } from "../copy-line.js";
import { isInContainer } from "./in-container.js";

/** Homes that were not there when this process started. When one is there later, Omega made it. */
const missingAtStart = new Set<string>();

export function noteMissingHome(home: string): void {
  missingAtStart.add(path.resolve(home));
}

/** Whether the folder is a `.omega` or lies in one, once every link on the way to it is followed. */
export function isOmegaFolder(folder: string): boolean {
  return realpathSync(folder).split(path.sep).includes(".omega");
}

/** Whether a folder that is there is Omega's own and belongs to this user. A link is not: what it leads to may be anything. */
function isOwnFolder(folder: string): boolean {
  try {
    const info = lstatSync(folder);
    return (
      info.isDirectory() &&
      info.uid === process.getuid?.() &&
      (missingAtStart.has(path.resolve(folder)) || isOmegaFolder(folder))
    );
  } catch {
    return false;
  }
}

/**
 * Whether Omega may take this folder away from other users (mode 0700): only one that it has just made, or a `.omega`
 * of this user and what lies in it. Every other folder was there before Omega and may serve others too (a shared
 * project, a mounted volume, /home): it keeps its rights, and only what Omega puts into it is private.
 * `made` is what mkdir returned, the first folder that it made.
 */
export function mayClose(folder: string, made?: string): boolean {
  if (process.platform === "win32") return false; // private-file-windows.ts looks after the rights there
  if (made !== undefined && !path.relative(made, folder).startsWith("..")) return true;
  if (isOwnFolder(folder)) return true;
  noteOpenHome(folder);
  return false;
}

/**
 * Whether others than the owner have one of these rights (as for everybody: 4 read, 2 write, 1 enter). On most Linux
 * systems each user has a group of their own with their own number, and with umask 0002 new files are open to it: that
 * is nobody else.
 */
export function othersHave(info: Pick<Stats, "mode" | "uid" | "gid">, rights: number): boolean {
  const own = info.gid === info.uid;
  return (info.mode & (own ? rights : rights | (rights << 3))) !== 0;
}

/** The home as a person can type it into a shell. One that no quotes keep whole is named by what it is set with. */
export function shownForShell(home: string): string {
  const isSet = Boolean(process.env["OMEGA_HOME"]?.trim());
  return quotedToCopy(path.resolve(home)) ?? (isSet ? '"$OMEGA_HOME"' : "~/.omega");
}

/** What the disk says about a file that Omega makes there now for this user alone. Undefined when it cannot make one. */
export function newFileIn(folder: string): Stats | undefined {
  const mine = path.join(folder, `.omega-owner-${randomUUID()}.tmp`);
  let opened: number | undefined;
  try {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
    opened = openSync(mine, flags, 0o600);
    return fstatSync(opened);
  } catch {
    return undefined;
  } finally {
    if (opened !== undefined) {
      closeSync(opened);
      rmSync(mine, { force: true });
    }
  }
}

/** Not on a drive that gives every file one owner or the same rights: a Windows drive in WSL, a USB stick, some network drives. */
export function keepsUsersApart(folder: string): boolean {
  const info = newFileIn(folder);
  return info === undefined || (info.uid === process.getuid?.() && !othersHave(info, 6));
}

/** An empty file in the home: Omega has said that the drive does not keep users apart. Few people can change their drive. */
const DRIVE_NOTED = "drive-noted";

/** Whether this is the first time for this home. Where nothing can be saved, it is once for each run. */
function isFirstTimeFor(home: string): boolean {
  try {
    closeSync(openSync(path.join(home, DRIVE_NOTED), "wx", 0o600));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "EEXIST";
  }
}

const leftOut = new Set<string>();

/** From here on nothing of this file or folder in the Omega home is used: it belongs to another account (home-entries.ts). */
export function leaveOut(place: string): void {
  leftOut.add(path.resolve(place));
}

export function isLeftOut(place: string): boolean {
  return leftOut.has(path.resolve(place));
}

let openHomeNoted = false;

/**
 * Say once, on stderr, that others can read the Omega home, when it is a folder whose rights Omega leaves alone.
 * With `written`, only when they can change it too. In a container there are no other users of the computer.
 */
export function noteOpenHome(folder: string, written = false): void {
  if (openHomeNoted || process.platform === "win32" || isInContainer()) return;
  const home = process.env["OMEGA_HOME"]?.trim() || path.join(homedir(), ".omega");
  if (path.resolve(folder) !== path.resolve(home)) return;
  let info: Stats;
  try {
    info = statSync(folder);
  } catch {
    return;
  }
  if (!info.isDirectory()) return; // OMEGA_HOME=/dev/null: nobody may be told to change the rights of that
  if (!othersHave(info, written ? 2 : 7) || isOwnFolder(folder)) return;
  openHomeNoted = true;
  const name = shownForShell(folder);
  const can = `can read${othersHave(info, 2) ? " and change" : ""}`;
  const isApart = keepsUsersApart(folder);
  if (!isApart && !isFirstTimeFor(folder)) return; // `omega doctor` still says it
  const line = isApart
    ? `Other users of this computer ${can} Omega's home folder ${name}. ` +
      `Omega's own files in it are private. If nobody else needs the folder, run \`chmod 700 ${name}\`. ` +
      "Otherwise set OMEGA_HOME to a folder of Omega's own.\n"
    : `Omega's home folder ${name} is on a drive that does not keep users apart, so other users of this computer ${can} ` +
      "what Omega saves there: to keep it private, set OMEGA_HOME to a folder on another drive.\n";
  // The full-screen chat owns the terminal while it runs, so there the line comes when Omega ends.
  if (isatty(0) && process.stdin.isRaw) process.once("exit", () => void process.stderr.write(line));
  else process.stderr.write(line);
}

/**
 * Create a private Omega directory with mode 0700 even under a permissive umask (e.g. 0002), and take one of Omega's
 * own that others can open away from them (see mayClose).
 */
export function ensurePrivateOmegaDir(dir: string): void {
  const made = mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!mayClose(dir, made)) return;
  try {
    if ((statSync(dir).mode & 0o077) !== 0) chmodSync(dir, 0o700);
  } catch {
    // Best-effort tightening; downstream private-file checks enforce permissions.
  }
}

/**
 * Opens the `.omega` of a folder to its owner before a question about the folder, when it is the person's own and
 * closed to them. A chat opens it at its start: the question has to say before that what is in it.
 */
export function openOwnOmegaDir(workspaceRoot: string): void {
  if (process.platform === "win32") return;
  const dir = path.join(workspaceRoot, ".omega");
  try {
    const found = lstatSync(dir);
    if (found.isDirectory() && found.uid === process.getuid?.() && (found.mode & 0o700) !== 0o700)
      chmodSync(dir, 0o700);
  } catch {
    // Not there, or not to be opened: the question then says that it could not be read.
  }
}
