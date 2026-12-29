/**
 * The words typed in a chat that are outside of the saved chat, after `omega memory erase` and `/delete`: the local records of its
 * past turns (`trajectories.jsonl`), and the prompt history and the unsent message of the full-screen chat. The records are taken
 * out ({@link eraseTurns}). One that may be of another chat too stays, and so does one in a file that cannot be changed: these are
 * marked ({@link markErasedTurns}), so that no chat recalls them. Nothing is removed from the other files. The answer names each
 * file that still holds something of what was erased.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { pickChatConfig, userChatConfigPath } from "./chat/config.js";
import { damagedLineWords } from "./chat/damaged-lines.js";
import { markTurnsErased, noteErasedTurns, ONE_CHAT } from "./chat/deleted-chat-turns.js";
import { redactSensitiveText } from "./chat/local-diagnostics.js";
import {
  defaultTrajectDbStorePath,
  storedFolderIsClear,
  trajectoryServerAddress,
  trajectoryText,
  trajectoryUserId,
} from "./chat/trajectdb-bridge.js";
import {
  type ErasedRows,
  eraseTurnRows,
  type FailedFile,
  leftovers,
  mayBeErased,
} from "./chat/trajectory-erasure.js";
import {
  fileComposerDraftStore,
  tuiComposerDraftFilePath,
} from "./chat/tui/composer-draft-store.js";
import { unsentWordsFiles } from "./chat/tui/unsent-words.js";
import { tuiInputHistoryFilePath } from "./chat/tui/input-history-store.js";
import { SHORT_KEYS } from "./chat/typed-keys.js";
import { contentToText } from "./chat/utils.js";
import { readJsonFileSync } from "./json-file.js";
import { ownField, regExpReplace } from "./own-fields.js";
import { redactSecretsInText, type Message } from "@omega/core";

export interface ErasedChatWords {
  /** `since` is when the session began; without it, any time can be its own. */
  readonly sessions: readonly {
    readonly sessionId: string;
    readonly userId?: string | undefined;
    readonly since?: string | undefined;
    /** Another saved chat of this name and user stays: a record names no project, so its records can be of either. */
    readonly isShared?: boolean | undefined;
  }[];
  /** Everything of this user was to go. */
  readonly userId?: string | undefined;
  /** What the person typed in the sessions. */
  readonly typed: readonly string[];
  /** The text of erased memory records: a prompt such as `/remember` can hold one. */
  readonly remembered?: readonly string[];
  /** The folder of the sessions. When it is not known, only a session name of one chat alone tells whose a record is. */
  readonly workspaceRoot: string | undefined;
  readonly env: NodeJS.ProcessEnv;
  /** Files with records of past turns, besides the default and the configured one. */
  readonly files: readonly string[];
  /** The TrajectDB servers the chat uses: it can find one by itself, besides the one that is set. */
  readonly servers?: () => readonly string[];
  /** What {@link eraseTurns} did for the same erase. */
  readonly turnsErased?: TurnsErased;
}

/** What went from the files of past turns. */
export interface TurnsErased {
  readonly erased: number;
  /** The requests that the erased records had: a prompt of the history can be one of them. */
  readonly goals: readonly string[];
  /** The files that could not be changed. */
  readonly failed: readonly FailedFile[];
}

/** What the person typed, of the messages of a chat. */
export function typedIn(messages: readonly Message[]): string[] {
  return messages.flatMap(({ role, content }) => (role === "user" ? [contentToText(content)] : []));
}

interface UnreadFile {
  readonly file: string;
  readonly code: string;
  /** Of a file with damaged lines: their numbers, and those of them that name what was erased. */
  readonly lines?: readonly number[];
  readonly mayBeErased?: readonly number[];
}

