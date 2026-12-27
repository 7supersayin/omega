/**
 * Where a git command puts a file without a word about it: `git mv src/a.txt .npmrc`, or `git stash`, which puts changed files back. A
 * yes for git commands covers no place that the plain command asks about each time.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { regExpTest } from "../own-fields.js";
import {
  folderForEdits,
  HOLDS_SECRETS,
  isFolder,
  type OpenFolder,
  placeOnDisk,
} from "./looking-commands.js";
import { isLoadedAlone, moveTarget, objectionToMove, objectionToName } from "./yes-kinds.js";

const NOT_READ = "Omega cannot read which files this changes";
const OTHER_ENDING = "the file would get another ending";
/** So many files of a moved folder are looked at by their names. */
const MOST_FILES = 2_000;

/** What a person should read about these places before a yes. `puts`: as the sandbox writes them down, from the top of `root`. */
export function objectionsToPuts(
  root: string | undefined,
  puts: readonly string[],
): readonly string[] {
  if (puts.length === 0) return [];
  const folder = root === undefined ? undefined : folderForEdits(root);
  if (folder === undefined) return [NOT_READ];
  return [...new Set(puts.flatMap((put) => objectionToPut(folder, put) ?? []))];
}

function objectionToPut(folder: OpenFolder, put: string): string | undefined {
  let places: unknown;
  try {
    places = JSON.parse(put);
  } catch {
    return NOT_READ; // it was cut off
  }
  const [from, to] = Array.isArray(places) ? (places as readonly unknown[]) : [];
  if (typeof to !== "string" || (from !== null && typeof from !== "string")) return NOT_READ;
  if (from === null) return to === "." ? NOT_READ : objectionToFile(folder, to);
  const source = path.resolve(folder.root, from);
  // The line makes this folder first. Where that fails, the file would get the name of the folder.
  const ending = path.extname(to.slice(0, -1));
  if (to.endsWith("/") && !isFolder(path.resolve(folder.root, to)))
    return (
      objectionToFile(folder, to.slice(0, -1)) ??
      (ending === "" || ending === path.extname(from) ? undefined : OTHER_ENDING) ??
      objectionToPut(folder, JSON.stringify([from, `${to}${path.basename(from)}`]))
    );
  return isFolder(source) && placeOnDisk(source) === source
    ? objectionToFolder(folder, from, path.relative(folder.root, moveTarget(folder.root, from, to)))
    : objectionToMove(folder, from, to);
}

/** The same questions as for a plain command, from the name alone. */
function objectionToFile(folder: OpenFolder, place: string): string | undefined {
  const name = place.split(path.sep).join("/");
  if (isLoadedAlone(name)) return `${path.basename(name)} is loaded by programs by itself`;
  return regExpTest(HOLDS_SECRETS, name)
    ? "this names a file that holds secrets"
    : objectionToName(folder, name);
}

/** A folder that is moved: each file in it leaves one place and comes to another. */
function objectionToFolder(folder: OpenFolder, from: string, to: string): string | undefined {
  const open = [""];
  let left = MOST_FILES;
  for (const inside of open) {
    const own =
      objectionToFile(folder, path.join(from, inside)) ??
      objectionToFile(folder, path.join(to, inside));
    if (own !== undefined) return own;
    let entries;
    try {
      entries = readdirSync(path.join(folder.root, from, inside), { withFileTypes: true });
    } catch {
      return NOT_READ;
    }
    for (const entry of entries) {
      left -= 1;
      if (left < 0) return NOT_READ;
      const file = path.join(inside, entry.name);
      if (entry.isDirectory()) open.push(file);
      const found =
        objectionToFile(folder, path.join(from, file)) ??
        objectionToFile(folder, path.join(to, file));
      if (found !== undefined) return found;
    }
  }
  return undefined;
}
