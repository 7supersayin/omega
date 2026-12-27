import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { connectHomeDir } from "../connect/store.js";
import { isOwnMemoryKey, memoryKeyFile } from "../own-memory-keys.js";
import { dreamScheduleHeld, foreignMemoryHold } from "../project-data-gate.js";
import type { DirectoryTrustInventory } from "./directory-trust-inventory.js";
import {
  onDiskDirectoryIdentity,
  resolveDirectoryKey,
  resolveDirectoryTrust,
  savedDirectoryTrustDecision,
} from "./directory-trust.js";
import { isLeftOpen } from "./left-open-folder.js";

/** Said once when the folder question at the start was answered, and the answer is kept. */
export const TRUSTED_FROM_NOW_ON = "Trusted from now on. /trust takes it back.";
export const NOT_TRUSTED_FROM_NOW_ON = "Not trusted from now on. /trust changes it.";
/** The same after `/trust`, where the person may have trusted the folder until now. */
export const NOT_TRUSTED_ANY_MORE = "Not trusted from now on. Omega asks before it does more than read, unless you have allowed it. /trust changes it.";
/** Said when somebody wrote a message at that question. The chat goes on as after "Not now", and nothing is kept. */
export const FOLDER_NOT_SAID =
  "You have not said whether you trust this folder, so Omega asks before it does more than read, unless you have allowed it. /trust changes that.";

/** Said on the card where one key does not trust for good. */
export const HOME_NOT_KEPT =
  "Your home folder is more than one project, so this counts for this chat only.";
export const HOME_IN_GIT_NOT_KEPT =
  "Your home folder is one git project, so this counts for this chat only.";

/** Said on the card of `/trust` in any other folder that is no project. */
export const NO_PROJECT_NOT_KEPT = "This is no project folder, so this counts for this chat only.";

/**
 * Where a chat starts without a project: in the home folder or a folder above it, which is where a terminal opens, at the top of a disk, in
 * a folder of the system, on the desktop, in the downloads folder or in a folder for temporary files. What lies in the last three is asked
 * about like any folder. A yes never lasts in such a place, so the question would come at every start and teach people to answer it unread. So
 * nobody is asked, and Omega asks before it does more than read, as after "Not now". `/trust` still trusts such a folder for one chat.
 */
export function placeWithoutProject(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv | undefined,
): "home" | "other" | undefined {
  const here = onDiskDirectoryIdentity(workspaceRoot);
  const homes = homesOf(env).map(onDiskDirectoryIdentity);
  if (homes.includes(here)) return "home";
  if (homes.some((home) => holds(here, home)) || path.parse(here).root === here) return "other";
  const { SystemRoot, windir, OneDrive } = env ?? process.env;
  const isWindows = process.platform === "win32";
  const systems = given(isWindows ? [SystemRoot, windir] : []).map(onDiskDirectoryIdentity);
  const desktops = [...homes, ...given(isWindows ? [OneDrive] : [])].map((place) => path.join(place, "Desktop"));
  const isPlace = [...desktops, ...downloadsOf(env), ...temporaryFolders(env ?? process.env)].map(onDiskDirectoryIdentity).includes(here);
  return isPlace || systems.some((folder) => holds(folder, here)) ? "other" : undefined;
}

/**
 * Said at `/trust` where a yes that was saved for good still holds, though a yes given there today would not last ({@link placeWithoutProject}).
 * `undo` is what takes it back on the card that says this.
 */
export function yesForGood(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv | undefined,
  undo: string,
): string | undefined {
  const place = placeWithoutProject(workspaceRoot, env);
  const saved = savedDirectoryTrustDecision({ workspaceRoot, ...(env !== undefined ? { env } : {}) });
  if (place === undefined || saved !== "trusted") return undefined;
  return `You have trusted ${place === "home" ? "your home folder" : "this folder"} for good. ${undo} takes that back.`;
}

/** Why a start asks nobody about this folder although it has no answer: it is no project, or its question was left open often enough. */
export function startWithoutQuestion(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv | undefined,
): "home" | "other" | "left" | undefined {
  const folder = { workspaceRoot, ...(env !== undefined ? { env } : {}) };
  return placeWithoutProject(workspaceRoot, env)
    ?? (isLeftOpen(folder) && resolveDirectoryTrust(folder).decision === undefined ? "left" : undefined);
}