export interface ChatWordsLeft {
  /** Records of past turns of the sessions or the user, and their files. */
  readonly turns: number;
  readonly turnFiles: readonly string[];
  /** Those of them that could not be changed. */
  readonly unchanged?: readonly FailedFile[];
  /** Whether the records of a user were to go, or of a chat with one. */
  readonly ofUser: boolean;
  /** Records that may be of them: they name another folder, no session or user, or a name that is masked or cut. */
  readonly unclearTurns: number;
  readonly unclearFiles: readonly string[];
  readonly unread: readonly UnreadFile[];
  /** The user's config file, when it cannot be read: it may name one more file. */
  readonly unreadConfig?: string;
  /** The TrajectDB servers that are set, or that the chat uses: copies of past turns may be there. */
  readonly servers: readonly string[];
  readonly prompts: number;
  /** Lines typed after the first of the sessions began that are not in them. The file names no chat, so they may be of them. */
  readonly unclearPrompts: number;
  readonly promptFile: string;
  readonly unreadPrompts?: string;
  /** The files of messages that were typed in the sessions and not sent. */
  readonly drafts: readonly string[];
}

type Row = Record<string, unknown>;

/** The rows of a file with one JSON object per line. No file has none. A line that is damaged can hold anything: `isNamed` looks at it. */
function* rowsOf(
  file: string,
  unread: (code: string, lines?: Pick<UnreadFile, "lines" | "mayBeErased">) => void,
  isNamed: (line: string) => boolean = () => false,
): Generator<Row, void> {
  let text: string;
  try {
    requireFile(file);
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = codeOf(error);
    if (code !== "ENOENT") unread(code);
    return;
  }
  const damaged: number[] = [],
    named: number[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "") continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      damaged.push(index + 1);
      if (isNamed(line)) named.push(index + 1);
      continue;
    }
    if (row !== null && typeof row === "object") yield row as Row;
  }
  if (damaged.length > 0)
    unread("damaged line", {
      lines: damaged,
      ...(named.length > 0 ? { mayBeErased: named } : {}),
    });
}

/** A path can be a link to a device or a pipe, and reading one of these may never end. */
function requireFile(file: string): void {
  if (!statSync(file).isFile())
    throw Object.assign(new Error("not a file"), { code: "not a file" });
}

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? "unknown";
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

const isMasked = (name: string): boolean => name.includes("[redacted");

/** A session or user name as records of past turns have it. Made once for each name: a file can have very many records. */
interface StoredName {
  readonly text: string;
  /** Whether no other name is stored alike. */
  readonly isSure: boolean;
  readonly isMasked: boolean;
  /** What an earlier version stored for it, and for other names. */
  readonly earlier?: string;
}

function storedName(name: string): StoredName {
  const text = trajectoryText(name, "name");
  return { text, isSure: text === name && !isMasked(name), isMasked: isMasked(name) };
}

/** A user's name as records have it. It is stored so that no two users share one; an earlier version shortened or masked some. */
function storedUser(name: string): StoredName {
  const earlier = storedName(name),
    text = trajectoryUserId(name);
  if (earlier.isMasked || text === earlier.text) return earlier;
  return { text, isSure: true, isMasked: false, earlier: earlier.text };
}

/** What stands for a masked user name in a record: a hash of the whole name. */
const HASHED_USER = /^user-[0-9a-f]{24}$/u;

/** Whether `stored` can be this name in a record of a past turn: "sure", or "unclear" when others can be stored alike. */
function sameName(name: StoredName | undefined, stored: unknown): "sure" | "unclear" | undefined {
  if (name === undefined) return stored === undefined ? "sure" : undefined;
  if (typeof stored !== "string") return undefined;
  if (stored === name.text) return name.isSure ? "sure" : "unclear";
  if (stored === ownField(name, "earlier")) return "unclear";
  const isMaskedToo = isMasked(stored) || HASHED_USER.test(stored);
  return name.isMasked && isMaskedToo ? "unclear" : undefined;
}

/** A session that was erased, by the names records have. */
interface StoredSession {
  readonly name: StoredName;
  readonly user: StoredName | undefined;
  readonly isShared: boolean;
}

/** The sessions a record can be of by its session name alone, without going through all of them. */
function sessionsByName(
  sessions: readonly StoredSession[],
): (stored: unknown) => readonly StoredSession[] {
  const byText = new Map<string, StoredSession[]>(),
    masked = sessions.filter(({ name }) => name.isMasked);
  for (const session of sessions)
    byText.set(session.name.text, [...(byText.get(session.name.text) ?? []), session]);
  return (stored) =>
    typeof stored !== "string"
      ? []
      : isMasked(stored)
        ? [...(byText.get(stored) ?? []), ...masked]
        : (byText.get(stored) ?? []);
}

