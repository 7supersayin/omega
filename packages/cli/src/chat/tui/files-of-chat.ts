/**
 * Which files this chat talks about, for the search behind `@`: a file that Omega has just made or changed is most often the one
 * that is meant. The names come out of Omega's answers and out of what its steps were called with, a command as well: a chart that
 * a command drew is named nowhere else. They are words of a model, so a name alone says nothing. It counts when a file stands there
 * inside the project and is newer than the chat; the search looks (project-files.ts).
 */
import path from "node:path";
import type { JsonValue, Message } from "@omega/core";

export interface NamesOfChat {
  /** Paths below the folder of the project, with `/`, the newest last. Of a command every word: a folder has no sign of its own. */
  readonly names: () => ReadonlySet<string>;
  /** Whether a step changed a part of the file: then it was there before. */
  readonly isEdited: (name: string) => boolean;
  /** Since when the chat runs, in milliseconds. */
  readonly since: () => number;
}

/** Of a longer chat the newest are kept. */
const MOST_NAMES = 10_000;
/** So much of one answer or one command is read. */
const READ_OF_ONE = 50_000;
/** Of a chat that is opened again so many of its last messages are read. */
const READ_OF_OPENED = 1_000;
const LONGEST_NAME = 1_000;
/** The clock of a disk can be behind, and some disks count in steps of two seconds. */
const DISK_CLOCK_MS = 2_000;
/** What a step writes is no name, and it is long. */
const CONTENT =
  /^(?:content|contents|text|body|prompt|message|(?:old|new)_?(?:string|text|str|content))$/iu;
const PART_OF_A_FILE = /^(?:old_?(?:string|text|str|content)|edits|patch|diff)$/iu;
/** Between two names. Quotes, brackets and what a shell reads by itself end one too. */
const BETWEEN = /[\s"'`()[\]{}<>|;,=*?$&]+/u;
const IN_SIGNS =
  /"([^"\n]{1,1000})"|'([^'\n]{1,1000})'|`([^`\n]{1,1000})`|\]\(([^)\n]{1,1000})\)/gu;
