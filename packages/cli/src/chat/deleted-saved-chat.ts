/**
 * What a person reads when a saved chat was deleted that is not the open one (`/delete <chat> confirm`, and "Delete a chat" in the
 * list of saved chats), or why it was not.
 */
import path from "node:path";
import type { DurableRunRecord, DurableRunStore } from "@omega/core";
import type { TaskAtWork as OtherTask } from "../chat-session-erasure.js";
import type { ChatWordsLeft } from "../chat-words-left.js";
import type { TranscriptDeletion } from "./delete-transcript.js";
import { type ForgottenChat, savedChatMemoryLines } from "./deleted-chat-memory.js";
import { noteDeletedChat } from "./erased-chats.js";
import { chatSessionStoreV2Root } from "./session-store-root.js";
import {
  type ChatSessionBackgroundTaskRecord,
  removeTasksOfChat,
  tasksOfChat,
} from "./session-controls.js";
import { folderInWords } from "./other-folder-chats.js";
import { chatFileOf } from "./session-tool-approvals.js";
import type { TaskAtWork } from "./tasks-with-messages.js";
import { sanitizeExternalTerminalText } from "./terminal-text-sanitizer.js";

/** So much of a chat's name, or of what a task was asked, stands in a line. */
const LONGEST = 60;
const quoted = (text: string): string => {
  const words = sanitizeExternalTerminalText(text).replace(/\s+/gu, " ").trim();
  return `"${words.length > LONGEST ? `${words.slice(0, LONGEST)}…` : words}"`;
};
const lines = (said: readonly string[]): string =>
  `\n${said.map((line) => (line.startsWith("  ") ? line : `  ${line}`)).join("\n")}\n`;

export const savedChatNotFound = (name: string): string =>
  lines([`There is no saved chat ${quoted(name)} in this folder.`]);

/**
 * The background tasks that send the messages of the chat to a model from another window: it saves them with the chat that it was
 * opened with, so every saved chat of the folder is looked at.
 */
export async function tasksOfOtherWindows(
  store: DurableRunStore,
  record: DurableRunRecord,
  env: NodeJS.ProcessEnv,
): Promise<readonly OtherTask[]> {
  const all = storeFileOf(store, record);
  if (all === undefined) return [];
  const { tasksAtWorkWith } = await import("../chat-session-erasure.js");
  return await tasksAtWorkWith(all, [record], env);
}

/** The path under which the store of the folder is known; undefined for one that keeps no files. */
function storeFileOf(store: DurableRunStore, record: DurableRunRecord): string | undefined {
  const file = chatFileOf(store, record.id)?.file;
  return file === undefined
    ? undefined
    : `${path.dirname(path.dirname(file)).replace(/\.v2$/u, "")}.json`;
}

/**
 * The finished tasks of a deleted chat, and what they made, go with it. They stand in the record of the chat that their window was
 * opened with, so all of the folder are looked at. The deletion is noted first: a window that is open and still has such a task does not
 * save it again. Gives the tasks that went.
 */
export async function removeItsTasks(
  store: DurableRunStore,
  record: DurableRunRecord,
  chat: string,
  deletedAt: string,
): Promise<readonly ChatSessionBackgroundTaskRecord[]> {
  const all = storeFileOf(store, record);
  const { listChatSessionRecords, writeJsonAtomic } = await import("../chat-session-erasure.js");
  if (all !== undefined)
    await noteDeletedChat(chatSessionStoreV2Root(all), chat, deletedAt, writeJsonAtomic).catch(
      () => undefined,
    );
  const went = new Map(tasksOfChat(record, chat).map((task) => [task.id, task]));
  for (const one of all === undefined ? [record] : await listChatSessionRecords(all)) {
    for (const task of tasksOfChat(one, chat)) went.set(task.id, task);
    await removeTasksOfChat(store, one, chat).catch(() => undefined);
  }
  return [...went.values()];
}