/** Never throws: the erase is done when this looks, and its answer has to come. What it could not look into is named. */
export function findChatWordsLeft(erased: ErasedChatWords): ChatWordsLeft {
  try {
    return lookForWords(erased);
  } catch (error) {
    const code = codeOf(error);
    return {
      turns: 0,
      turnFiles: [],
      ofUser: false,
      unclearTurns: 0,
      unclearFiles: [],
      unread: [{ file: defaultTrajectDbStorePath(erased.env), code }],
      servers: [],
      drafts: [],
      prompts: 0,
      unclearPrompts: 0,
      promptFile: tuiInputHistoryFilePath(erased.env),
      unreadPrompts: code,
    };
  }
}

interface TurnPlaces {
  readonly setup: ReturnType<typeof trajectorySetup>;
  readonly users: readonly string[];
  /** The files that can hold past turns of what was erased. */
  readonly files: ReadonlySet<string>;
  /** The folder of the erased chats, by the names that records can have for it. */
  readonly folders: ReadonlySet<string>;
  /** Those of the names that no other folder has. */
  readonly clearFolders: ReadonlySet<string>;
}

function turnPlaces(erased: ErasedChatWords, unread: UnreadFile[]): TurnPlaces {
  const { env, workspaceRoot, sessions } = erased,
    setup = trajectorySetup(env);
  const users = [
    ownField(erased, "userId"),
    ...sessions.map((of) => ownField(of, "userId")),
  ].filter((user) => user !== undefined);
  const files = [
    defaultTrajectDbStorePath(env),
    ...erased.files,
    ...(setup.storePath !== undefined ? [setup.storePath] : []),
    ...users
      .map(storedUser)
      .flatMap((user) => [user.text, ownField(user, "earlier") ?? user.text])
      .map((name) => defaultTrajectDbStorePath(env, name)),
    ...(users.some(isMasked) ? userFiles(env, unread) : []),
  ];
  const folders =
      workspaceRoot === undefined ? [] : [path.resolve(workspaceRoot), realPath(workspaceRoot)],
    stored = (names: readonly string[]): ReadonlySet<string> =>
      new Set(names.map((folder) => trajectoryText(folder, "folder")));
  return {
    setup,
    users,
    files: new Set(files.map(realPath)),
    folders: stored(folders),
    clearFolders: stored(folders.filter((folder) => storedFolderIsClear(folder, env))),
  };
}

type Whose = "sure" | "unclear" | undefined;

/** Whether a record is of what was erased: "sure", or "unclear" when it can be of another chat or user too. */
function whoseRow(erased: ErasedChatWords, places: TurnPlaces): (row: Row) => Whose {
  const { sessions } = erased,
    { folders, clearFolders } = places,
    erasedUser = ownField(erased, "userId"),
    erasedUserName = erasedUser === undefined ? undefined : storedUser(erasedUser);
  const stored = sessions.map((of): StoredSession => {
    const user = ownField(of, "userId");
    return {
      name: storedName(of.sessionId),
      user: user === undefined ? undefined : storedUser(user),
      isShared: ownField(of, "isShared") === true,
    };
  });
  const named = sessionsByName(stored),
    ofEachUser = [...new Map(stored.map((session) => [session.user?.text, session])).values()];
  return (row) => {
    const user = ownField(row, "userId"),
      session = ownField(row, "sessionId"),
      folder = String(ownField(row, "workspace")),
      isHere = folders.has(folder);
    const ofUser = erasedUserName === undefined ? undefined : sameName(erasedUserName, user);
    if (ofUser === "sure") return ofUser;
    const isNameless = session === undefined && isHere;
    let kind: Whose = ofUser;
    for (const one of isNameless ? ofEachUser : named(session)) {
      const name = isNameless ? "unclear" : sameName(one.name, session),
        by = sameName(one.user, user) ?? (user === undefined ? "unclear" : undefined);
      if (name === undefined || by === undefined) continue;
      const isIts =
        !one.isShared &&
        (clearFolders.has(folder) || (folders.size === 0 && ONE_CHAT.test(one.name.text)));
      if (name === "sure" && by === "sure" && isIts) return "sure";
      kind = "unclear";
    }
    return kind;
  };
}

