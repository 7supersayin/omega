/**
 * files-read.ts: which files are others now than when Omega read them in this chat. A model answers from what stands in the conversation,
 * and does not see that a file has changed since. So the message of the person gets a row that names such files (recalled-facts.ts).
 * Only time and size are compared, and only in the open folder. What Omega itself writes counts as read. Nothing is kept on the disk.
 */
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { landsInWorkspace } from "./edit-undo-copy.js";
import { placeElsewhere } from "./other-computer.js";
import { changedFilesRow } from "./recalled-facts.js";

interface Look {
  readonly size: number;
  readonly changedAt: number;
}

/** The newest ones that are looked at with a message, and for how long at most. */
const MOST_FILES = 200;
const MOST_MS = 15;

/** Undefined when there is no file, or when it lies on another computer. */
export function lookAt(file: string): Look | undefined {
  if (placeElsewhere(file) !== undefined) return undefined;
  try {
    const now = statSync(file);
    return now.isFile() ? { size: now.size, changedAt: now.mtimeMs } : undefined;
  } catch {
    return undefined;
  }
}

export class FilesRead {
  /** By their real path, the one that was read last at the end. */
  private readonly looks = new Map<string, Look>();

  /** The model knows what stands in `file` as it was at this look. A file that is gone is forgotten. */
  note(file: string, look = lookAt(file)): void {
    this.looks.delete(file);
    if (look !== undefined) this.looks.set(file, look);
    if (this.looks.size > MOST_FILES) this.looks.delete(this.looks.keys().next().value!);
  }

  forget(file: string): void {
    this.looks.delete(file);
  }

  isAsRead(file: string): boolean {
    const look = this.looks.get(file);
    return look !== undefined && isSame(look, lookAt(file));
  }

  copy(): FilesRead {
    const other = new FilesRead();
    for (const [file, look] of this.looks) other.looks.set(file, look);
    return other;
  }

  /** The row before a message, or "" when every file is as it was read. */
  changedRow(workspaceRoot: string): string {
    const end = performance.now() + MOST_MS;
    const names: string[] = [];
    for (const [file, look] of [...this.looks].reverse()) {
      if (performance.now() > end) break;
      if (isSame(look, lookAt(file)) || placeElsewhere(file) !== undefined) continue;
      if (landsInWorkspace(workspaceRoot, file)) names.push(nameIn(workspaceRoot, file));
    }
    return names.length === 0 ? "" : changedFilesRow(names);
  }
}

/** The records of so many chats are kept for a window. */
const MOST_CHATS = 20;

/** What a chat has read stays with that chat, also when several are opened in a window one after the other. */
export class FilesReadInWindow {
  /** By the ids of the chats, the one that was open last at the end. */
  private readonly chats = new Map<string, FilesRead>();
  /** The chat of the message that runs. */
  private asking: string | undefined;

  /** `openChat`: the id of the chat that is open now. */
  constructor(private readonly openChat: () => string) {}

  /** A message of the open chat begins. When it is the first one there, the model has read nothing yet. */
  messageBegins(isFirst: boolean): FilesRead {
    this.asking = this.openChat();
    if (isFirst) this.chats.delete(this.asking);
    return this.of(this.asking);
  }

  /**
   * For a tool, before it runs; `chat` is the one that its run names. A turn can go on after another chat was opened: its tools note in
   * the record of its own chat. A run that names another chat than the message has none, and neither has a deleted chat.
   */
  ofRun(chat: string): FilesRead | undefined {
    return chat === this.asking ? this.of(chat) : undefined;
  }

  /** The open chat is a branch of `chat`: the same earlier messages are in it. */
  branchedFrom(chat: string): void {
    const files = this.chats.get(chat);
    if (files !== undefined) this.chats.set(this.openChat(), files.copy());
  }

  /** The chat was deleted. */
  forget(chat: string): void {
    this.chats.delete(chat);
    if (chat === this.asking) this.asking = undefined;
  }

  private of(chat: string): FilesRead {
    const files = this.chats.get(chat) ?? new FilesRead();
    this.chats.delete(chat);
    this.chats.set(chat, files);
    if (this.chats.size > MOST_CHATS) this.chats.delete(this.chats.keys().next().value!);
    return files;
  }
}

const isSame = (one: Look, other: Look | undefined): boolean =>
  one.size === other?.size && one.changedAt === other.changedAt;

/** As the chat names it, with one kind of slash on every system. */
const nameIn = (workspaceRoot: string, file: string): string =>
  path.relative(realpathSync.native(workspaceRoot), file).split(path.sep).join("/");