/** What the next start in this folder does when no answer is saved, for a sentence about it: "The next launch here ...". */
export const nextStartHere = (workspaceRoot: string, env: NodeJS.ProcessEnv | undefined): string =>
  placeWithoutProject(workspaceRoot, env) === undefined && !isLeftOpen({ workspaceRoot, ...(env !== undefined ? { env } : {}) }) ? "asks again" : "does not trust it";

/**
 * Whether the folder question at the start keeps the answer without being told to, and the words for the card where it
 * does not. Not where the log of earlier answers fails its check. And not for the home folder or a folder above it: those
 * hold far more than one project. What counts is the folder that gets trusted, which is the whole git project of the
 * folder the chat was started in (`gitRoot`). Space on the card still keeps it, except in a place without a project:
 * `never` says that no key keeps a yes there.
 */
export function startAnswerIsKept(
  workspaceRoot: string | undefined,
  env: NodeJS.ProcessEnv | undefined,
  gitRoot?: string,
): { readonly kept: boolean; readonly why?: string; readonly never?: true } {
  if (workspaceRoot === undefined) return { kept: true };
  const homes = homesOf(env);
  const holdsHome = (folder: string): boolean =>
    homes.some((home) => holds(resolveDirectoryKey(folder), resolveDirectoryKey(home)));
  const place = placeWithoutProject(workspaceRoot, env);
  if (place !== undefined)
    return { kept: false, why: place === "home" ? HOME_NOT_KEPT : NO_PROJECT_NOT_KEPT, never: true };
  if (gitRoot !== undefined && gitRoot !== "" && holdsHome(gitRoot))
    return { kept: false, why: HOME_IN_GIT_NOT_KEPT };
  return {
    kept: resolveDirectoryTrust({ workspaceRoot, ...(env !== undefined ? { env } : {}) }).chainOk,
  };
}

/** Whether `inner` is `outer` or lies in it. */
function holds(outer: string, inner: string): boolean {
  const way = path.relative(outer, inner);
  return way === "" || (way !== ".." && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way));
}

function homesOf(env: NodeJS.ProcessEnv | undefined): readonly string[] {
  return given([env?.HOME, env?.USERPROFILE, homedir()]);
}

const given = (folders: readonly (string | undefined)[]): readonly string[] =>
  folders.filter((folder): folder is string => folder !== undefined && folder !== "");

const downloadsOf = (env: NodeJS.ProcessEnv | undefined): readonly string[] =>
  homesOf(env).map((home) => path.join(home, "Downloads"));

const temporaryFolders = (env: NodeJS.ProcessEnv): readonly string[] =>
  given([env.TMPDIR, env.TEMP, tmpdir(), "/tmp", "/var/tmp"]);

/**
 * What may stand in the `.omega` of a folder that brings nothing but files to read: what Omega writes there by itself, and skills. Everything
 * else in it runs by itself, loosens a question, adds a tool or a model service, or may do so in a later version.
 */
const ONLY_READ = new Set([
  ".gitignore",
  "chat-sessions.v2",
  "chat.config.json.bak",
  "config-history.json",
  "trajectories.jsonl",
  "skills",
]);
/** A chat's memory in this folder, and what lies beside it. */
const MEMORY = new Set([
  "chat-memory.json",
  "chat-memory.json.key",
  "chat-memory.json.tombstones.json",
  "chat-memory.json.dreams.json",
  "chat-memory.json.dreams.json.undo",
]);
/**
 * What Omega writes into a project's settings by itself: the version of the file, the model that was chosen, and when its setup was closed or
 * finished. The model is used with every answer, and the rest only says whether the setup opens.
 */
const OWN_SETTINGS = new Set(["_configVersion", "backend", "model", "setup"]);
const OWN_SETUP = new Set(["dismissedAt", "completedAt", "pendingProvider"]);
/** Settings that are longer than this (bytes) hold more. */
const LARGEST_OWN_SETTINGS = 4_096;

/**
 * Whether "Yes" may be marked before the person chose: the folder brings nothing but instruction files and skills, a yes covers no more than
 * this folder, and it is no place for what was just fetched. Named is what is harmless, never what is not, so what a later version learns to
 * load is not marked either. The home folder and earlier answers that cannot be read are {@link startAnswerIsKept}'s.
 */
