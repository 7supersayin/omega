/**
 * undo-plan.ts: the question before /undo, for both chats: what it is about to take back of which message, in one line. It
 * changes nothing. One file of the last message needs no question: /undo does it and says so, and /redo is the way back.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { regExpReplace } from "../own-fields.js";
import { commandsOfReply, filesLeftAs, type ChatEditHistory } from "./edit-history-recorder.js";
import { listUndoFiles, named, previewUndo, type EditStep, type UndoFileItem } from "./edit-history-step.js";
import {
  isReadOnlyShellPiece,
  shellWords,
  splitEnvPrefix,
  splitShellPieces,
  unwrapSubshell,
} from "./tui/red-green-shell.js";
import { isTestCommandPiece } from "./tui/red-green-invocation.js";
import type { ChatEditReply } from "./types.js";
import { extractShellWrittenPaths } from "./verify-tree.js";

export interface UndoPlan {
  /** `Take back 6 files of your last message: 4 changed, 1 new, 1 deleted?` */
  readonly question: string;
  /** What stays as it is, and why. */
  readonly notes: readonly string[];
  /** Newer messages ran commands, and what those did stays: a note says it, and Enter alone takes nothing back. */
  readonly passesOver?: true;
  readonly asks: boolean;
  /** Yes takes something back. Without it only `anyway` does. */
  readonly takes: boolean;
  /** The second answer, for files that changed since the message: `also a.txt (a copy is kept)`. */
  readonly anyway: string | undefined;
  /** Per-file breakdown for inspecting diffs and selectively undoing one file at a time. */
  readonly files?: readonly UndoFileItem[] | undefined;
}

const KINDS = ["changed", "new", "deleted", "moved"] as const;

interface PlanOptions {
  readonly workspaceRoot: string;
  /** The newest message of the person, also when it changed no file. */
  readonly lastMessage: ChatEditReply | undefined;
  /** The messages that the person was not told of yet, oldest first (passed-messages.ts). */
  readonly replies: readonly ChatEditReply[];
  /** Files the chat saw a command write, of a message and of all behind it. Without it the lines of the commands are read. */
  readonly byCommands?: (reply: ChatEditReply | undefined) => readonly string[];
}

export function planUndo(
  history: Pick<ChatEditHistory, "undoStack">,
  options: PlanOptions,
): UndoPlan | undefined {
  const step = previewUndo(history, options.workspaceRoot);
  if (step === undefined) return undefined;
  const { reply, kinds, written, removed, left } = step;
  const count = KINDS.reduce((sum, kind) => sum + kinds[kind], 0);
  const changedSince = left.filter(({ force }) => force);
  const since = changedSince.map(({ at }) => at);
  const areGone = changedSince.every(({ gone }) => gone);
  const isOne = since.length === 1;
  const happened = areGone ? (isOne ? "was deleted" : "were deleted") : "changed";
  if (count === 0 && since.length === 0) return undefined;
  const isEarlier =
    reply !== options.lastMessage &&
    !(reply?.command === true && (reply.nth ?? 0) > (options.lastMessage?.nth ?? 0));
  const whose = reply === options.lastMessage ? "your last message" : nameOfReply(reply);
  const passed = notesOnPassed(reply, options);
  const files = listUndoFiles(history, options.workspaceRoot);
  const what = KINDS.filter((kind) => kinds[kind] > 0);
  const question =
    count === 0
      ? `${named(since)} ${happened} since ${whose}, so /undo leaves ${isOne ? "it" : "them"} alone. Take back anyway?`
      : count === 1
        ? takeBack(what[0]!, [...written, ...removed][0]!, whose)
        : `Take back ${count} files of ${whose}: ${what.map((kind) => `${kinds[kind]} ${kind}`).join(", ")}?`;
  return {
    question: onOneLine(question),
    notes: [
      ...(count > 1 ? [named([...written, ...removed])] : []),
      ...passed,
      ...(count > 0 && since.length > 0
        ? [
            `${named(since)} ${happened} since and ${isOne ? "stays" : "stay"} ${areGone ? "deleted" : isOne ? "as it is" : "as they are"}`,
          ]
        : []),
      ...left.filter(({ force }) => !force).map(({ paths, why }) => `${named(paths)}: ${why}`),
      ...notesOnCommands(step, options.byCommands?.(reply)),
    ].map(onOneLine),
    ...(passed.length > 0 ? { passesOver: true } : {}),
    asks: count !== 1 || since.length > 0 || isEarlier || passed.length > 0,
    takes: count > 0,
    anyway:
      since.length === 0
        ? undefined
        : onOneLine(
            `${count > 0 ? `also ${named(since)}` : "yes"}${changedSince.some(({ gone }) => !gone) ? " (a copy is kept)" : ""}`,
          ),
    ...(files.length > 0 ? { files } : {}),
  };
}

