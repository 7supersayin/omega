/**
 * The permission level that a person chose in a chat stays for their next chats in the same folder: who works with "edits
 * without asking" would otherwise set it again in each one.
 *
 * It is kept in the Omega home, never in the folder, so nothing that a project brings can set it, and under a seal that only
 * this computer's key makes: a line that somebody else writes there counts for nothing. It counts only while
 *  - the folder is trusted, by a yes that was saved, was there when the level was chosen and was never taken back since;
 *  - it is the same folder on the disk, and not a new one of the same name;
 *  - no check of the folder that the yes counted on is missing;
 *  - the level in the settings is still the one that the person changed: a new setting is newer than their choice.
 * "Rarely asks" is never kept: it holds for the chat in which it was chosen, and the next one says so.
 *
 * Everything else is the caller's: a level on the command line, a permission profile and company rules come before it.
 *
 * No `@omega/core` here, nor what loads it: the first picture of the chat reads it too.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { connectHomeDir } from "../connect/store.js";
import {
  directoryTrustAllowsRelaxations,
  directoryTrustRecordedBefore,
  isGuardMissing,
  resolveDirectoryKey,
  sealOfThisComputer,
} from "./directory-trust.js";
import { isLeftOut } from "./omega-dir.js";
import type { ChatPermissionMode } from "./operator-state.js";

interface Place {
  readonly workspaceRoot: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface KeptLevel {
  /** The level the next chat starts with. */
  readonly level: Exclude<ChatPermissionMode, "full-access">;
  /** The person chose "rarely asks" last, which ended with that chat. */
  readonly wasFullAccess?: true;
}

const PROTOCOL = "omega-kept-level/v1";
/** So many folders are kept, the newest ones. */
const MOST = 200;
const LARGEST_BYTES = 200_000;
const LEVELS: ReadonlySet<unknown> = new Set(["default", "auto-edit", "plan", "full-access"]);

interface Row {
  readonly level: ChatPermissionMode;
  /** The level in the settings when it was chosen; empty without one. */
  readonly over: string;
  readonly at: string;
  readonly seal: string;
}

const fileOf = (env: NodeJS.ProcessEnv): string =>
  path.join(connectHomeDir(env), "kept-levels.json");
/** The name of the folder in the file: no path is written down. */
const nameOf = (folder: string): string =>
  createHash("sha256").update(folder).digest("hex").slice(0, 24);

/** What tells this folder from a new one of the same name; undefined when nobody can say. */
function printOf(folder: string): string | undefined {
  try {
    const { ino, birthtimeMs } = statSync(folder);
    return ino === 0 ? undefined : `${ino} ${Math.floor(birthtimeMs)}`;
  } catch {
    return undefined;
  }
}

function sealOf(
  folder: string,
  { level, over, at }: Omit<Row, "seal">,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const print = printOf(folder);
  return print === undefined
    ? undefined
    : sealOfThisComputer([PROTOCOL, folder, print, level, over, at].join("\n"), env);
}

/** Every row as it stands in the file; a file that is missing, damaged, of another form or of another account has none. */
function rowsIn(env: NodeJS.ProcessEnv): Readonly<Record<string, unknown>> {
  try {
    const file = fileOf(env),
      found = statSync(file);
    if (isLeftOut(file) || !found.isFile() || found.size > LARGEST_BYTES) return {};
    const { protocol, folders } = JSON.parse(readFileSync(file, "utf8")) as {
      readonly protocol?: unknown;
      readonly folders?: unknown;
    };
    return protocol === PROTOCOL &&
      folders !== null &&
      typeof folders === "object" &&
      !Array.isArray(folders)
      ? (folders as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function rowFrom(value: unknown): Row | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { level, over, at, seal } = value as Partial<Record<keyof Row, unknown>>;
  return LEVELS.has(level) &&
    typeof over === "string" &&
    typeof at === "string" &&
    typeof seal === "string"
    ? { level: level as ChatPermissionMode, over, at, seal }
    : undefined;
}

/** The level that the person's last choice in this folder gives a new chat; undefined when there is none that counts. */
export function keptLevel(
  { workspaceRoot, env }: Place,
  inSettings: string | undefined,
): KeptLevel | undefined {
  const folder = resolveDirectoryKey(workspaceRoot);
  const rows = rowsIn(env),
    name = nameOf(folder);
  const row = Object.hasOwn(rows, name) ? rowFrom(rows[name]) : undefined;
  if (row === undefined || row.over !== (inSettings ?? "")) return undefined;
  const seal = sealOf(folder, row, env),
    chosenAt = Date.parse(row.at);
  if (seal === undefined || seal !== row.seal || !(chosenAt <= Date.now())) return undefined;
  if (
    !directoryTrustAllowsRelaxations({ workspaceRoot, env }) ||
    !directoryTrustRecordedBefore({ workspaceRoot, env, end: chosenAt + 1 })
  )
    return undefined;
  if (row.level === "full-access") return { level: "default", wasFullAccess: true };
  return isGuardMissing({ workspaceRoot, env }) ? undefined : { level: row.level };
}

/** The file is there as it was or as it is now: another window can read it at any moment. */
function writeWhole(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const next = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(next, text, { mode: 0o600, flag: "wx" });
    renameSync(next, file);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}

/** For the first pictures, before the chat has read everything: the same level, unless something here comes before it. */
export function keptLevelAtOnce(
  place: Place,
  {
    args,
    inSettings,
    hasCompanyRules,
  }: {
    readonly args: readonly string[];
    readonly inSettings: unknown;
    readonly hasCompanyRules: boolean;
  },
): KeptLevel["level"] | undefined {
  const isAsked = args.some((arg) =>
    /^--(?:mode|permission-profile)(?:=|$)|^--(?:dangerously-allow-all-tools|yolo|full-access)$/u.test(
      arg,
    ),
  );
  return isAsked || hasCompanyRules
    ? undefined
    : keptLevel(place, typeof inSettings === "string" ? inSettings : undefined)?.level;
}

/** The person chose `level` in a chat of this folder. Nothing depends on it, so a disk that is full stops nothing. */
export function keepLevel(
  { workspaceRoot, env }: Place,
  level: ChatPermissionMode,
  inSettings: string | undefined,
): void {
  try {
    // A file of another account stays as it is: the person can still make it theirs (home-entries.ts).
    if (isLeftOut(fileOf(env)) || !directoryTrustAllowsRelaxations({ workspaceRoot, env })) return;
    const folder = resolveDirectoryKey(workspaceRoot);
    const row = { level, over: inSettings ?? "", at: new Date().toISOString() };
    const seal = sealOf(folder, row, env);
    if (seal === undefined) return;
    const name = nameOf(folder),
      others = Object.entries(rowsIn(env)).filter(([one]) => one !== name);
    const file = fileOf(env);
    writeWhole(
      file,
      `${JSON.stringify({ protocol: PROTOCOL, folders: Object.fromEntries([...others.slice(1 - MOST), [name, { ...row, seal }]]) }, null, 2)}\n`,
    );
  } catch {
    // The next chat starts as it does without a choice.
  }
}
