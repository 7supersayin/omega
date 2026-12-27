/**
 * Which copies of entries came from Omega. `omega hub add` notes it in the person's own settings folder, beside the Hub login,
 * and `omega hub run` asks before it runs any other. What an entry says about its author does not decide it, and neither does
 * the project's lock file: both can come along with a project of somebody else.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { replaceFileSync } from "../replace-file.js";
import { configDir } from "./registry/config.js";

const SCHEMA = "omega-hub-copies/v1";
/** The oldest notes go first: then a run of that copy asks. */
const MOST_COPIES = 500;

interface Copy {
  /** The real path of the folder. */
  readonly dir: string;
  /** The place on the disk where the folder itself is kept. */
  readonly folder: string;
  /** When the folder was made: a disk gives the place of an old folder to a new one. Empty where the disk does not say. */
  readonly made: string;
}

const notesPath = (env: NodeJS.ProcessEnv): string => path.join(configDir(env), "hub-copies.json");

function folderAt(dir: string): Copy | undefined {
  try {
    const real = realpathSync(dir);
    const { dev, ino, birthtimeNs } = lstatSync(real, { bigint: true });
    return {
      dir: real,
      folder: `${dev}:${ino}`,
      made: birthtimeNs > 0n ? String(birthtimeNs) : "",
    };
  } catch {
    return undefined;
  }
}

/** The same folder, also after it was renamed. Without the time it was made nobody can tell: then a run asks. */
const isSame = (noted: Copy, now: Copy): boolean =>
  noted.folder === now.folder && noted.made === now.made && noted.made !== "";

function readCopies(env: NodeJS.ProcessEnv): readonly Copy[] {
  try {
    const { schema, copies } = JSON.parse(readFileSync(notesPath(env), "utf8")) as {
      readonly schema?: unknown;
      readonly copies?: unknown;
    };
    if (schema !== SCHEMA || !Array.isArray(copies)) return [];
    return copies.filter((copy): copy is Copy =>
      [copy?.dir, copy?.folder, copy?.made].every((value) => typeof value === "string"),
    );
  } catch {
    return []; // none yet, or not readable: a run asks
  }
}

/** Notes that the copy in `dir` came from Omega. Where that cannot be written, a run of it asks. */
export function noteCopy(env: NodeJS.ProcessEnv, dir: string): void {
  const copy = folderAt(dir);
  if (copy === undefined) return;
  const others = readCopies(env).filter((one) => one.dir !== copy.dir && !isSame(one, copy));
  writeCopies(env, [...others, copy]);
}

/**
 * Takes the notes away, before anybody else's `files` go into `dir`: of every folder that gets one of them, of every folder
 * around it, and of those inside `dir`. Answers with the file of the notes when that cannot be done: a run would not ask then.
 */
export function forgetCopy(
  env: NodeJS.ProcessEnv,
  dir: string,
  files: readonly string[] = [],
): string | undefined {
  const before = readCopies(env);
  const target = folderAt(dir)?.dir ?? dir;
  const touched = foldersFrom([
    target,
    ...files.map((file) => path.dirname(path.join(target, file))),
  ]);
  const others = before.filter(
    (one) =>
      !touched.some((folder) => isSame(one, folder)) && !one.dir.startsWith(target + path.sep),
  );
  return others.length === before.length || writeCopies(env, others) ? undefined : notesPath(env);
}

/** Those of `folders` that are there, and all that are around them: a folder that is still to be made can lie in a noted one. */
function foldersFrom(folders: readonly string[]): readonly Copy[] {
  const found = new Map<string, Copy | undefined>();
  for (const folder of folders)
    for (let at = folder; !found.has(at); ) {
      const copy = folderAt(at);
      found.set(at, copy);
      at = path.dirname(copy?.dir ?? at); // behind a link its real place counts
    }
  return [...found.values()].filter((copy) => copy !== undefined);
}

function writeCopies(env: NodeJS.ProcessEnv, all: readonly Copy[]): boolean {
  const copies = all.slice(-MOST_COPIES);
  const file = notesPath(env);
  const written = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(written, `${JSON.stringify({ schema: SCHEMA, copies }, null, 2)}\n`, {
      mode: 0o600,
    });
    replaceFileSync(written, file);
    return true;
  } catch {
    return false;
  }
}

/** Whether `omega hub add` fetched this very folder from Omega. */
export function cameFromOmega(env: NodeJS.ProcessEnv, dir: string): boolean {
  const copy = folderAt(dir);
  return copy !== undefined && readCopies(env).some((noted) => isSame(noted, copy));
}

/** Whether `dir` lies in the `hub` folder of the checkout this command line runs from. */
export function isInOwnCheckout(repoRoot: string, dir: string): boolean {
  try {
    const inside = path.relative(realpathSync(path.join(repoRoot, "hub")), realpathSync(dir));
    return inside !== "" && inside.split(path.sep)[0] !== ".." && !path.isAbsolute(inside);
  } catch {
    return false;
  }
}