export function yesMayBeMarked(
  directory: string,
  inventory: DirectoryTrustInventory,
  env: NodeJS.ProcessEnv | undefined,
): boolean {
  const reads = inventory.groups.every(
    ({ kind, items }) => items.length === 0 || kind === "instructions" || kind === "skills",
  );
  return reads && usedAfterYes(directory, env).length === 0 && !isPassingPlace(directory, env ?? process.env);
}

function holdsOnly(value: unknown, names: ReadonlySet<string>): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([name, held]) => {
    if (!names.has(name)) return false;
    return names === OWN_SETTINGS && name === "setup"
      ? holdsOnly(held, OWN_SETUP)
      : typeof held !== "object";
  });
}

/** Whether the project's settings hold nothing but what Omega wrote there by itself. */
export function settingsAreOwn(directory: string): boolean {
  const file = path.join(directory, ".omega", "chat.config.json");
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > LARGEST_OWN_SETTINGS) return false;
    return holdsOnly(JSON.parse(readFileSync(file, "utf8")), OWN_SETTINGS);
  } catch {
    return false;
  }
}

/** Whether the file with this name belongs to the memory of `omega memory` in the `.omega` of a folder. A schedule for it is used where nothing holds it back. */
function isOfFolderMemory(name: string, file: string, env: NodeJS.ProcessEnv): boolean {
  if (!name.startsWith("memory.json")) return false;
  if (MEMORY.has(`chat-${name}`)) return true;
  return name === "memory.json.dream-schedule.json" && !dreamScheduleHeld(file, env);
}

/**
 * What the folder's own `.omega` holds besides files to read, by name; the whole folder where it is no plain one or cannot be read. Not what
 * Omega wrote there itself while the question was still open: its marks in the settings, and the two memories with a key that it made for this
 * person, which chats use without a yes too.
 */
export function usedAfterYes(
  directory: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  const own = path.join(directory, ".omega");
  const file = path.join(own, "memory.json");
  try {
    if (!lstatSync(own).isDirectory()) return [".omega"];
    const names = readdirSync(own).filter((name) => !ONLY_READ.has(name));
    let isFolderMemoryOwn: boolean | undefined;
    const isOwn = (name: string): boolean => {
      if (name === "chat.config.json") return settingsAreOwn(directory);
      if (MEMORY.has(name)) return isOwnMemoryKey(path.join(own, "chat-memory.json.key"), env);
      if (!isOfFolderMemory(name, file, env)) return false;
      const key = memoryKeyFile(file);
      return (isFolderMemoryOwn ??=
        key !== undefined &&
        isOwnMemoryKey(key, env) &&
        foreignMemoryHold(file, env) === undefined);
    };
    return names
      .filter((name) => !isOwn(name))
      .sort()
      .map((name) => `.omega/${name}`);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : [".omega"];
  }
}

/**
 * What the question says of it. `named` is what waits for the yes, by name: not somebody else's `memory.json`, of which chats use nothing after a yes but
 * what the person saved there themselves (put-facts.ts). `memory` says so where there is one, for then "Not now" is marked.
 */
export function waitsForYes(
  directory: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly named: readonly string[]; readonly memory?: string } {
  const file = path.join(directory, ".omega", "memory.json");
  const isIts = (name: string): boolean =>
    isOfFolderMemory(name.replace(/^\.omega\//u, ""), file, env);
  const all = usedAfterYes(directory, env);
  const named = all.filter((name) => !isIts(name));
  return named.length === all.length ? { named } : { named, memory: OTHERS_MEMORY };
}
const OTHERS_MEMORY =
  "Its .omega/memory.json is not known to be yours. Chats use only facts that Omega knows you saved.";

/** Whether the `.omega` of this folder is Omega's own home, as in the home folder: Omega uses that with every answer, and the folder brings nothing with it. */
export function holdsOmegaHome(directory: string, env: NodeJS.ProcessEnv | undefined): boolean {
  return resolveDirectoryKey(path.join(directory, ".omega")) === resolveDirectoryKey(connectHomeDir(env ?? process.env));
}

/** The downloads folder and the folders for temporary files. Not where Omega's own home lies in such a folder: there everything does. */
function isPassingPlace(directory: string, env: NodeJS.ProcessEnv): boolean {
  const here = resolveDirectoryKey(directory);
  const omega = resolveDirectoryKey(connectHomeDir(env));
  const temporary = temporaryFolders(env).map(resolveDirectoryKey).filter((place) => !holds(place, omega));
  return [...temporary, ...downloadsOf(env).map(resolveDirectoryKey)].some((place) => holds(place, here));
}
