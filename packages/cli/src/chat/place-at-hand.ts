/**
 * Whether the disk under a place answers at once. A folder of the network that is gone does not: whoever asks about a file in it
 * waits for minutes, and the chat window with them. So nothing is asked there that is not needed.
 */
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { isPathInsideRoot } from "@omega/core";
import { placeElsewhere } from "./other-computer.js";

/** The kinds of disks that lie on another computer, or behind a program that answers for them. */
const FAR_DISK =
  /^(?:nfs\d?|cifs|smb\w*|ncpfs|afs|9p|ceph|glusterfs|lustre|beegfs|gfs2?|ocfs2|davfs|autofs|fuse(?:\..+)?)$/u;
/** More links than that on one way lead in a circle. */
const MOST_LINKS = 40;

/** Goes the way to `place` part by part and reads its links, so it never asks about anything on such a disk itself. */
export function isAtHand(place: string, far: readonly string[] = farFoldersNow()): boolean {
  if (placeElsewhere(place) !== undefined) return false;
  let target = path.resolve(place);
  for (let links = 0; links <= MOST_LINKS; links += 1) {
    if (process.platform !== "linux" && !isWhereOmegaWorks(target)) return false;
    const next = linkOnTheWay(target, far);
    if (next === "far") return false;
    if (next === undefined) return true;
    target = next;
  }
  return false;
}

/** Where the first link on the way leads, with the rest of the way behind it. */
function linkOnTheWay(target: string, far: readonly string[]): string | "far" | undefined {
  const { root } = path.parse(target);
  let at = root;
  const names = target.slice(root.length).split(path.sep);
  for (const [nth, name] of names.entries()) {
    at = path.join(at, name);
    if (far.includes(at)) return "far";
    try {
      const found = lstatSync(at, { throwIfNoEntry: false });
      if (found === undefined) return undefined;
      if (found.isSymbolicLink())
        return path.resolve(path.dirname(at), readlinkSync(at), ...names.slice(nth + 1));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The table of the disks is written by the system itself, so reading it never waits. */
function farFoldersNow(): readonly string[] {
  if (process.platform !== "linux") return [];
  try {
    return farFolders(readFileSync("/proc/self/mountinfo", "utf8"));
  } catch {
    return [];
  }
}

/** The folders on which such disks lie, by the table of Linux. */
export function farFolders(table: string): readonly string[] {
  return table.split("\n").flatMap((line) => {
    const [own = "", disk = ""] = line.split(" - ");
    const folder = own.split(" ")[4];
    if (folder === undefined || !FAR_DISK.test(disk.split(" ")[0] ?? "")) return [];
    return [
      folder.replace(/\\([0-7]{3})/gu, (_, sign: string) => String.fromCharCode(parseInt(sign, 8))),
    ];
  });
}

/** Without such a table: the folders in which Omega reads and writes anyway. On Windows that is the whole drive. */
function isWhereOmegaWorks(place: string): boolean {
  const folders = [homedir(), tmpdir(), process.cwd()].filter((folder) => folder !== "");
  if (process.platform === "win32")
    return folders.some(
      (folder) => path.parse(folder).root.toLowerCase() === path.parse(place).root.toLowerCase(),
    );
  return [...folders, "/tmp", "/private/tmp", "/private/var/folders"].some((folder) =>
    isPathInsideRoot(folder, place),
  );
}