/** What goes from the files of past turns. */
function erasedRows(erased: ErasedChatWords, places: TurnPlaces): ErasedRows {
  const whose = whoseRow(erased, places),
    user = ownField(erased, "userId"),
    theUser = new Set(user === undefined ? [] : [storedUser(user).text]),
    names = new Set(erased.sessions.map(({ sessionId }) => storedName(sessionId).text)),
    users = new Set(places.users.map((name) => storedUser(name).text));
  return {
    goes: (row) => whose(row) === "sure",
    mayGo: (said) =>
      said("userId", theUser) === true ||
      (said("sessionId", names) === true &&
        said("workspace", places.folders) !== false &&
        said("userId", users) !== false),
  };
}

/** How many records of past turns are those of the erased chats or user for certain: so many {@link eraseTurns} would take out. */
export function countTurns(erased: ErasedChatWords): number {
  if (erased.sessions.length === 0 && ownField(erased, "userId") === undefined) return 0;
  const places = turnPlaces(erased, []),
    { goes } = erasedRows(erased, places);
  let count = 0;
  for (const file of places.files) {
    const rows = new Set<string>(); // what a stopped erase left has most of them twice
    for (const name of [file, ...leftoversOf(file)])
      for (const row of rowsOf(name, () => undefined)) if (goes(row)) rows.add(JSON.stringify(row));
    count += rows.size;
  }
  return count;
}

function leftoversOf(file: string): readonly string[] {
  try {
    return leftovers(file);
  } catch {
    return [];
  }
}

/**
 * Takes the past turns of the erased chats, and all of the erased user, out of their files. Those that may be of others stay. Never
 * throws: what could not be changed is in `failed`.
 */
export function eraseTurns(erased: ErasedChatWords): TurnsErased {
  if (erased.sessions.length === 0 && ownField(erased, "userId") === undefined)
    return { erased: 0, goals: [], failed: [] };
  const standard = defaultTrajectDbStorePath(erased.env);
  try {
    const places = turnPlaces(erased, []),
      { ids, goals, erased: count, failed } = eraseTurnRows(
        [...places.files],
        erasedRows(erased, places),
      );
    try {
      noteErasedTurns(standard, ids);
    } catch (error) {
      return { erased: count, goals, failed: [...failed, { file: standard, code: codeOf(error) }] };
    }
    return { erased: count, goals, failed };
  } catch (error) {
    return { erased: 0, goals: [], failed: [{ file: standard, code: codeOf(error) }] };
  }
}

/**
 * Marks the past turns of the erased chats, and all of the erased user, so that no chat recalls them. The records stay in their
 * file. Never throws: `failed` is the error code when a mark could not be written. `marked`: the turns that were recalled before.
 */
export function markErasedTurns(erased: ErasedChatWords): {
  readonly marked: number;
  readonly failed?: string;
} {
  try {
    const { files, folders } = turnPlaces(erased, []),
      user = ownField(erased, "userId");
    const chats = erased.sessions.flatMap((of) => {
      const userId = ownField(of, "userId"),
        names = {
          sessionId: trajectoryText(of.sessionId, "name"),
          ...(userId !== undefined ? { userId: storedUser(userId).text } : {}),
        };
      return [...folders, ""].map((workspace) => ({ ...names, workspace }));
    });
    const marked = markTurnsErased([...files], {
      chats,
      userId: user === undefined ? undefined : storedUser(user).text,
    });
    return { marked };
  } catch (error) {
    return { marked: 0, failed: codeOf(error) };
  }
}