/** `here` can be stopped in this window. */
export function savedChatStays(
  name: string,
  here: readonly TaskAtWork[],
  others: readonly OtherTask[],
): string {
  const count = here.length + others.length;
  const [work, them] = count === 1 ? ["task still works", "it"] : ["tasks still work", "them"];
  const isFar = others.some(({ isUnsure }) => isUnsure === true);
  return lines([
    `Not deleted: ${quoted(name)}. ${count} background ${work} with its messages${here.length > 0 ? "" : isFar ? ", maybe on another machine or in another container" : " in another window"}.`,
    ...here.map(({ task }) => `  ${quoted(task)}`),
    `Let ${them} end, or stop ${them} ${here.length === count ? "with /tasks" : "there with /tasks"}. Then delete the chat.`,
  ]);
}

export const savedChatNotDeleted = (
  name: string,
  { why, file }: Extract<TranscriptDeletion, { readonly isGone: false }>,
): string =>
  lines([
    `Not deleted: ${quoted(name)}. The saved chat could not be changed (${why}).${file === undefined ? "" : ` It is in ${folderInWords(file)}.`}`,
  ]);

/** Where the work of its tasks is that nobody has fetched. The tasks themselves go with the chat. */
export function workOfItsTasks(tasks: readonly ChatSessionBackgroundTaskRecord[]): string[] {
  return tasks.flatMap(({ task, worktree, recoveryPatch }) => {
    const place =
      recoveryPatch !== undefined && recoveryPatch.files > 0 ? recoveryPatch.path : worktree?.path;
    return place === undefined
      ? []
      : [`What its task ${quoted(task)} changed is in ${folderInWords(place)}.`];
  });
}

/** What was typed stands in other files of Omega too. */
function wordsLeftLine(left: ChatWordsLeft | undefined): string[] {
  if (left === undefined) return [];
  const all = (files: readonly string[]): string =>
    files.map((file) => folderInWords(file)).join(", ");
  const places = [
    ...(left.prompts + left.unclearPrompts > 0
      ? [`lines you typed, in ${all([left.promptFile])}`]
      : []),
    ...(left.turns + left.unclearTurns > 0
      ? [
          `records of past turns, in ${all([...new Set([...left.turnFiles, ...left.unclearFiles])])}`,
        ]
      : []),
    ...(left.drafts.length > 0 ? [`what you typed and did not send, in ${all(left.drafts)}`] : []),
    ...(left.unread.length > 0 || left.unreadPrompts !== undefined
      ? [
          `maybe more in ${all([...left.unread.map(({ file }) => file), ...(left.unreadPrompts === undefined ? [] : [left.promptFile])])}, which cannot be read`,
        ]
      : []),
    ...(left.servers.length > 0
      ? [`maybe copies on ${left.servers.map(sanitizeExternalTerminalText).join(", ")}`]
      : []),
  ];
  return places.length === 0 ? [] : [`Still there: ${places.join("; ")}.`];
}

export function savedChatGone(gone: {
  readonly name: string;
  /** As the list counts them: those of the person. */
  readonly messages: number;
  /** Its tasks, which went with it. */
  readonly tasks: readonly ChatSessionBackgroundTaskRecord[];
  readonly isNoted: boolean;
  /** What could not be removed beside the messages. */
  readonly leftBehind: readonly string[];
  readonly memory: ForgottenChat | undefined;
  readonly wordsLeft: ChatWordsLeft | undefined;
}): string {
  return lines([
    `Deleted ${quoted(gone.name)}, ${gone.messages} message${gone.messages === 1 ? "" : "s"}. Files it made stay.`,
    ...(gone.memory === undefined ? [] : savedChatMemoryLines(gone.memory)),
    ...(gone.isNoted
      ? []
      : [
          "The disk is full, so another window that has this chat open does not learn of it. Close it there.",
        ]),
    ...gone.leftBehind,
    ...workOfItsTasks(gone.tasks),
    ...wordsLeftLine(gone.wordsLeft),
  ]);
}