/** One file, in the words of what happened to it. */
function takeBack(kind: (typeof KINDS)[number], name: string, whose: string): string {
  if (kind === "deleted") return `Bring back ${name}, which ${whose} deleted?`;
  if (kind === "new") return `Remove ${name}, which ${whose} made?`;
  return `Take back the ${kind === "moved" ? "move of" : "change in"} ${name} from ${whose}?`;
}

/** A file name can hold a line break, or what moves the cursor: on the screen it stays on its line. */
export const onOneLine = (text: string): string =>
  regExpReplace(text, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ");

/** Did the files, or what the question says about them, change while it was open? */
export const isSameUndoPlan = (one: UndoPlan, other: UndoPlan | undefined): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

export const UNDO_PLAN_CHANGED =
  "The files changed while the question was open, so nothing was taken back. Send /undo again to see how it is now.";
export const UNDO_LEFT = "Nothing was taken back.";
/** The same when the person began a message in place of an answer. */
export const UNDO_LEFT_FOR_MESSAGE = `${UNDO_LEFT} What you type is your next message, and Enter sends it.`;

/** What /undo leaves of the commands of a message: the files the chat saw them write, and all else they did. */
export function notesOnCommands(
  step: Pick<EditStep, "reply">,
  files: readonly string[] = commandsOfReply(step.reply).flatMap(extractShellWrittenPaths),
): readonly string[] {
  return notesOnLines(commandsOfReply(step.reply), files);
}

/**
 * What the commands of messages behind `reply` did. All in one row, because two messages can have the same words, and named after the
 * newest of them.
 */
export function notesOnPassed(
  reply: ChatEditReply | undefined,
  { replies, lastMessage, byCommands }: Omit<PlanOptions, "workspaceRoot">,
): readonly string[] {
  const filesOf = byCommands === undefined ? extractShellWrittenPaths : () => [];
  const didSomething = (lines: readonly string[]): boolean =>
    namesOfCommands(lines).length > 0 || lines.flatMap(filesOf).length > 0;
  const passed = replies.filter(
    (one) => (one.nth ?? 0) > (reply?.nth ?? 0) && didSomething(commandsOfReply(one)),
  );
  const newest = passed.at(-1);
  if (newest === undefined) return [];
  const before = passed.length > 1 ? ` and ${passed.length - 1} before it` : "";
  const lines = passed.flatMap(commandsOfReply);
  return notesOnLines(lines, lines.flatMap(filesOf)).map(
    (note) => `${nameOfPassed(newest, lastMessage)}${before}: ${note}`,
  );
}

/** `your last message`, or `your message "book the train"` when a later one has begun since. */
export function nameOfPassed(reply: ChatEditReply, lastMessage: ChatEditReply | undefined): string {
  if (reply === lastMessage) return "your last message";
  const name = shortNameOf(reply);
  return name.startsWith('"') ? `your message ${name}` : "a later message";
}

/** Whether all that the commands of a message did is said with the files that the chat saw them write. */
export const isSaidWithFiles = (reply: ChatEditReply): boolean =>
  namesOfCommands(
    commandsOfReply(reply).filter((line) => extractShellWrittenPaths(line).length === 0),
  ).length === 0;

function notesOnLines(lines: readonly string[], files: readonly string[]): readonly string[] {
  const seen = [...new Set(files)];
  const did = namesOfCommands(lines);
  return [
    ...(seen.length === 0
      ? []
      : [
          `not taken back: ${named(seen)}, changed by a command (/rewind --files shows them and asks)`,
        ]),
    ...(did.length === 0 ? [] : [`what ${named(did)} did stays`]),
  ];
}

/** What these lines ran, each once, without what only looks or tests. */
export function namesOfCommands(lines: readonly string[]): readonly string[] {
  const names = lines.flatMap((line) =>
    splitShellPieces(unwrapSubshell(line)).flatMap(({ text }) => {
      const { outer, inner } = withoutSubstitutions(text);
      return [...namesOfCommands(inner), nameOfCommand(outer)];
    }),
  );
  const known = new Set(names.filter((name) => name !== undefined));
  // Behind the others, however many there are.
  return known.delete(UNNAMED) ? [...known, UNNAMED] : [...known];
}

/** A program whose name is not plain enough to be written down, or stands in a variable. */
const UNNAMED = "a command";
/** What the shell puts in the place of `$(rm a)`: no words that can be known. */
const PUT_IN = "$_";

/** `echo $(rm a)` runs two commands. Only in the first row, where no text of a here-document stands; in '...' they are words. */
function withoutSubstitutions(text: string): { readonly outer: string; readonly inner: string[] } {
  const inner: string[] = [];
  const [first = "", ...rows] = text.split("\n");
  let outer = first;
  for (let depth = 0, before = ""; depth < 5 && outer !== before; depth += 1) {
    before = outer;
    outer = regExpReplace(
      outer,
      /'[^']*'|\$\(([^()]*)\)|`([^`]*)`/gu,
      (all, one?: string, other?: string) => {
        const line = one ?? other;
        if (line === undefined) return all.replaceAll("$(", "(").replaceAll("`", "");
        inner.push(line);
        return PUT_IN;
      },
    );
  }
  return { outer: [outer, ...rows].join("\n"), inner };
}

