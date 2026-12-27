/**
 * What an earlier release saved for a session does not say whose it is: a plan, a shared page, an offloaded run. The saved chats say it, so
 * before some are removed it is written into all of it. When several people had the session, or nobody can say who, that is written, and no
 * chat uses it: not either when the last chat with `--user` is gone.
 */
import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createIdentifierSuffix } from "../identifiers.js";
import { ownField } from "../own-fields.js";
import { chatPlanFileDir } from "./plan-file.js";
import {
  planFileName,
  planUserOf,
  savedChats,
  USER_UNCLEAR,
  usersOfFile,
  usersOfPlan,
  withPlanUser,
  type ChatUser,
} from "./plan-user.js";
import { plansIn } from "./plans-of-user.js";

type Users = ReadonlySet<ChatUser>;

/** Replaces the file whole and keeps its mode. A file that is not there, or that `change` leaves as it is, is not written. */
function rewrite(file: string, change: (text: string) => string): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  const next = change(text);
  if (next === text) return;
  const temp = `${file}.${process.pid}.${createIdentifierSuffix()}.tmp`;
  try {
    writeFileSync(temp, next, { mode: statSync(file).mode & 0o777, flag: "wx" });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

type UsersAt = (sessionId: string, writtenAt: number) => Users | undefined;

/** The entries under `key` of a JSON file, each with its user where it names none. */
function nameEntries(text: string, key: string, usersAt: UsersAt): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text; // a damaged file is reported by the command that reads it
  }
  const entries: unknown =
    parsed !== null && typeof parsed === "object" ? ownField(parsed, key) : undefined;
  if (!Array.isArray(entries)) return text;
  let changed = false;
  const named = (entries as unknown[]).map((entry) => {
    if (entry === null || typeof entry !== "object") return entry;
    const session: unknown = ownField(entry, "sessionId");
    const made: unknown = ownField(entry, "createdAt");
    const at = typeof made === "string" ? Date.parse(made) : Number.NaN;
    const users =
      typeof session === "string" ? usersAt(session, Number.isNaN(at) ? Infinity : at) : undefined;
    if (users === undefined || ownField(entry, "ownerId") !== undefined) return entry;
    changed = true;
    const isClear = users.size === 1 && !users.has(null);
    return { ...entry, ownerId: isClear ? ([...users][0] ?? null) : USER_UNCLEAR };
  });
  return changed ? `${JSON.stringify({ ...(parsed as object), [key]: named }, null, 2)}\n` : text;
}

/** Removes what a write that was cut off left in `folder`: `isOurs` tells it by the name it was to have. */
function dropUnfinished(folder: string, isOurs: (name: string) => boolean): void {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    const writer = /\.(\d+)\.[^.]+\.tmp$/u.exec(name);
    if (writer === null || !isOurs(name.slice(0, writer.index)) || isRunning(Number(writer[1])))
      continue;
    rmSync(path.join(folder, name), { force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return ownField(error as NodeJS.ErrnoException, "code") !== "ESRCH";
  }
}

/** Call it before the saved chats of `sessionIds` are removed from the store at `storePath`. */
export function nameSessionFiles(
  sessionIds: Iterable<string>,
  workspaceRoot: string,
  storePath: string,
): void {
  const omega = path.join(workspaceRoot, ".omega");
  const plans = chatPlanFileDir(workspaceRoot);
  dropUnfinished(plans, (name) => name.endsWith(".md"));
  dropUnfinished(path.join(omega, "shares"), (name) => name === "index.json");
  dropUnfinished(omega, (name) => name === "handoff-runs.json");
  const chats = savedChats(workspaceRoot, storePath);
  // Where nobody has a user, nothing has to be said.
  if (chats?.every(({ user }) => user === undefined)) return;
  // Chats that cannot be read say nothing: then only what the removed ones leave is nobody's.
  const removed = new Set(sessionIds);
  const goes = new Set([...removed].map(planFileName));
  for (const file of plansIn(plans)) {
    if (chats === undefined && !goes.has(path.basename(file))) continue;
    const users = usersOfPlan(chats ?? [], file);
    rewrite(file, (text) => (planUserOf(text) === undefined ? withPlanUser(text, users) : text));
  }
  const usersAt: UsersAt = (sessionId, at) =>
    chats === undefined && !removed.has(sessionId)
      ? undefined
      : usersOfFile(chats ?? [], (session) => session === sessionId, at);
  rewrite(path.join(omega, "shares", "index.json"), (text) => nameEntries(text, "shares", usersAt));
  rewrite(path.join(omega, "handoff-runs.json"), (text) => nameEntries(text, "records", usersAt));
}
