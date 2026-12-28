/**
 * Whose a saved plan is (plan-file.ts). The plan of a chat with `--user` lies in a folder of that user, and a chat without one says so in the
 * file. An earlier release did neither: it kept every plan at `.omega/plans/<session>.md`. For such a file the saved chats of the session
 * tell: each names its user. Nothing is moved or deleted for the answer.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ownField } from "../own-fields.js";
import { cameWithUntrustedFolder, omegaLinkCameWithProject } from "../project-data-gate.js";
import { chatSessionStoreV2Root } from "./session-store-root.js";

/** The chat that saves or reads a plan. */
export interface ChatPlanUser {
  /** Its `--user`. */
  readonly userId?: string | undefined;
  /** Where the chats of the workspace are saved (`.omega/chat-sessions.json` when not given). */
  readonly sessionStorePath?: string;
}

/** The line in a plan that says whose it is. A comment, which every release skips when it reads a plan. */
const planUserLine = (whose: string): string => `<!-- omega-plan-user: ${whose} -->`;
/** The line in a plan of a chat without `--user`. */
export const NO_USER_PLAN_LINE = planUserLine("none");
const PLAN_USER_LINE = /<!-- omega-plan-user: (\S+) -->/u;
/** What stands there, and in an entry of a session (session-entry-user.ts), when several people had the session: no user can have this name. */
export const USER_UNCLEAR = "?";

/** What a write that was cut off leaves beside a file: `<file>.<process>.<suffix>.tmp`. */
export const UNFINISHED_FILE = /\.\d+\.[^.]+\.tmp$/u;

/** The name of the plan file of a session. */
export function planFileName(sessionId: string): string {
  const safe = sessionId
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|(?<!-)-+$/g, "")
    .slice(0, 96);
  return `${safe || "session"}.md`;
}

/** The name of a user's own folder: readable, and different for two users whose ids read the same in a file name. */
export function chatUserFileName(userId: string): string {
  const readable = userId.replace(/[^a-zA-Z0-9._-]+/gu, "_").slice(0, 48) || "user";
  return `${readable}-${createHash("sha256").update(userId).digest("hex").slice(0, 8)}`;
}

/** What the plan says: `none`, the folder name of a user, {@link USER_UNCLEAR}, or nothing in a plan of an earlier release. */
export function planUserOf(text: string): string | undefined {
  return PLAN_USER_LINE.exec(text)?.[1];
}

/** The plan `text` of an earlier release with the line that says whose it is. */
export function withPlanUser(text: string, users: ReadonlySet<ChatUser>): string {
  const [user] = [...users];
  const whose =
    users.size !== 1 || user === null
      ? USER_UNCLEAR
      : user === undefined
        ? "none"
        : chatUserFileName(user);
  return `${text.replace(/\n*$/u, "")}\n\n${planUserLine(whose)}\n`;
}

/** The `--user` of a chat; `undefined` for one without, `null` for a user nobody can name any more. */
export type ChatUser = string | undefined | null;

/** A saved chat, as far as it says whose a file of its session is. */
export interface SavedChat {
  readonly sessionId: string;
  readonly user: ChatUser;
  readonly createdAt: string | undefined;
  /** When it was erased, for one that only the receipt of an erase tells about. */
  readonly goneAt?: string | undefined;
}

const isObject = (value: unknown): value is object => value !== null && typeof value === "object";

const textField = (value: unknown, key: string): string | undefined => {
  const field: unknown = isObject(value) ? ownField(value, key) : undefined;
  return typeof field === "string" && field !== "" ? field : undefined;
};

function savedChat(names: unknown, createdAt: string | undefined): SavedChat[] {
  const sessionId = textField(names, "chatSessionId");
  return sessionId === undefined
    ? []
    : [{ sessionId, user: textField(names, "userId"), createdAt }];
}