function lookForWords(erased: ErasedChatWords): ChatWordsLeft {
  const { env, sessions } = erased,
    erasedUser = ownField(erased, "userId");
  const unread: UnreadFile[] = [];
  if (sessions.length === 0 && erasedUser === undefined)
    return {
      turns: 0,
      turnFiles: [],
      ofUser: false,
      unclearTurns: 0,
      unclearFiles: [],
      unread,
      servers: [],
      drafts: [],
      ...promptsLeft(erased.typed, new Set(), erased.remembered ?? [], undefined, env),
    };
  const places = turnPlaces(erased, unread),
    { setup, users, files } = places,
    servers = new Set([setup.server, ...(erased.servers?.() ?? []).map(trajectoryServerAddress)]);
  const whose = whoseRow(erased, places),
    rules = erasedRows(erased, places),
    before = erased.turnsErased;
  const found = { sure: 0, unclear: 0 },
    filesOf = { sure: new Set<string>(), unclear: new Set<string>() },
    goals = new Set<string>(before?.goals);
  for (const file of [...files].flatMap((name) => [name, ...leftoversOf(name)])) {
    const cannotRead: Parameters<typeof rowsOf>[1] = (code, lines) =>
      unread.push({ file, code, ...lines });
    for (const row of rowsOf(file, cannotRead, (line) => mayBeErased(line, rules))) {
      const kind = whose(row);
      if (kind === undefined) continue;
      found[kind] += 1;
      filesOf[kind].add(file);
      const goal = ownField(row, "goal");
      if (kind === "sure" && typeof goal === "string") goals.add(goal);
    }
  }
  return {
    turns: found.sure,
    turnFiles: [...filesOf.sure],
    unchanged: (before?.failed ?? []).filter(
      ({ file }) => !unread.some((other) => other.file === file),
    ),
    ofUser: users.length > 0,
    unclearTurns: found.unclear,
    unclearFiles: [...filesOf.unclear],
    unread,
    drafts: [
      ...[...new Set(sessions.map(({ sessionId }) => sessionId))]
        .filter((name) => hasDraft(name, env))
        .map((name) => tuiComposerDraftFilePath(name, env)),
      // Of a start in this folder that never became a chat.
      ...(erased.workspaceRoot === undefined
        ? []
        : unsentWordsFiles(
            erased.workspaceRoot,
            env,
            // A name that a record has masked can be anybody of this folder.
            users.some(isMasked) ? undefined : users.length === 0 ? [undefined] : users,
          )),
    ],
    ...(setup.unread !== undefined ? { unreadConfig: setup.unread } : {}),
    servers: [...servers].filter((server) => server !== undefined),
    ...promptsLeft(
      erased.typed,
      goals,
      erased.remembered ?? [],
      sessions.length === 0
        ? undefined
        : Math.min(...sessions.map((of) => Date.parse(ownField(of, "since") ?? "") || 0)) -
            STARTING_MS,
      env,
    ),
  };
}

/** Whether a message of this session was typed and not sent. The command that deletes the chat is saved like one until it runs. */
function hasDraft(sessionId: string, env: NodeJS.ProcessEnv): boolean {
  if (!existsSync(tuiComposerDraftFilePath(sessionId, env))) return false;
  const draft = fileComposerDraftStore(env).load(sessionId);
  return (
    draft === undefined ||
    draft.pastes.length > 0 ||
    [draft.text, draft.held ?? ""].some(
      (text) => text.trim() !== "" && !/^\/delete(?:\s|$)/u.test(text.trim()),
    )
  );
}

/** The file and the server the user's own settings name; a project's settings can name neither, so they are not read. */
function trajectorySetup(env: NodeJS.ProcessEnv): {
  readonly storePath?: string | undefined;
  readonly server?: string | undefined;
  readonly unread?: string;
} {
  const inEnv = env["OMEGA_TRAJECTDB_URL"] ?? env["TRAJECTDB_URL"],
    file = userChatConfigPath(env);
  try {
    requireFile(file);
    const raw = readJsonFileSync(file);
    if (raw === null || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("not an object");
    const set = pickChatConfig(raw as Row).trajectdb;
    return {
      storePath: set === undefined ? undefined : ownField(set, "storePath"),
      server: trajectoryServerAddress(
        inEnv ?? (set === undefined ? undefined : ownField(set, "url")),
      ),
    };
  } catch (error) {
    return {
      server: trajectoryServerAddress(inEnv),
      ...(codeOf(error) === "ENOENT" ? {} : { unread: file }),
    };
  }
}

/** The files of all users with a file of their own. */
function userFiles(env: NodeJS.ProcessEnv, unread: UnreadFile[]): string[] {
  const folder = path.dirname(defaultTrajectDbStorePath(env, "any"));
  try {
    return readdirSync(folder)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => path.join(folder, name));
  } catch (error) {
    if (codeOf(error) !== "ENOENT") unread.push({ file: folder, code: codeOf(error) });
    return [];
  }
}

