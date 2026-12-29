/**
 * What this process knows of each chat on disk: its record as it was read or written last, and why the newest save
 * failed. What a person is told comes from here, so "session saved" follows from a write that worked and never from what
 * the screen shows.
 */
import { lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { DurableRunRecord, DurableRunStore, JsonObject } from "@omega/core";
import { ownField } from "../own-fields.js";
import {
  isDiskFull,
  plainSaveFailure,
  RECORD_REMOVED,
  saveFailureReason,
  saveFailureRepair,
} from "./save-failure.js";
import { goesOnHere } from "./chat-to-copy.js";
import { liveChatSessionRef, switchLiveChatSession } from "./session-switch.js";

/** A chat whose record could not be made has an id that starts with this until a later save makes one. */
export const STAND_IN = "chat-ephemeral-";

/** A store that tells where it is and whether its folder is still there (session-store-v2.ts). */
interface PlacedStore {
  readonly folder: string;
  /** `gone`: only the folder of the chats was removed. `place-gone`: the project, or the disk it is on, is not there either. */
  whereabouts(): "there" | "gone" | "place-gone";
}

interface Failure {
  readonly reason: string;
  /** The same for the full screen: `the disk is full`. */
  readonly plain: string;
  readonly repair?: string;
  /** The disk is full: a copy on the same disk helps nobody. */
  readonly full: boolean;
  /** User messages that the failed save would have written. */
  readonly wanted: number;
}

type RecordParts = Pick<DurableRunRecord, "agent" | "input" | "metadata">;

interface ChatOnDisk {
  /** What the record is made of, without the transcript: as it was read or written last, or of the stand-in. */
  readonly parts?: RecordParts;
  /** User messages on disk; undefined when this process never read or wrote the record. */
  readonly messages?: number;
  readonly failure?: Failure;
  /** The reason that was said last. The next save that works says so. */
  readonly told?: string;
  /** What is to be said and was not yet. */
  readonly news?: "failed" | "saved" | "made";
  /** Somebody deleted or erased the record: no save makes one again, also when its folder goes later. */
  readonly isDeleted?: true;
}

const chats = new Map<string, ChatOnDisk>();
/** A chat writes to one record at a time; a few more cover the sessions it just left. */
const KEPT = 8;
/** A record that was made anew, by the id it had before. */
const movedTo = new Map<string, string>();

function keep(recordId: string, chat: ChatOnDisk): void {
  chats.delete(recordId);
  chats.set(recordId, chat);
  for (const id of chats.keys()) {
    if (chats.size <= KEPT) break;
    chats.delete(id);
  }
}

const userMessages = (rows: unknown): number =>
  Array.isArray(rows)
    ? rows.filter(
        (row: unknown) =>
          typeof row === "object" &&
          row !== null &&
          ownField(row as { role?: unknown }, "role") === "user",
      ).length
    : 0;

/** The writer has the transcript, and a long one is not kept twice. What an older version did to the record ends with it. */
function partsOf({ agent, input, metadata }: DurableRunRecord): RecordParts {
  const {
    transcript: _transcript,
    chatOlderVersionSavedAt: _savedByOlder,
    ...rest
  } = metadata ?? {};
  return { agent, input, metadata: rest };
}

const transcriptOf = (record: DurableRunRecord): unknown =>
  ownField(record.metadata ?? {}, "transcript");

/** The id under which the chat of `recordId` is saved now. */
export const savedUnder = (recordId: string): string => movedTo.get(recordId) ?? recordId;

/** No save of this chat has made a record: there is nothing to resume. */
export const hasNoRecord = (recordId: string): boolean => savedUnder(recordId).startsWith(STAND_IN);

/** The project of a chat that has no record on disk yet: `/resume` typed in it looks for the earlier chats there. */
export function projectWithoutRecord(recordId: string): string | undefined {
  const projectId = hasNoRecord(recordId)
    ? chats.get(savedUnder(recordId))?.parts?.metadata?.["projectId"]
    : undefined;
  return typeof projectId === "string" ? projectId : undefined;
}

/** The record was just read from the disk. */
export function noteChatRead(record: DurableRunRecord): void {
  keep(record.id, { parts: partsOf(record), messages: userMessages(transcriptOf(record)) });
}

/**
 * What a chat writes into its record beside the transcript: its background tasks and their results, receipts, what waits.
 * A record that is made anew holds the newest of each, also when the last write found the folder gone.
 */
export function noteChatFields(recordId: string, fields: JsonObject): void {
  const chat = chats.get(recordId);
  if (chat?.parts === undefined) return;
  const { parts } = chat;
  chats.set(recordId, {
    ...chat,
    parts: { ...parts, metadata: { ...parts.metadata, ...fields } },
  });
}

/** The record could not be made: the chat runs with a stand-in, and its next save tries to make one. */
export function noteChatNotMade(
  store: DurableRunStore,
  standIn: DurableRunRecord,
  error: unknown,
): void {
  const failure = failureOf(store, error, 0);
  movedTo.delete(standIn.id); // the id is made of the session's, so an earlier chat can have had it
  keep(standIn.id, {
    parts: partsOf(standIn),
    messages: 0,
    failure,
    told: failure.reason,
    news: "failed",
  });
}

/** A save worked. `record` is what the store holds now, when it says so. */
export function noteChatSaved(
  recordId: string,
  record: DurableRunRecord | undefined,
  messages: number,
): void {
  const before = chats.get(recordId);
  const parts = record === undefined ? before?.parts : partsOf(record);
  // A failure that nobody was told of yet is not worth a word any more, nor is its end.
  const isEnd = before?.told !== undefined && before.news !== "failed";
  const news = before?.news === "made" ? before.news : isEnd ? "saved" : undefined;
  keep(recordId, {
    ...(parts !== undefined ? { parts } : {}),
    messages,
    ...(news !== undefined ? { news } : {}),
  });
}

/** A save failed. Said once for each reason, not on every turn. */
export function noteChatNotSaved(
  store: DurableRunStore,
  recordId: string,
  error: unknown,
  wanted: number,
): void {
  const before = chats.get(recordId);
  const failure = failureOf(store, error, wanted);
  const isGone = (placeOf(store)?.whereabouts() ?? "there") !== "there";
  const isDeleted = before?.isDeleted === true || failure.reason === RECORD_REMOVED;
  const messages = isGone || isDeleted ? 0 : before?.messages;
  const isNews = before?.told !== failure.reason;
  keep(recordId, {
    ...(before?.parts !== undefined ? { parts: before.parts } : {}),
    ...(messages !== undefined ? { messages } : {}),
    failure,
    told: failure.reason,
    ...(isDeleted ? { isDeleted } : {}),
    ...(isNews
      ? { news: "failed" as const }
      : before?.news !== undefined
        ? { news: before.news }
        : {}),
  });
}

function placeOf(store: DurableRunStore): PlacedStore | undefined {
  const placed = store as Partial<PlacedStore>;
  return typeof placed.whereabouts === "function" && typeof placed.folder === "string"
    ? (placed as PlacedStore)
    : undefined;
}

function failureOf(store: DurableRunStore, error: unknown, wanted: number): Failure {
  const place = placeOf(store);
  const where = place?.whereabouts();
  if (
    place !== undefined &&
    where !== undefined &&
    where !== "there" &&
    error instanceof FolderGoneError
  ) {
    return {
      reason: `the folder ${place.folder} is gone`,
      plain: "its folder is gone",
      repair: "Bring the folder back",
      full: false,
      wanted,
    };
  }
  const repair = saveFailureRepair(error);
  return {
    reason: saveFailureReason(error, place?.folder),
    plain: plainSaveFailure(error),
    ...(repair !== undefined ? { repair } : {}),
    full: isDiskFull(error),
    wanted,
  };
}

/** The project's folder, or the disk the chats are on, is not there. A chat save makes nothing in its place; the project's memory can. */
export class FolderGoneError extends Error {}

export function refuseGonePlace(store: DurableRunStore): void {
  if (placeOf(store)?.whereabouts() === "place-gone")
    throw new FolderGoneError("the folder of the chats is gone");
}

const beingMade = new Map<string, Promise<DurableRunRecord>>();

/**
 * Makes a record for a chat that has none on disk: none could be made at its start, or the folder of the chats was
 * removed while it runs. The chat goes on under it. Undefined when there is one, or when only this record is missing: then
 * somebody erased or deleted it, and it stays away.
 */
export async function saveAsNewRecord(
  store: DurableRunStore,
  recordId: string,
  metadata: JsonObject,
): Promise<DurableRunRecord | undefined> {
  const chat = chats.get(recordId);
  const kept = chat?.isDeleted === true ? undefined : chat?.parts;
  if (
    kept === undefined ||
    !(recordId.startsWith(STAND_IN) || placeOf(store)?.whereabouts() === "gone")
  )
    return undefined;
  refuseGonePlace(store); // also for a chat that never had a record: nothing is made in the place of a project that is gone
  const making = beingMade.get(recordId) ?? makeRecord(store, recordId, kept, metadata);
  beingMade.set(recordId, making);
  try {
    return await making;
  } finally {
    beingMade.delete(recordId);
  }
}

async function makeRecord(
  store: DurableRunStore,
  recordId: string,
  { agent, input, metadata }: RecordParts,
  added: JsonObject,
): Promise<DurableRunRecord> {
  const made = await store.create({ agent, input, metadata: { ...metadata, ...added } });
  const before = chats.get(recordId);
  movedTo.set(recordId, made.id);
  for (const [from, to] of movedTo) if (to === recordId) movedTo.set(from, made.id);
  const isFolderBack = !recordId.startsWith(STAND_IN);
  keep(made.id, {
    ...before,
    parts: partsOf(made),
    ...(isFolderBack ? { news: "made" as const } : {}),
  });
  chats.delete(recordId);
  const live = liveChatSessionRef(store);
  if (live?.recordId === recordId)
    switchLiveChatSession(store, { sessionId: live.sessionId, recordId: made.id });
  return made;
}

/** The full screen draws a row that begins so in the colour of a warning. */
export const NOT_SAVED_NOW = "This chat cannot be saved: ";

/** `person`: somebody types in this chat, so a command can help. Otherwise it is a script. */
export interface SaveNewsReader {
  readonly person: boolean;
  /** The full screen: one short sentence, because the way out stands in the list under Down. */
  readonly hasList?: boolean;
}

/** What to say about the saves of this chat now, one line; undefined when there is nothing new. */
export function takeChatSaveNews(
  recordId: string,
  { person, hasList = false }: SaveNewsReader,
): string | undefined {
  const id = savedUnder(recordId);
  const chat = chats.get(id);
  if (chat?.news === undefined) return undefined;
  const { news, ...rest } = chat;
  chats.set(id, rest);
  if (news === "saved") return "This chat is saved again, with everything in it.";
  if (news === "made")
    return "The folder with this saved chat was removed. It is there again, and this chat is saved in it with everything in it.";
  return chat.failure === undefined
    ? undefined
    : hasList
      ? `${NOT_SAVED_NOW}${chat.failure.plain}. You can go on.`
      : notSavedNotice(chat.failure, person, chat.messages === 0);
}

function notSavedNotice(
  { reason, repair, full }: Failure,
  person: boolean,
  isAll: boolean,
): string {
  const what = isAll ? "This chat cannot be saved" : "This chat cannot be saved any further";
  const help = repair === undefined ? "" : `${repair}, or `;
  const sentence = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
  if (reason === RECORD_REMOVED)
    return `${what}: ${reason}. You can go on${person ? "; /fork <name> goes on in a new saved chat with everything in it" : ""}.`;
  if (!person)
    return `${what}: ${reason}. ${sentence(`${help}name a file in another folder with --session-store.`)}`;
  const copy = copyPlace(full, reason);
  return (
    `${what}: ${reason}. You can go on: each answer tries again to save all of it. ` +
    sentence(
      `${help}keep a copy elsewhere with /export <file>${copy === undefined ? " on another disk; /export alone shows the whole text here" : `, for example /export ${copy}`}.`,
    )
  );
}

/** Where "Save a copy elsewhere" puts the chat: undefined while it is saved, and `file` is missing when only the person knows a place. */
export function copyOfUnsavedChat(recordId: string): { readonly file?: string } | undefined {
  const failure = chats.get(savedUnder(recordId))?.failure;
  if (failure === undefined) return undefined;
  const file = copyPlace(failure.full, failure.reason);
  return file === undefined ? {} : { file };
}

/** A file in this folder that is not there yet: a copy never takes the place of another one. */
export function freeCopyIn(folder: string): string {
  const isFree = (file: string): boolean => {
    try {
      return lstatSync(file, { throwIfNoEntry: false }) === undefined;
    } catch {
      return true; // Nobody may look. The writing says what is wrong.
    }
  };
  let file = path.join(folder, "omega-chat.md");
  for (let n = 2; n <= 1_000 && !isFree(file); n += 1)
    file = path.join(folder, `omega-chat-${n}.md`);
  return file;
}

/** What a folder on another disk is called here, for an example. */
export const OTHER_DISK =
  process.platform === "win32"
    ? "D:\\chats"
    : process.platform === "darwin"
      ? "/Volumes/stick"
      : "/media/stick";

/** A new file in the person's home for a copy of the chat; undefined when the home is on the disk that is full. */
function copyPlace(full: boolean, reason: string): string | undefined {
  const home = homedir();
  if (home === "") return undefined;
  if (full) {
    const folder = / at (.+)$/u.exec(reason)?.[1];
    if (
      folder === undefined ||
      deviceOf(folder) === undefined ||
      deviceOf(folder) === deviceOf(home)
    )
      return undefined;
  }
  return freeCopyIn(home);
}

/** The disk of a file or, when it is not there, of the folder above it. */
function deviceOf(file: string): number | undefined {
  for (let at = path.resolve(file); ; at = path.dirname(at)) {
    try {
      return statSync(at).dev;
    } catch {
      if (path.dirname(at) === at) return undefined;
    }
  }
}

/** The line about the session that the full screen leaves behind, once its last save has ended; undefined when nothing more is known. */
export function sessionLineOnExit(
  chat: { readonly recordId: string; readonly sessionId: string } | undefined,
  isSaved: boolean,
  /** Another chat is open in this folder, so the command has to name this one. */
  isAnotherOpen: (sessionId: string) => boolean = () => false,
): string | undefined {
  if (chat === undefined) return undefined;
  const goesOn = goesOnHere(chat.sessionId, isAnotherOpen(chat.sessionId));
  const notSaved = notSavedLine(chat.recordId, goesOn);
  if (notSaved !== undefined || !isSaved) return notSaved;
  return chats.has(savedUnder(chat.recordId)) && !hasNoRecord(chat.recordId)
    ? `Saved. ${goesOn}\n`
    : undefined;
}

/** Whether the newest save of this chat failed. */
export const isChatUnsaved = (recordId: string): boolean =>
  chats.get(savedUnder(recordId))?.failure !== undefined;

/** What of a chat is missing on disk, and why; undefined when its newest save worked, or this process knows of none. */
function missingOf(
  recordId: string,
):
  | { readonly reason: string; readonly what: "all" | "last" | "newer"; readonly last: string }
  | undefined {
  const chat = chats.get(savedUnder(recordId));
  if (chat?.failure === undefined) return undefined;
  const { reason, wanted } = chat.failure;
  const missing = chat.messages === undefined ? 0 : wanted - chat.messages;
  const what =
    chat.messages === 0 || hasNoRecord(recordId) ? "all" : missing > 0 ? "last" : "newer";
  return { reason, what, last: missing === 1 ? "message" : `${missing} messages` };
}

/** What a person reads when a chat ends whose newest save failed. `goesOn` is the sentence with the command that opens what is there. */
export function notSavedLine(recordId: string, goesOn: string): string | undefined {
  const missing = missingOf(recordId);
  if (missing === undefined) return undefined;
  const { reason, what, last } = missing;
  if (what === "all") return `Not saved: ${reason}.\n`;
  return `Saved ${what === "last" ? `without your last ${last}` : "only up to an earlier message"}: ${reason}. ${goesOn}\n`;
}

/** The same for a script, in the words it knows. `resume` is the command that reopens what is there. */
export function notSavedExitLine(recordId: string, resume: string): string | undefined {
  const missing = missingOf(recordId);
  if (missing === undefined) return undefined;
  const { reason, what, last } = missing;
  if (what === "all") return `session not saved — ${reason}, so there is nothing to resume\n`;
  return what === "last"
    ? `session saved without your last ${last} (${reason}) — ${resume}\n`
    : `session saved only up to an earlier message (${reason}) — ${resume}\n`;
}
