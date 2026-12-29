/**
 * Which saved chats `omega memory erase` took away. A window that still has one of them open can then tell an erase from a
 * folder that is away for a moment, and lets go of the messages as well. Kept beside the chats are a digest of the id of the
 * record and the time, and by a digest of the user how many notes of erased chats were taken out of memory.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { DurableRunRecord } from "@omega/core";
import { ownField } from "../own-fields.js";
import { CHAT_SESSION_USER_METADATA_KEY } from "./chat-user-id.js";
import { CHAT_SESSION_METADATA_KEY, CHAT_TRANSCRIPT_METADATA_KEY } from "./session-controls.js";

type Erased = readonly (readonly [digest: string, at: string])[];

/** Of the erases before this one. */
const KEPT = 1000;

const fileOf = (root: string): string => path.join(root, "erased-chats.json");
const digestOf = (recordId: string): string =>
  createHash("sha256").update(recordId).digest("hex").slice(0, 32);

async function rowsIn(root: string, name: "chats" | "notesTaken"): Promise<readonly unknown[][]> {
  try {
    const rows: unknown = ownField(
      JSON.parse(await readFile(fileOf(root), "utf8")) as Record<string, unknown>,
      name,
    );
    return Array.isArray(rows) ? rows.filter((row): row is unknown[] => Array.isArray(row)) : [];
  } catch {
    return []; // none yet, or nothing that can be read
  }
}

const erasedIn = async (root: string): Promise<Erased> =>
  (await rowsIn(root, "chats")).filter((row): row is [string, string] => row.length === 2);

/** How far a folder's memory is with the notes of chats that an earlier version had erased (deleted-chat-memory.ts). */
export interface NotesTaken {
  /** They are all gone, and nobody has to look again. */
  readonly isDone: boolean;
  /** So many were taken out that no person has read about. */
  readonly untold: number;
}

type NotesRow = [user: string, at: string, isDone: boolean, untold: number];
const isNotesRow = (row: unknown[]): row is NotesRow =>
  row.length === 4 && typeof row[2] === "boolean" && Number.isSafeInteger(row[3]);
const notesIn = async (root: string): Promise<readonly NotesRow[]> =>
  (await rowsIn(root, "notesTaken")).filter(isNotesRow);

/** `user` is undefined for a chat without `--user`. Undefined when nobody has looked yet. */
export async function notesTaken(
  root: string,
  user: string | undefined,
): Promise<NotesTaken | undefined> {
  const digest = digestOf(user ?? "");
  const row = (await notesIn(root)).find(([one]) => one === digest);
  return row === undefined ? undefined : { isDone: row[2], untold: row[3] };
}

/** Under the lock of the store. */
export async function noteNotesTaken(
  root: string,
  user: string | undefined,
  { isDone, untold }: NotesTaken,
  write: (file: string, value: unknown) => Promise<unknown>,
): Promise<void> {
  const digest = digestOf(user ?? "");
  const others = (await notesIn(root)).filter(([one]) => one !== digest).slice(-KEPT);
  const row: NotesRow = [digest, new Date().toISOString(), isDone, untold];
  await write(fileOf(root), { chats: await erasedIn(root), notesTaken: [...others, row] });
}

/** After the records are gone, under the lock of the store. */
export async function noteErasedChats(
  root: string,
  recordIds: ReadonlySet<string>,
  write: (file: string, value: unknown) => Promise<void>,
): Promise<void> {
  const at = new Date().toISOString();
  const now = [...recordIds].map((id) => [digestOf(id), at] as const);
  const digests = new Set(now.map(([digest]) => digest));
  const before = (await erasedIn(root)).filter(([digest]) => !digests.has(digest));
  const notes = await notesIn(root);
  await write(fileOf(root), {
    chats: [...before.slice(-KEPT), ...now],
    ...(notes.length === 0 ? {} : { notesTaken: notes }),
  });
}

export async function erasedChatAt(root: string, recordId: string): Promise<string | undefined> {
  const digest = digestOf(recordId);
  return (await erasedIn(root)).find(([one]) => one === digest)?.[1];
}

