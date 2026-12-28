/**
 * Files that agents have made and that are not in the person's folder: they said "not now", stopped the agents, or Omega
 * ended in the middle. The files lie in `.omega/society-copies/<run>/root`, and the folder of the run says what it began from,
 * so that they can be shown and brought in later, also by another Omega: `bringIn` of `delegate_to_society`. No agent starts.
 *
 * What is known of them is read from the disk each time. A run whose Omega still lives and works is none of them.
 */
import {
  appendFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { SocietyWorkDirectorySnapshotEntry } from "@omega/core";
import { ownField, regExpTest } from "../own-fields.js";
import {
  type SocietyMemberCopiesRun,
  type SocietyMemberCopiesStart,
  SOCIETY_COPIES_DIRECTORY,
} from "../society/member-copies.js";
import { notes } from "./copies-noted.js";
import { omegaWrote } from "./request-lines.js";
import { isHomeFolder } from "./team-folder.js";

const PROTOCOL = "omega-kept-files/v1";
/** What the folder held when the copy was made: large, and read only to bring files in. */
const START = "start.json";
/** One name in a line for each file that an agent has changed. */
const MADE = "made.txt";
/** Small, and read before each message. */
const STATE = "kept.json";
const RUN_NAME = /^society-[A-Za-z0-9._-]{1,120}$/u;
/** So many are told of, the newest ones. */
const MOST_TOLD = 3;

export interface KeptRun {
  readonly run: string;
  /** The folder that the files belong into. */
  readonly folder: string;
  readonly files: number;
  /** When its agents began, in milliseconds. */
  readonly at: number;
}

/** The runs whose agents this process has at work now, or whose card is open. */
const atWork = new Set<string>();

/** Notes in the folder of the run what it began from. Called before an agent starts. */
export function noteBegin(
  { runId, runDirectory, start }: SocietyMemberCopiesRun,
  linkedNames: readonly string[],
): void {
  atWork.add(runDirectory);
  const { snapshot, staging } = start;
  const saved = {
    protocol: PROTOCOL,
    entries: [...snapshot.entries],
    skipped: snapshot.skipped,
    given: [...staging.given],
    linkedNames,
  };
  writeFileSync(path.join(runDirectory, START), JSON.stringify(saved));
  writeState(runDirectory, { run: runId, at: Date.now(), pid: process.pid });
}

const writeState = (runDirectory: string, state: object): void =>
  writeFileSync(path.join(runDirectory, STATE), JSON.stringify({ protocol: PROTOCOL, ...state }));

/** One more file that an agent has written, taken away or moved here. */
export function noteMade(runDirectory: string, file: string): void {
  try {
    appendFileSync(path.join(runDirectory, MADE), `${JSON.stringify(file)}\n`);
  } catch {
    // Only the number after a crash comes from here.
  }
}

/** The work is over, and the person has not taken `files` files. */
export function noteKept({ runId, runDirectory }: SocietyMemberCopiesRun, files: number): void {
  atWork.delete(runDirectory);
  try {
    const at = readState(runDirectory)?.at ?? Date.now();
    writeState(runDirectory, { run: runId, at, files });
  } catch {
    // The folder of the run is gone: then nothing is kept.
  }
}

/** The work is over and the files are in the folder, or there were none. What still lies there is not offered again. */
export function noteTaken({ runDirectory }: SocietyMemberCopiesRun): void {
  noteOver(runDirectory);
  if (!existsSync(runDirectory)) return;
  try {
    writeState(runDirectory, { at: Date.now(), files: 0 });
  } catch {
    // As above.
  }
}

const noteOver = (runDirectory: string): void => void atWork.delete(runDirectory);

/** The run whose kept files a call wants. Such a call starts no agent, so nobody is asked whether agents may start. */
export function keptRunIn(given: unknown): string | undefined {
  if (!isObject(given)) return undefined;
  const [children, run] = ["children", "bringIn"].map((name) => ownField(given, name));
  return typeof run === "string" &&
    run.trim() !== "" &&
    !(Array.isArray(children) && children.length > 0)
    ? run.trim()
    : undefined;
}

const read = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

function readState(
  runDirectory: string,
): { readonly at: number; readonly pid?: number; readonly files?: number } | undefined {
  const saved = read(path.join(runDirectory, STATE));
  if (!isObject(saved) || ownField(saved, "protocol") !== PROTOCOL) return undefined;
  const [at, pid, files] = ["at", "pid", "files"].map((name) => ownField(saved, name));
  if (!isCount(at)) return undefined;
  return { at, ...(isCount(pid) ? { pid } : {}), ...(isCount(files) ? { files } : {}) };
}

/** The files of this run wait for the person. */
export const isKept = (runDirectory: string): boolean => (readState(runDirectory)?.files ?? 0) > 0;

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** True only when `dir` exists as a real directory and is not a symbolic link. */
function realDirectory(dir: string): boolean {
  try {
    const info = lstatSync(dir, { throwIfNoEntry: false });
    return info !== undefined && info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

/** The files that agents have written and that are there. One that an agent took away again is none. */
export function filesMade(runDirectory: string): readonly string[] {
  if (!realDirectory(runDirectory) || !realDirectory(path.join(runDirectory, "root"))) return [];
  try {
    const names = new Set(readFileSync(path.join(runDirectory, MADE), "utf8").split("\n"));
    names.delete("");
    return [...names].flatMap((name) => {
      const file: unknown = JSON.parse(name);
      return typeof file === "string" && existsSync(path.join(runDirectory, "root", file))
        ? [file]
        : [];
    });
  } catch {
    return [];
  }
}

/** The runs whose files wait for the person, the newest first. */
export function keptRuns(workspaceRoot: string): readonly KeptRun[] {
  // In the home folder a team works in a folder below it (team-folder.ts).
  if (!isHomeFolder(workspaceRoot)) return keptIn(workspaceRoot);
  return [...new Set(notes().map(({ folder }) => folder))]
    .flatMap(keptIn)
    .sort((a, b) => (a.run < b.run ? 1 : -1));
}

function keptIn(folder: string): readonly KeptRun[] {
  const copies = path.join(folder, SOCIETY_COPIES_DIRECTORY);
  if (!realDirectory(copies)) return [];
  let names: string[];
  try {
    names = readdirSync(copies).filter((name) => regExpTest(RUN_NAME, name));
  } catch {
    return [];
  }
  return names
    .sort()
    .reverse()
    .slice(0, 50)
    .flatMap((run) => {
      const directory = path.join(copies, run);
      if (!realDirectory(directory) || !realDirectory(path.join(directory, "root"))) return [];
      const state = atWork.has(directory) ? undefined : readState(directory);
      if (state === undefined) return [];
      const { at, pid, files } = state;
      // The Omega that had these agents is still there, and so may they be.
      if (files === undefined && pid !== undefined && pid !== process.pid && isAlive(pid))
        return [];
      const made = files ?? filesMade(directory).length;
      return made === 0 ? [] : [{ run, folder, files: made, at }];
    });
}

const filesOf = (count: number): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}`;

/** What a request says of them, with an empty line behind it; "" when there are none. No name of a file: those are not Omega's words. */
export function keptForModel(workspaceRoot: string | undefined): string {
  const kept = workspaceRoot === undefined ? [] : keptRuns(workspaceRoot).slice(0, MOST_TOLD);
  if (kept.length === 0) return "";
  return `${omegaWrote(
    [
      "Finished files of agents that are kept and NOT in the folder, because the person has not taken them yet:",
      ...kept.map(
        ({ run, folder, files, at }) =>
          `- ${filesOf(files)}${folder === workspaceRoot || workspaceRoot === undefined ? "" : ` for ${JSON.stringify(path.relative(workspaceRoot, folder))}`}, made ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC: bringIn "${run}"`,
      ),
      "When the person wants them, call delegate_to_society with only `bringIn`: they see these files again and no agent starts. They are not lost, and nobody has to make them again. Say nothing of them unless it matters for the message.",
    ].join("\n"),
  )}\n\n`;
}

/** What the person reads of them when a chat opens. */
export function keptForPerson(workspaceRoot: string): string | undefined {
  const [newest, ...others] = keptRuns(workspaceRoot);
  if (newest === undefined) return undefined;
  const all = [newest, ...others].reduce((sum, { files }) => sum + files, 0);
  const isHere = newest.folder === workspaceRoot;
  const place = isHere
    ? "this folder"
    : others.every(({ folder }) => folder === newest.folder)
      ? `~/${path.relative(workspaceRoot, newest.folder).split(path.sep).join("/")}`
      : "their folders";
  return `${filesOf(all)} of agents ${all === 1 ? "is" : "are"} finished and not in ${place} yet. ${BRING_THEM_IN}`;
}

/** The way back, in the words that the person can write. */
export const BRING_THEM_IN = 'Write "bring them in" to see them again.';

/** What such a run began from, as it was noted; undefined for a run that is not there or not whole. */
export function startOfKept(
  workspaceRoot: string,
  run: string,
):
  | {
      readonly runId: string;
      readonly folder: string;
      readonly start: SocietyMemberCopiesStart;
      /** The folders that the copy links, by name. */
      readonly linkedNames: readonly string[];
    }
  | undefined {
  const folder = keptRuns(workspaceRoot).find((one) => one.run === run)?.folder;
  if (folder === undefined) return undefined;
  const copiesRoot = path.join(folder, SOCIETY_COPIES_DIRECTORY);
  const runDirectory = path.join(copiesRoot, run);
  const stagingRoot = path.join(runDirectory, "root");
  if (!realDirectory(copiesRoot) || !realDirectory(runDirectory) || !realDirectory(stagingRoot))
    return undefined;
  const saved = read(path.join(runDirectory, START));
  if (!isObject(saved) || ownField(saved, "protocol") !== PROTOCOL) return undefined;
  const entries = entriesIn(ownField(saved, "entries"));
  const given = entriesIn(ownField(saved, "given"));
  const [skipped, linkedNames] = ["skipped", "linkedNames"].map((name) => ownField(saved, name));
  if (entries === undefined || given === undefined) return undefined;
  if (!Array.isArray(skipped) || !Array.isArray(linkedNames)) return undefined;
  if (![...skipped, ...linkedNames].every(isNameInFolder)) return undefined;
  if (linkedNames.some((name) => String(name).includes("/"))) return undefined;
  return {
    runId: run,
    folder,
    linkedNames: linkedNames as string[],
    start: {
      snapshot: { root: path.resolve(folder), entries, skipped },
      staging: { path: path.join(runDirectory, "root"), given },
    },
  };
}

/** A file of the project can be written by others: a name that leaves the folder makes the whole list worth nothing. */
const isNameInFolder = (name: unknown): name is string =>
  typeof name === "string" &&
  name !== "" &&
  !path.isAbsolute(name) &&
  !name.split(/[\\/]/u).includes("..");

function entriesIn(value: unknown): Map<string, SocietyWorkDirectorySnapshotEntry> | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = new Map<string, SocietyWorkDirectorySnapshotEntry>();
  for (const one of value as unknown[]) {
    const [name, entry] = Array.isArray(one) ? (one as unknown[]) : [];
    if (!isNameInFolder(name) || !isObject(entry)) return undefined;
    const [kind, target, sha256, mode] = ["kind", "target", "sha256", "mode"].map((field) =>
      ownField(entry, field),
    );
    if (kind === "directory") entries.set(name, { kind });
    else if (kind === "symlink" && typeof target === "string") entries.set(name, { kind, target });
    else if (kind === "file" && typeof sha256 === "string" && isCount(mode))
      entries.set(name, { kind, sha256, mode });
    else return undefined;
  }
  return entries;
}

/** The runs this process works on, for the card that shows kept files again. */
export const noteOpenAgain = ({ runDirectory }: SocietyMemberCopiesRun): void =>
  void atWork.add(runDirectory);