/** A line can be typed while the chat still starts, before its record is made. */
const STARTING_MS = 60_000;

const MARK = "[redacted]";

/** A text with its secrets marked alike: a saved chat and a record of a past turn each have marks of their own. */
function markedAlike(text: string): string {
  const marked = regExpReplace(
    redactSensitiveText(redactSecretsInText(regExpReplace(text, SHORT_KEYS, MARK))),
    /\[redacted[^\]]{0,80}\]/giu,
    MARK,
  );
  // The short form of a key takes a word along that stands straight before it.
  return regExpReplace(marked, /(?<![\w.-])[\w.-]{1,60}(?=\[redacted\])/gu, "").trim();
}

/** How much of a marked text is not a mark: any two secrets look the same there. */
function lengthWithoutMarks(text: string): number {
  return text.split(MARK).join("").trim().length;
}

/** Whether `text` is these pieces in this order, with anything between them. */
function isAround(text: string, pieces: readonly string[]): boolean {
  if (!text.startsWith(pieces[0] ?? "") || !text.endsWith(pieces.at(-1) ?? "")) return false;
  let from = 0;
  for (const piece of pieces) {
    const at = text.indexOf(piece, from);
    if (at < 0) return false;
    from = at + piece.length;
  }
  return true;
}

/** A shorter text is looked for only as a whole prompt: it can be a part of any other. */
const MIN_PART = 8;

/** A command without words of its own, such as `/exit` or `/delete confirm`. The path of a file is none. */
const PLAIN_COMMAND = /^\/[a-z][a-z-]*(?:\s+(?:--[a-z-]+|confirm))*$/u;

/** Finds a text by its first {@link MIN_PART} characters, so that a line is not compared with every text there is. */
function byStart(texts: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, string[]>();
  for (const text of new Set(texts)) {
    if (text.length < MIN_PART) continue;
    const start = text.slice(0, MIN_PART),
      same = found.get(start);
    if (same === undefined) found.set(start, [text]);
    else same.push(text);
  }
  return found;
}

/** Those of `lines` that are in one of `texts`, at its beginning or anywhere in it. */
function linesInside(lines: readonly string[], texts: readonly string[]): ReadonlySet<string> {
  const starts = byStart(lines),
    found = new Set<string>();
  if (starts.size === 0) return found;
  for (const text of new Set(texts))
    for (let at = 0; at + MIN_PART <= text.length; at += 1)
      for (const line of starts.get(text.slice(at, at + MIN_PART)) ?? [])
        if (text.startsWith(line, at)) found.add(line);
  return found;
}

/** Whether `text` holds one of these texts. */
function holdsOne(text: string, texts: ReadonlyMap<string, readonly string[]>): boolean {
  if (texts.size === 0) return false;
  for (let at = 0; at + MIN_PART <= text.length; at += 1)
    if (
      texts.get(text.slice(at, at + MIN_PART))?.some((part) => text.startsWith(part, at)) === true
    )
      return true;
  return false;
}

/**
 * The prompts of the prompt history that `typed`, `remembered` or `goals` (of the records of past turns, as these have them) have,
 * or that hold one of `remembered`, and the other lines typed `since` then. The file names no session, and a saved session does not have its shell lines or a text that was cleared.
 */