/** A pipe or a device never ends, so only a regular file is read. */
function readJson(file: string): unknown {
  if (!statSync(file).isFile()) throw new Error("not a regular file");
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Whether `file` is a link that a project brought along which nobody has trusted: the chats behind it are not of this project. */
const cameAsLink = (file: string): boolean =>
  lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true &&
  cameWithUntrustedFolder(file, process.env, true);

const chatOfRecord = (record: unknown): SavedChat[] =>
  isObject(record) ? savedChat(ownField(record, "metadata"), textField(record, "createdAt")) : [];

/** The rows of the index by their record's file; none when the index is missing or damaged, for the records say it all. */
function indexRows(file: string): ReadonlyMap<unknown, object> {
  let index: unknown;
  try {
    index = readJson(file);
  } catch {
    return new Map();
  }
  const entries: unknown = isObject(index) ? ownField(index, "entries") : undefined;
  const rows = Array.isArray(entries) ? (entries as unknown[]).filter(isObject) : [];
  return new Map(rows.map((row) => [ownField(row, "file"), row]));
}

/**
 * The saved chats of a store. A row of the index counts when it has the size and the time of its record. A row of an earlier release has
 * neither, and does not name the user, so then the record itself is read. No answer when a record cannot be read.
 */
function chatsOfStore(storePath: string): readonly SavedChat[] | undefined {
  const root = chatSessionStoreV2Root(storePath);
  const folder = path.join(root, "records");
  try {
    if (omegaLinkCameWithProject(root) || [storePath, root, folder].some(cameAsLink))
      return undefined;
    // One file with all chats, until the store has copied them.
    const single: unknown =
      existsSync(storePath) && !existsSync(path.join(root, "migration.json"))
        ? readJson(storePath)
        : [];
    if (!Array.isArray(single)) return undefined;
    const chats = single.flatMap(chatOfRecord);
    if (!existsSync(folder)) return chats;
    const rows = indexRows(path.join(root, "index.json"));
    for (const name of readdirSync(folder).filter((file) => file.endsWith(".json"))) {
      const file = path.join(folder, name);
      if (cameAsLink(file)) return undefined;
      const { size, mtimeMs } = statSync(file);
      const row = rows.get(name);
      const isCurrent =
        row !== undefined && ownField(row, "size") === size && ownField(row, "mtimeMs") === mtimeMs;
      chats.push(
        ...(isCurrent ? savedChat(row, textField(row, "createdAt")) : chatOfRecord(readJson(file))),
      );
    }
    return chats;
  } catch {
    return undefined;
  }
}

/**
 * The chats that an earlier `omega memory erase --user` took, by its receipts. A receipt of another erase does not tell whether its chat had
 * a user, so it says nothing here.
 */
function erasedChats(workspaceRoot: string): SavedChat[] {
  const folder = path.join(workspaceRoot, ".omega", "erase-receipts");
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  // The receipt of a memory has the name of the memory; only a chat's is of use.
  return names
    .filter((name) => name.endsWith(".json") && !name.startsWith("mem_"))
    .flatMap((name) => {
      let receipt: unknown;
      try {
        receipt = readJson(path.join(folder, name));
      } catch {
        return [];
      }
      const sessionId = textField(receipt, "sessionId");
      const by = textField(receipt, "requestedBy") ?? "workspace:";
      return textField(receipt, "kind") !== "chat-session" ||
        sessionId === undefined ||
        /^(?:workspace:|sessions:|omega )/u.test(by)
        ? []
        : [{ sessionId, user: null, createdAt: undefined, goneAt: textField(receipt, "erasedAt") }];
    });
}

/**
 * The saved chats that can say whose a file in this workspace is: those of the store in use, and those in the workspace itself, where every
 * chat was before a state folder or `--session-store` was set, and those that were erased for a user. No answer when one cannot be read.
 */
export function savedChats(
  workspaceRoot: string,
  storePath?: string,
): readonly SavedChat[] | undefined {
  const own = path.resolve(workspaceRoot, ".omega", "chat-sessions.json");
  const all = erasedChats(workspaceRoot);
  for (const store of new Set([own, path.resolve(storePath ?? own)])) {
    const chats = chatsOfStore(store);
    if (chats === undefined) return undefined;
    all.push(...chats);
  }
  return all;
}

/** Whether somebody in this project had a chat with `--user`, as far as saved chats and receipts tell. Yes when a chat cannot be read. */
export function projectHadUsers(workspaceRoot: string, storePath?: string): boolean {
  return savedChats(workspaceRoot, storePath)?.some(({ user }) => user !== undefined) ?? true;
}

/** A drive can keep a file's time to two seconds only. */
const FILE_TIME_MARGIN_MS = 2_000;

/**
 * Who can have made a file that was written at `writtenAt` (ms), of the chats whose session `isOf` it; `undefined` stands for a chat without
 * a user. A chat that began later, or was gone before, did not make it. But when only chats without a user were there, a later one with a user counts: that
 * person can have had the session before, and an earlier release erased the chat and left the file.
 */
export function usersOfFile(
  chats: readonly SavedChat[],
  isOf: (sessionId: string) => boolean,
  writtenAt: number,
): ReadonlySet<ChatUser> {
  const start = writtenAt - FILE_TIME_MARGIN_MS;
  const all = chats.filter(
    ({ sessionId, goneAt }) => isOf(sessionId) && !(Date.parse(goneAt ?? "") < start),
  );
  const end = writtenAt + FILE_TIME_MARGIN_MS;
  const before = all.filter(({ createdAt }) => !(Date.parse(createdAt ?? "") > end)); // no time: it counts
  const onlyWithout = before.length > 0 && before.every(({ user }) => user === undefined);
  return new Set((onlyWithout ? all : before).map(({ user }) => user));
}

/** The same for a plan: its file has the name of the session in letters a file can have, so two sessions can have one file. */
export function usersOfPlan(chats: readonly SavedChat[], file: string): ReadonlySet<ChatUser> {
  const name = path.basename(file).replace(UNFINISHED_FILE, "").toLowerCase(); // many drives take "Main" and "main" for one file
  const isOf = (sessionId: string) => planFileName(sessionId).toLowerCase() === name;
  return usersOfFile(chats, isOf, writtenAt(file));
}

/**
 * Whether the plan in `file`, which an earlier release may have left, is this chat's. A session that is not saved any more
 * says nothing: its plan is used as before where nobody uses `--user`, and by nobody where somebody does.
 */
export function isThisChatsEarlierPlan(
  file: string,
  text: string,
  workspaceRoot: string,
  who: ChatPlanUser,
): boolean {
  const userId = ownField(who, "userId");
  const whose = planUserOf(text);
  if (whose !== undefined)
    return whose === (userId === undefined ? "none" : chatUserFileName(userId));
  const chats = savedChats(workspaceRoot, who.sessionStorePath);
  if (chats === undefined) return false;
  const users = usersOfPlan(chats, file);
  if (users.size === 0)
    return userId === undefined && chats.every(({ user }) => user === undefined);
  // Two people in one session: the file does not say which of them made it.
  return users.size === 1 && users.has(userId);
}

/** When the file was last written. An edit counts too: then more chats can have made it, not fewer. */
function writtenAt(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