const LINE = /(?::\d{1,7}(?::\d{1,7})?(?:-\d{1,7})?|#L\d{1,7}(?:-L?\d{1,7})?)$/u;

export interface ChatNames extends NamesOfChat {
  /** A step of Omega as the chat keeps it. Gives the message back. */
  readonly note: (message: Message) => Message;
  /** A saved chat was opened again: it runs since then. */
  readonly openedAgain: (createdAt: string) => void;
}

/** `messages`: the chat as it is now. It grows at its end; /new and an older chat begin again. */
export function namesOfChat(
  root: string,
  messages: () => readonly Message[],
  opened = Date.now(),
): ChatNames {
  const folder = path.resolve(root);
  let had = new Set<string>();
  let edited = new Set<string>();
  let first: Message | undefined;
  let last: Message | undefined;
  let count = 0;
  let begun = opened;

  const take = (word: string, isCommand: boolean): string | undefined => {
    const name = nameBelow(folder, word);
    if (name === undefined || (!isCommand && !/[./]/u.test(name))) return undefined;
    had.delete(name);
    had.add(name);
    if (had.size > MOST_NAMES) had.delete(had.values().next().value!);
    return name;
  };
  const read = (text: string, isCommand: boolean): void => {
    const some = text.slice(0, READ_OF_ONE);
    for (const word of some.split(BETWEEN)) if (word !== "") take(word, isCommand);
    // A name with blanks in it stands in quotes, as code or behind a link.
    for (const [, ...signs] of some.matchAll(IN_SIGNS)) {
      const word = signs.find((one) => one !== undefined);
      if (word !== undefined && /\s/u.test(word)) take(word, false);
    }
  };
  const readValue = (key: string, value: JsonValue | undefined, depth: number): void => {
    if (typeof value === "string") {
      // A path can have blanks in it, a command always has.
      if (/\s/u.test(value) && /path|file/iu.test(key)) take(value, false);
      else read(value, true);
    } else if (Array.isArray(value) && depth < 4) {
      for (const one of value) readValue(key, one, depth + 1);
    } else if (typeof value === "object" && value !== null && depth < 4) {
      for (const [below, one] of Object.entries(value))
        if (!CONTENT.test(below)) readValue(below, one as JsonValue, depth + 1);
    }
  };
  const runsSince = (createdAt: string | undefined): void => {
    const at = Date.parse(createdAt ?? "");
    if (at < begun) begun = at;
  };
  /** The answers since the last time. */
  const readNew = (): void => {
    const all = messages();
    if (first !== undefined && (all[0] === undefined || !isSameRow(first, all[0]))) {
      // Another chat in the same window.
      had = new Set();
      edited = new Set();
      begun = opened;
      count = 0;
    }
    // Messages that were taken back, or a row that was written anew: the chat does that with the one it is answering.
    if (all.length < count || (count > 0 && all[count - 1] !== last)) count = 0;
    first = all[0];
    runsSince(first?.createdAt);
    for (const message of all.slice(Math.max(count, all.length - READ_OF_OPENED)))
      if (message.role === "assistant") read(textOf(message), false);
    count = all.length;
    last = all[count - 1];
  };

  return {
    note(message) {
      readNew(); // the step can be the first one of another chat
      for (const { arguments: given } of message.toolCalls ?? []) {
        if (typeof given !== "object" || given === null) continue; // a model can call a step with nothing
        readValue("", given, 0);
        if (!Object.keys(given).some((key) => PART_OF_A_FILE.test(key))) continue;
        for (const [key, value] of Object.entries(given)) {
          if (typeof value !== "string" || !/path|file/iu.test(key)) continue;
          const name = nameBelow(folder, value);
          if (name !== undefined) edited.add(name);
        }
      }
      return message;
    },
    openedAgain: runsSince,
    names() {
      readNew();
      return had;
    },
    isEdited: (name) => edited.has(name),
    since: () => begun - DISK_CLOCK_MS,
  };
}

const isSameRow = (a: Message, b: Message): boolean =>
  a === b ||
  (a.role === b.role &&
    (a.createdAt === undefined ? textOf(a) === textOf(b) : a.createdAt === b.createdAt));

const textOf = ({ content }: Message): string =>
  typeof content === "string"
    ? content
    : content
        .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
        .join("\n");

/** A word as a path below the folder. Undefined for one that leads out of it or cannot be a name. */
function nameBelow(folder: string, word: string): string | undefined {
  if (word.length > LONGEST_NAME || word.includes("://") || /^[-~]/u.test(word)) return undefined;
  let end = word.length;
  while (end > 0 && ".:!…".includes(word[end - 1]!)) end -= 1;
  let name = word.slice(0, end).replace(LINE, "");
  if (path.sep === "\\") name = name.replaceAll("\\", "/");
  if (path.isAbsolute(name)) name = path.relative(folder, name).replaceAll(path.sep, "/");
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  return parts.length === 0 || parts.includes("..") || path.isAbsolute(name)
    ? undefined
    : parts.join("/");
}

/** Whether the chat names a folder that the file is in. */
export function isInFolderOf(names: ReadonlySet<string>, file: string): boolean {
  for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1))
    if (names.has(file.slice(0, at))) return true;
  return false;
}

// ── why a file stands in the list ─────────────────────────────────────────────────────────────────────────────────────────

export const LEFT_OUT = "left out by git";

const endings = (names: string): readonly string[] => names.split(" ");
const KINDS: readonly (readonly [string, readonly string[]])[] = [
  ["picture", endings("png jpg jpeg gif webp bmp tif tiff heic svg")],
  ["page", endings("html htm")],
  ["table", endings("csv tsv xlsx xls ods")],
  ["document", endings("pdf docx doc odt pptx odp")],
];

/** What a person looks at is said by its kind. */
export function kindOfFile(name: string): string | undefined {
  const ending = path.extname(name).slice(1).toLowerCase();
  return KINDS.find(([, all]) => all.includes(ending))?.[0];
}

/** `picture, made 3 min ago` */
export function whyOfChat(name: string, isMade: boolean, at: number, now = Date.now()): string {
  const kind = kindOfFile(name);
  return `${kind === undefined ? "" : `${kind}, `}${isMade ? "made" : "changed"} ${timeAgo(now - at)}`;
}

function timeAgo(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}