function promptsLeft(
  typed: readonly string[],
  goals: ReadonlySet<string>,
  remembered: readonly string[],
  since: number | undefined,
  env: NodeJS.ProcessEnv,
): Pick<ChatWordsLeft, "prompts" | "unclearPrompts" | "promptFile" | "unreadPrompts"> {
  const promptFile = tuiInputHistoryFilePath(env),
    erased = [...typed, ...remembered].filter((text) => text.trim() !== "");
  if (erased.length === 0 && goals.size === 0 && since === undefined)
    return { prompts: 0, unclearPrompts: 0, promptFile };
  let unreadPrompts: string | undefined;
  const rows = [...rowsOf(promptFile, (code) => (unreadPrompts = code))];
  // Saved text has its secrets masked and can be cut, or can go on with a file the prompt names.
  const whole = new Set(erased.map((text) => trajectoryText(text, "prompt"))),
    marked = erased.map(markedAlike),
    lines = rows
      .map((row) => ownField(row, "text"))
      .filter((text) => typeof text === "string")
      .map(markedAlike),
    inside = linesInside(
      lines.filter((line) => lengthWithoutMarks(line) >= MIN_PART),
      marked,
    ),
    // The saved chat also marks a value that only looks like a secret to who knows it, such as a key in a variable.
    around = marked
      .flatMap((text) => (text.includes(MARK) ? [text.split(MARK)] : []))
      .filter((pieces) => pieces.join("").length >= MIN_PART),
    parts = byStart(
      remembered.map(markedAlike).filter((text) => lengthWithoutMarks(text) >= MIN_PART),
    );
  const isErased = (text: string): boolean => {
    const typedText = markedAlike(text),
      isLong = lengthWithoutMarks(typedText) >= MIN_PART;
    if (typedText.includes(MARK) && !isLong) return false;
    const cut = trajectoryText(text, "prompt");
    return (
      whole.has(cut) ||
      goals.has(cut) ||
      (isLong && inside.has(typedText)) ||
      holdsOne(typedText, parts) ||
      around.some((pieces) => isAround(typedText, pieces))
    );
  };
  let prompts = 0,
    unclearPrompts = 0;
  for (const row of rows) {
    const text = ownField(row, "text");
    if (typeof text !== "string") continue;
    // A line that lost its time, when the file was shortened, can be of any time.
    if (isErased(text)) prompts += 1;
    else if (
      since !== undefined &&
      !PLAIN_COMMAND.test(text.trim()) &&
      !(Date.parse(String(ownField(row, "at"))) < since)
    )
      unclearPrompts += 1;
  }
  return {
    prompts,
    unclearPrompts,
    promptFile,
    ...(unreadPrompts !== undefined ? { unreadPrompts } : {}),
  };
}

const list = (items: readonly string[]): string =>
  [items.slice(0, -1).join(", "), ...items.slice(-1)].filter((item) => item !== "").join(" and ");

/**
 * What stays and what the person can do about it, for the answer of an erase and of `/delete`; undefined when nothing is left.
 * `others` are named first. `shown` is a path as a line may show it.
 */
export function chatWordsLeftText(
  left: ChatWordsLeft,
  shown: (file: string) => string,
  others: readonly string[] = [],
): string | undefined {
  const all = (files: readonly string[]): string => list(files.map(shown)),
    turns = left.turns + left.unclearTurns > 0;
  const isDamaged = ({ lines }: UnreadFile): boolean => lines !== undefined,
    unchanged = left.unchanged ?? [],
    why = [...new Set(unchanged.map(({ code }) => code))].join(", ");
  const places = [
    ...(left.turns > 0
      ? [
          `the records of past turns in ${all(left.turnFiles)}${why === "" ? "" : ` (${left.turnFiles.length === 1 ? "it" : "they"} could not be changed: ${why})`}`,
        ]
      : unchanged.map(
          ({ file, code }) => `what ${shown(file)} may still have (it could not be changed: ${code})`,
        )),
    ...(left.unclearTurns > 0
      ? [
          `records of past turns in ${all(left.unclearFiles)} that may be of these chats (they name another folder, no session or user, or a name that is masked or cut, or another project's chat has the same name)`,
        ]
      : []),
    ...(left.prompts > 0
      ? [
          `the typed prompts in ${shown(left.promptFile)}${left.unclearPrompts > 0 ? " (other lines there may be of these chats too: the file names no chat)" : ""}`,
        ]
      : []),
    ...(left.prompts === 0 && left.unclearPrompts > 0
      ? [
          `typed prompts in ${shown(left.promptFile)} that may be of these chats (the file names no chat)`,
        ]
      : []),
    ...(left.drafts.length > 0 ? [`what was typed and not sent, in ${all(left.drafts)}`] : []),
    ...left.unread
      .filter((file) => !isDamaged(file))
      .map(
        ({ file, code }) =>
          `any records of past turns in ${shown(file)} that cannot be read (${code})`,
      ),
    ...left.unread.filter(isDamaged).flatMap((file) => damagedLineWords(file, shown)),
    ...(left.unreadPrompts !== undefined
      ? [
          `any typed prompts in ${shown(left.promptFile)} that cannot be read (${left.unreadPrompts})`,
        ]
      : []),
    ...(left.unreadConfig !== undefined
      ? [
          `any records of past turns in a file that ${shown(left.unreadConfig)} names, which cannot be read`,
        ]
      : []),
    ...(left.servers.length > 0
      ? [
          `the TrajectDB server${left.servers.length === 1 ? "" : "s"} at ${list(left.servers)} (copies may be there)`,
        ]
      : []),
  ];
  if (places.length === 0) return undefined;
  const marks = [
    ...(turns
      ? [
          `a past turn has ${left.ofUser ? 'the "userId" of its user, and ' : ""}the "sessionId" and the "workspace" (folder) of its chat`,
        ]
      : []),
    ...(left.prompts + left.unclearPrompts > 0
      ? ['a typed prompt has its "text" and, mostly, its time ("at")']
      : []),
  ];
  const steps = [
    ...(marks.length > 0
      ? [
          `To remove them, close every omega chat, then delete their lines from the file by hand: ${marks.join("; ")}.`,
        ]
      : []),
    ...(left.drafts.length > 0
      ? [
          "What was not sent is in a file of its own, one for all chats of the same name: delete that file.",
        ]
      : []),
    ...(left.unread.some(isDamaged)
      ? ["Look at a damaged line, and delete it if it is of what you erased."]
      : []),
    ...(left.unread.some((file) => !isDamaged(file)) ||
    left.unreadPrompts !== undefined ||
    left.unreadConfig !== undefined
      ? ["Repair a file that cannot be read, and look into it yourself."]
      : []),
    ...(left.servers.length > 0
      ? ["Only whoever runs such a server can remove copies from it."]
      : []),
  ];
  return `${list([...others, ...places])}. ${steps.join(" ")}`;
}