/** The program and its first word, never the whole line, which can hold a secret. Undefined when it only looks or tests. */
function nameOfCommand(text: string): string | undefined {
  // `do mv "$f" old/` is a piece of a loop, and `(mv a b` of a line in brackets.
  const own = regExpReplace(text, /^(?:(?:do|then|else|elif|if|\{|!)\s+|\((?!\()\s*)+/u, "");
  const { rest } = splitEnvPrefix(own);
  const words = shellWords(rest);
  const [program = "", first = ""] = words;
  if (rest === "" || NO_PROGRAM.test(rest)) return undefined;
  if (isReadOnlyShellPiece(words.join(" "), isTestCommandPiece) || ONLY_SHOWS.test(rest))
    return undefined;
  if (/^curl\s/u.test(rest) && !CURL_SENDS_OR_KEEPS.test(rest)) return undefined;
  if (!/^[\w./~@+-]+$/u.test(program)) return UNNAMED;
  return /^[a-z][a-z:-]*$/u.test(first) && !TAKES_FILES.test(path.posix.basename(program))
    ? `${program} ${first}`
    : program;
}

/** Words of the shell, a comment, a test, a sum, and what is left of a line in brackets. */
const NO_PROGRAM =
  /^(?:#|\[|\(\(|[)}]|;)|^(?:mkdir|cd|then|do|done|fi|else|for|while|until|if|case|esac|select|function|export|unset|break|continue)(?![\w./-])/u;
/** Processes, containers, and what GitHub says. */
const ONLY_SHOWS =
  /^(?:ps|pgrep|lsof|free|uptime|id|hostname)(?=\s|$)|^docker (?:compose )?(?:ps|logs|images|inspect|version|info)(?=\s|$)|^gh (?:pr|issue|run|repo|release|workflow) (?:view|list|status|diff|checks)(?=\s|$)/u;
/** Without these it asks for a page and prints it. */
const CURL_SENDS_OR_KEEPS =
  /\s(?:-[a-zA-Z]*[XdoOFTK]|--(?:request|data|json|form|upload-file|output|remote-name|config))/u;

/** The first word behind these is a file, not what they do. */
const TAKES_FILES =
  /^(?:chmod|chown|cp|install|ln|mv|patch|rm|rsync|sed|tar|tee|touch|truncate|unzip|zip)$/u;

const ASKED_SHOWN = 40;
function nameOfReply(reply: ChatEditReply | undefined): string {
  const name = shortNameOf(reply);
  return name.startsWith('"') ? `your earlier message ${name}` : name;
}

function shortNameOf(reply: ChatEditReply | undefined): string {
  const asked = regExpReplace(onOneLine(reply?.asked ?? ""), /\s+/gu, " ").trim();
  if (reply?.command === true) return asked.startsWith("/") ? asked.split(" ")[0]! : "a command";
  if (asked === "") return "an earlier message";
  const letters = [...asked];
  const shown = letters.slice(0, ASKED_SHOWN).join("").trimEnd();
  return `"${shown}${letters.length > ASKED_SHOWN ? "…" : ""}"`;
}

/** `as before "add tax to the total"`, or `as before this message`: how a message left all these files. */
export function howFilesAreLeft(
  history: ChatEditHistory,
  workspaceRoot: string,
  files: readonly string[],
): string | undefined {
  const left = filesLeftAs(history, workspaceRoot, files);
  if (left === undefined) return undefined;
  return `as before ${left === "same" ? "this message" : shortNameOf(left.before)}`;
}

/**
 * The row under an answer in the line chat, where the full-screen chat has its own: `changed add.js`, or `add.js is as before "add tax"`. It
 * is read from the files, so it is true also when the answer says "undone" and is wrong. Undefined when no file was changed.
 */
export function changedFilesRow(
  history: ChatEditHistory,
  workspaceRoot: string,
  files: readonly string[],
): string | undefined {
  if (files.length === 0) return undefined;
  const list = (names: readonly string[], last: string): string =>
    names.length > 3
      ? `${names.length} files`
      : names
          .map(onOneLine)
          .join(", ")
          .replace(/, (?=[^,]*$)/u, last);
  const how = howFilesAreLeft(history, workspaceRoot, files);
  if (how !== undefined)
    return `${list(files, " and ")} ${files.length === 1 ? "is" : "are"} ${how}`;
  const isThere = (name: string): boolean => existsSync(path.resolve(workspaceRoot, name));
  const there = files.filter(isThere);
  const gone = files.filter((name) => !isThere(name));
  return [
    ...(there.length > 0 ? [`changed ${list(there, ", ")}`] : []),
    ...(gone.length > 0 ? [`deleted ${list(gone, ", ")}`] : []),
  ].join(", ");
}
