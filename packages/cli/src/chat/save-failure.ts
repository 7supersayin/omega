/**
 * Why a chat save failed, in words a person can act on: the cause, the system's error code and the path it names.
 *
 * The result holds a local path, so it is printed only where the operator reads it (the terminal, or stderr of a script).
 * It never goes into an `Error` message, which can reach a crash report.
 */
import path from "node:path";
import { ownField } from "../own-fields.js";
import {
  replaceControlCharsWithSpaces,
  sanitizeExternalTerminalText,
} from "./terminal-text-sanitizer.js";

const CAUSE_BY_CODE: ReadonlyMap<string, string> = new Map([
  ["EACCES", "permission denied"],
  ["EPERM", "permission denied"],
  ["EROFS", "read-only file system"],
  ["ENOSPC", "no space left on the disk"],
  ["EDQUOT", "disk quota reached"],
  ["ENOTDIR", "a file is in the way of the folder"],
  ["EBUSY", "another program has the file open"],
]);

/** What a person can do about each cause; a cause without an entry leaves only another place. */
const REPAIR_BY_CODE: ReadonlyMap<string, string> = new Map([
  ["EACCES", "Allow writing there"],
  ["EPERM", "Allow writing there"],
  ["ENOSPC", "Make room on that disk"],
  ["EDQUOT", "Make room there"],
  ["ENOTDIR", "Move that file away"],
]);

/** The record of a chat is not in its folder any more: another window deleted it, or `omega memory erase` took it. */
export const RECORD_REMOVED = "its saved record was deleted";

const printed = (text: string): string =>
  replaceControlCharsWithSpaces(sanitizeExternalTerminalText(text));

/** The system's code and the path of an error, or of its message when only that is left (`EACCES: permission denied, mkdir '/work/.omega'`). */
function systemError(error: unknown): { readonly code?: string; readonly file?: string } {
  if (typeof error === "string") {
    const match = /\b(E[A-Z]{3,}): [^\n']*(?:'([^'\n]+)')?/u.exec(error);
    return {
      ...(match?.[1] !== undefined ? { code: match[1] } : {}),
      ...(match?.[2] !== undefined ? { file: match[2] } : {}),
    };
  }
  if (error === null || typeof error !== "object") return {};
  const code = ownField(error as { code?: unknown }, "code");
  const file = ownField(error as { path?: unknown }, "path");
  return {
    ...(typeof code === "string" && /^E[A-Z]{3,}$/u.test(code) ? { code } : {}),
    ...(typeof file === "string" && file.length > 0 ? { file } : {}),
  };
}

/** A lock file has a new name each time and says nothing to a person; its folder is what cannot be written. */
function folderOfLock(file: string): string {
  return /\.lock(?:\.[\w.-]+)?$/u.test(path.basename(file)) ? path.dirname(file) : file;
}

/** The chat store refuses a folder that is a link which may have come with the project; its message names the folder and both ways out. */
function linkedFolder(error: unknown): string | undefined {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /\bchat (?:session store )?((?:folder|file) .+?) is a symbolic link/u.exec(text)?.[1];
}

/**
 * `permission denied (EACCES) at /work/.omega`, or `write failed` when the error names no system code. `folder` is named
 * when the error has a code and no path: a full disk is reported without one.
 */
export function saveFailureReason(error: unknown, folder?: string): string {
  const linked = linkedFolder(error);
  if (linked !== undefined)
    return `the chat ${printed(linked)} is a symbolic link that may have come with this project`;
  if (error instanceof Error && error.message.startsWith("Durable run not found"))
    return RECORD_REMOVED;
  const { code, file = folder } = systemError(error);
  if (error instanceof Error && /\block\b/iu.test(error.message) && !REPAIR_BY_CODE.has(code ?? ""))
    return "another Omega process holds the saved chats";
  if (code === undefined) return "write failed";
  const where = file === undefined ? "" : ` at ${printed(folderOfLock(file))}`;
  return `${CAUSE_BY_CODE.get(code) ?? "write failed"} (${code})${where}`;
}

/** The same causes as a person says them: no code of the system, and no path of Omega's own folder. */
const IN_PLAIN_WORDS: ReadonlyMap<string, string> = new Map([
  ["EACCES", "Omega may not write into its folder here"],
  ["EPERM", "Omega may not write into its folder here"],
  ["EROFS", "nothing can be written on this disk"],
  ["ENOSPC", "the disk is full"],
  ["EDQUOT", "your share of the disk is used up"],
  ["ENOTDIR", "a file is in the way"],
  ["EBUSY", "another program has the file open"],
]);

/** `the disk is full`: the reason for the screen, where the way out stands in a list (session-saves.ts). */
export function plainSaveFailure(error: unknown): string {
  if (linkedFolder(error) !== undefined)
    return "its folder is a link that may have come with this project";
  if (error instanceof Error && error.message.startsWith("Durable run not found"))
    return "it was deleted";
  const { code } = systemError(error);
  if (error instanceof Error && /\block\b/iu.test(error.message) && !REPAIR_BY_CODE.has(code ?? ""))
    return "another Omega is writing";
  return IN_PLAIN_WORDS.get(code ?? "") ?? "writing it failed";
}

/** What helps against that cause, as the start of a sentence; undefined when only another place does. */
export function saveFailureRepair(error: unknown): string | undefined {
  if (linkedFolder(error) !== undefined)
    return "Remove the link, or trust the folder with `omega permissions trust-directory trusted`";
  return REPAIR_BY_CODE.get(systemError(error).code ?? "");
}

/** Whether the disk itself is the cause, so that a second file on it helps nobody. */
export const isDiskFull = (error: unknown): boolean =>
  ["ENOSPC", "EDQUOT"].includes(systemError(error).code ?? "");