/**
 * Whether an erase did not reach all of its records: one is still in its file, or a file or a line that can hold one cannot be read. A
 * damaged line that names nothing of what was erased does not count: every erase would fail for it.
 */
export function mayHoldErased({ turns, unchanged = [], unread }: ChatWordsLeft): boolean {
  return (
    turns > 0 ||
    unchanged.length > 0 ||
    unread.some(({ lines, mayBeErased: named }) => lines === undefined || named !== undefined)
  );
}

/** The added `--json` fields; none when nothing is left. */
export function chatWordsLeftFields(left: ChatWordsLeft): {
  readonly trajectoriesLeft?: number;
  readonly trajectoriesLeftIn?: string[];
  readonly trajectoryFilesFailed?: {
    readonly file: string;
    readonly code: string;
    readonly lines?: number[];
  }[];
  readonly trajectoryServers?: string[];
  readonly promptsLeft?: number;
  readonly promptsUnclear?: number;
  readonly promptsLeftIn?: string;
  readonly promptsUnread?: string;
  readonly draftsLeftIn?: string[];
} {
  const turns = left.turns + left.unclearTurns,
    failed: readonly UnreadFile[] = [
      ...(left.unchanged ?? []),
      ...left.unread,
      ...(left.unreadConfig !== undefined
        ? [{ file: left.unreadConfig, code: "invalid-config" }]
        : []),
    ];
  return {
    ...(turns > 0
      ? {
          trajectoriesLeft: turns,
          trajectoriesLeftIn: [...new Set([...left.turnFiles, ...left.unclearFiles])],
        }
      : {}),
    ...(failed.length > 0
      ? {
          trajectoryFilesFailed: failed.map(({ file, code, lines }) => ({
            ...{ file, code },
            ...(lines !== undefined ? { lines: [...lines] } : {}),
          })),
        }
      : {}),
    ...(left.servers.length > 0 ? { trajectoryServers: [...left.servers] } : {}),
    ...(left.prompts > 0 ? { promptsLeft: left.prompts } : {}),
    ...(left.unclearPrompts > 0 ? { promptsUnclear: left.unclearPrompts } : {}),
    ...(left.prompts + left.unclearPrompts > 0 || left.unreadPrompts !== undefined
      ? { promptsLeftIn: left.promptFile }
      : {}),
    ...(left.unreadPrompts !== undefined ? { promptsUnread: left.unreadPrompts } : {}),
    ...(left.drafts.length > 0 ? { draftsLeftIn: [...left.drafts] } : {}),
  };
}