const deletedFileOf = (root: string): string => path.join(root, "deleted-chats.json");

function deletedIn(root: string): Erased {
  try {
    const chats: unknown = JSON.parse(readFileSync(deletedFileOf(root), "utf8"));
    return Array.isArray(chats)
      ? chats.filter((row): row is [string, string] => Array.isArray(row) && row.length === 2)
      : [];
  } catch {
    return []; // none yet, or nothing that can be read
  }
}

/** A chat was deleted (`/delete`), as every window of the folder can see here: a digest of its number and the time, nothing else. */
export async function noteDeletedChat(
  root: string,
  chat: string,
  at: string,
  write: (file: string, value: unknown) => Promise<void>,
): Promise<void> {
  const digest = digestOf(chat);
  const before = deletedIn(root).filter(([one]) => one !== digest);
  await write(deletedFileOf(root), [...before.slice(-KEPT), [digest, at]]);
}

/** Whether a background task belongs to a chat that was deleted after it began. `file`: the record of any chat of the folder. */
export function isOfDeletedChat(
  file: string,
): (task: { readonly chat?: string | undefined; readonly startedAt: string }) => boolean {
  const deleted = new Map(deletedIn(path.dirname(path.dirname(file))));
  return ({ chat, startedAt }) => {
    const at = chat === undefined ? undefined : deleted.get(digestOf(chat));
    return at !== undefined && Date.parse(startedAt) <= Date.parse(at);
  };
}

/** A record as it was made, without anything that was said or done in the chat. */
export function recordAsMade(record: DurableRunRecord): DurableRunRecord {
  const { id, agent, status, sessionId, traceId, createdAt, updatedAt } = record;
  const session = ownField(record.input, "sessionId");
  const workspace = ownField(record.input, "workspaceId");
  const kept = new Set([
    CHAT_SESSION_METADATA_KEY,
    CHAT_SESSION_USER_METADATA_KEY,
    "chatSessionProtocol",
    "projectId",
  ]);
  return {
    id,
    agent,
    input: {
      input: "",
      ...(session === undefined ? {} : { sessionId: session }),
      ...(workspace === undefined ? {} : { workspaceId: workspace }),
    },
    status,
    sessionId,
    traceId,
    createdAt,
    updatedAt,
    checkpoints: [],
    metadata: Object.fromEntries(
      Object.entries(record.metadata ?? {}).filter(([name]) => kept.has(name)),
    ),
  };
}

/** The empty record that takes the place of an erased one. It says when that was, as `/delete` does. */
export const emptyRecordOf = (made: DurableRunRecord, erasedAt: string): DurableRunRecord => {
  const now = new Date().toISOString();
  return {
    ...made,
    createdAt: now,
    updatedAt: now,
    metadata: {
      ...made.metadata,
      [CHAT_TRANSCRIPT_METADATA_KEY]: [],
      deletedAt: erasedAt,
      erased: true,
    },
  };
};

export const wasErased = (record: DurableRunRecord): boolean =>
  ownField(record.metadata ?? {}, "erased") === true;

/** An open window put it in the place of an erased chat, and nothing was said in it yet. */
export function isEmptyAfterErase(record: DurableRunRecord): boolean {
  const rows = ownField(record.metadata ?? {}, CHAT_TRANSCRIPT_METADATA_KEY);
  return wasErased(record) && Array.isArray(rows) && rows.length === 0;
}

/**
 * Whether a background task is one of the erased chat whose place `record` took. The window that was open still lists it, but nothing
 * of it is written again: neither what it was asked nor what it did.
 */
export function isOfErasedChat(
  task: { readonly chat?: string | undefined; readonly startedAt: string },
  record: DurableRunRecord,
): boolean {
  const session = ownField(record.metadata ?? {}, CHAT_SESSION_METADATA_KEY);
  return (
    wasErased(record) &&
    (task.chat === undefined || task.chat === session) &&
    Date.parse(task.startedAt) <= Date.parse(record.createdAt)
  );
}
