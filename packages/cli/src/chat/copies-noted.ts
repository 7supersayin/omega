/**
 * Where the copies lie that teams work in, when the chat was started in the home folder: in any folder below it. Without a
 * note nobody would find them again, neither the files that are kept for the person (files-for-later.ts) nor what a chat that
 * was closed hard has left. One small file for each run, in Omega's own folder, until the copy is gone.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { JsonObject } from "@omega/core";
import { ownField } from "../own-fields.js";
import { omegaHomeDirectory } from "../telemetry/config.js";
import { OMEGA_DIR_GITIGNORE_CONTENT } from "./omega-dir-gitignore.js";

/** What was made for a team in the person's folder. */
export interface MadeForTeam {
  /** The folder that the team works in. */
  readonly folder: string;
  /** That folder was made for this team. */
  readonly isNewFolder: boolean;
  /** Its `.omega` was made for this team. */
  readonly isNewState: boolean;
}
export interface NotedCopies extends MadeForTeam {
  readonly runDirectory: string;
}
export interface Note extends NotedCopies {
  readonly pid: number;
  /** The file of this note. */
  readonly file: string;
}

const ENDING = ".where.json";
const notesIn = (env: NodeJS.ProcessEnv): string =>
  path.join(omegaHomeDirectory(env), "society-copies");

/** Notes the copy. What it gives back is called when the team has ended: a copy that is gone needs no note. */
export function noteCopies(copies: NotedCopies, env: NodeJS.ProcessEnv = process.env): () => void {
  const file = path.join(notesIn(env), `${path.basename(copies.runDirectory)}${ENDING}`);
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify({ ...copies, pid: process.pid }), { mode: 0o600 });
  } catch {
    // It holds nobody up: only the way back after a crash is missing then.
  }
  return () => forget({ ...copies, file });
}

/** Takes the note away when the copy is gone, and the empty folders that were made for it. */
export function forget(note: NotedCopies & { readonly file: string }): void {
  if (existsSync(note.runDirectory)) return;
  leaveNothingEmpty(note);
  rmSync(note.file, { force: true });
}

const removeIfEmpty = (folder: string): void => {
  try {
    rmdirSync(folder);
  } catch {
    // It holds something, or it is not there.
  }
};

/** Takes the empty folders away that were made for a team, and nothing that holds something. */
export function leaveNothingEmpty({ folder, isNewFolder, isNewState }: MadeForTeam): void {
  const state = path.join(folder, ".omega");
  removeIfEmpty(path.join(state, "society-copies"));
  if (isNewState) {
    const ignore = path.join(state, ".gitignore");
    try {
      const isAlone = readdirSync(state).every((name) => name === ".gitignore");
      if (isAlone && readFileSync(ignore, "utf8") === OMEGA_DIR_GITIGNORE_CONTENT) rmSync(ignore);
    } catch {
      // It is not there, or not ours to read.
    }
    removeIfEmpty(state);
  }
  if (isNewFolder) removeIfEmpty(folder);
}

/** A note as this module writes it, about a folder that is really a copy; undefined for anything else. */
function readNote(file: string): Note | undefined {
  let note: JsonObject;
  try {
    const read = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (read === null || typeof read !== "object" || Array.isArray(read)) return undefined;
    note = read as JsonObject;
  } catch {
    return undefined;
  }
  const [runDirectory, folder, pid] = ["runDirectory", "folder", "pid"].map((name) =>
    ownField(note, name),
  );
  if (typeof runDirectory !== "string" || typeof folder !== "string" || typeof pid !== "number")
    return undefined;
  const run = path.basename(runDirectory);
  const isCopy =
    path.isAbsolute(folder) &&
    /^society-[\w.-]+$/u.test(run) &&
    `${run}${ENDING}` === path.basename(file) &&
    runDirectory === path.join(folder, ".omega", "society-copies", run);
  if (!isCopy) return undefined;
  // A link in between would lead into a folder that nobody noted.
  for (let at = runDirectory; at !== folder; at = path.dirname(at)) {
    const there = lstatSync(at, { throwIfNoEntry: false });
    if (there !== undefined && !there.isDirectory()) return undefined;
  }
  const [isNewFolder, isNewState] = ["isNewFolder", "isNewState"].map(
    (name) => ownField(note, name) === true,
  ) as [boolean, boolean];
  return { runDirectory, folder, pid, isNewFolder, isNewState, file };
}

/** Every copy that is noted. A file that is no note is left as it is. */
export function notes(env: NodeJS.ProcessEnv = process.env): readonly Note[] {
  try {
    return readdirSync(notesIn(env))
      .filter((name) => name.endsWith(ENDING))
      .flatMap((name) => readNote(path.join(notesIn(env), name)) ?? []);
  } catch {
    return [];
  }
}
