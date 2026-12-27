/**
 * insert-as-edit.ts: a call that inserts lines at a place in a file runs as an ordinary edit.
 *
 * The text editor that Claude models know has a command `insert`, with the number of a line. No tool of Omega works by line numbers, so such
 * a call was refused, and the model then wrote the whole file anew or took the shell. Here the call becomes what `edit_file` can do: the lines
 * at that place, with the new ones between them. The question, the record of /undo and the tool see an edit like any other.
 *
 * Only for a file that Omega has read or written in this chat and that has not changed since: then the number is the one the model saw, and
 * the lines beside it are no news to it. Every other one is refused, as before, and now with words that say what to do instead. A helper has a
 * conversation of its own, and nobody notes what it read (files-seen.ts), so its call is always refused.
 */
import {
  builtInToolIdentity,
  type JsonObject,
  type RuntimeMiddleware,
  type ToolCall,
  type ToolDefinition,
} from "@omega/core";
import { ownField } from "../own-fields.js";
import { fileOf, readNow } from "./edit-history-recorder.js";
import { landsInWorkspace } from "./edit-undo-copy.js";
import { filesSeenIn } from "./files-seen.js";
import { asksAsLane } from "./lane-approval-origin.js";
import { insideBackgroundLane } from "./reduced-run-stop.js";
import type { ChatEditDelta } from "./types.js";
import { textAndBytes } from "./utils.js";

/** With more text around the place the edit would cost more than it saves. */
const LONGEST_ANCHOR = 4_000;
const FIELDS = ["command", "insert_line", "insert_text", "path"];

interface Insert {
  readonly path: string;
  /** The new lines stand behind this one; 0 is the beginning of the file. */
  readonly line: number;
  readonly text: string;
}

function insertOf(args: unknown): Insert | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const given = args as JsonObject;
  if (Object.keys(given).sort().join() !== FIELDS.join() || ownField(given, "command") !== "insert")
    return undefined;
  const [path, line, text] = [
    ownField(given, "path"),
    ownField(given, "insert_line"),
    ownField(given, "insert_text"),
  ];
  return typeof path === "string" &&
    path !== "" &&
    typeof text === "string" &&
    text !== "" &&
    typeof line === "number" &&
    Number.isSafeInteger(line) &&
    line >= 0
    ? { path, line, text }
    : undefined;
}

/**
 * The words of an edit that puts `text` behind line `line` of `file`: whole lines around the place, as few as stand there only once.
 * Undefined where there is no such place.
 */
export function editForInsert(
  file: string,
  line: number,
  text: string,
): { readonly oldString: string; readonly newString: string } | undefined {
  // The mark in front of some files is no part of their first line, and an edit keeps it.
  const whole = file.replace(/^\uFEFF/u, "");
  // An edit takes line feeds for a file with the line ends of Windows; a file with both, or with old ones, is left alone.
  const plain = whole.replaceAll("\r\n", "\n");
  if (plain.includes("\r") || (plain !== whole && /(?<!\r)\n/u.test(whole))) return undefined;
  const lines = plain.split("\n");
  const last = lines.at(-1) === "" ? lines.length - 1 : lines.length;
  if (last === 0 || line > last) return undefined;
  const added = text.replaceAll("\r\n", "\n").replace(/\n$/u, "").split("\n");
  let [from, until] = line === 0 ? [0, 1] : [line - 1, line];
  for (;;) {
    const oldString = lines.slice(from, until).join("\n");
    if (oldString.length > LONGEST_ANCHOR) return undefined;
    if (oldString !== "" && plain.indexOf(oldString) === plain.lastIndexOf(oldString))
      return {
        oldString,
        newString: [...lines.slice(from, line), ...added, ...lines.slice(line, until)].join("\n"),
      };
    if (from === 0 && until === last) return undefined;
    // Upwards first: what stands above a place says more often which one it is.
    if (from > 0) from -= 1;
    if (until < last) until += 1;
  }
}

const OTHER_WAY = "use str_replace with the lines above the place as old_str.";
/** For the model, with the way that always works. At most 200 characters, and no value of the call: the runtime takes no other. */
const REFUSED = {
  behind: `Nothing was inserted: another call came before this one, so the line number can be old. Read the file again, or ${OTHER_WAY}`,
  unread: `Nothing was inserted: read the file first, as it is now, or ${OTHER_WAY}`,
  helper:
    "Nothing was inserted: here only str_replace works. Give the lines above the place as old_str.",
  noFile: "Nothing was inserted: this works only for a text file in the open folder.",
  noPlace: `Nothing was inserted: that line is not there, or it cannot be told from others. Instead, ${OTHER_WAY}`,
} as const;

/** Tools of Omega's own that change nothing: a line number that was right before them is right behind them. */
const ONLY_READS = new Set(["file_read", "file_list", "grep", "find_files"]);
/** And those that change the one file that they name. */
const CHANGES_ONE = new Set(["edit_file", "file_write"]);
/** So many runs at once are remembered: the chat's and its small helpers'. */
const MOST_RUNS = 32;
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? ownField(value, key) : undefined;

export function insertAsEditMiddleware(options: {
  readonly tools: readonly Pick<ToolDefinition, "name" | "annotations">[];
  readonly workspaceRoot: string;
  readonly undoStack: readonly ChatEditDelta[];
}): RuntimeMiddleware {
  const own = new Set(
    options.tools
      .filter((tool) => builtInToolIdentity(ownField(tool, "annotations")) === tool.name)
      .map((tool) => tool.name),
  );
  /** The last answer of each run: a small helper of Omega's can answer while the calls of the chat are on their way. */
  const answers = new Map<string, readonly ToolCall[]>();
  const isHelper = (): boolean => insideBackgroundLane() || asksAsLane();
  /** The arguments of the edit, or why there is none. */
  const editFor = (
    { path, line, text: added }: Insert,
    call: ToolCall,
    runId: string,
  ): JsonObject | string => {
    if (isHelper()) return REFUSED.helper;
    const file = placeOf(path);
    const answer = answers.get(runId) ?? [];
    const at = answer.findIndex(({ id }) => id === call.id);
    if (at < 0 || answer.slice(0, at).some((one) => mayMoveLines(one, file))) return REFUSED.behind;
    const now = landsInWorkspace(options.workspaceRoot, file) ? readNow(file) : undefined;
    if (now?.kind !== "file") return REFUSED.noFile;
    const { text, bytes } = textAndBytes(now.bytes);
    if (bytes !== undefined) return REFUSED.noFile;
    if (!filesSeenIn(options.undoStack).knows(file, text)) return REFUSED.unread;
    const edit = editForInsert(text, line, added);
    return edit === undefined ? REFUSED.noPlace : { path, ...edit };
  };
  const placeOf = (path: string): string =>
    fileOf(options.workspaceRoot, { path, before: null, after: null });
  /** Whether a call can have changed `file`. One that changes another file by its name has not, and a command can have done anything. */
  const mayMoveLines = (call: ToolCall, file: string): boolean => {
    if (!own.has(call.name)) return true;
    if (ONLY_READS.has(call.name)) return false;
    const path = CHANGES_ONE.has(call.name)
      ? field(ownField(call, "arguments"), "path")
      : undefined;
    return typeof path !== "string" || path === "" || placeOf(path) === file;
  };
  const insertIn = (call: ToolCall): Insert | undefined =>
    call.name === "edit_file" && own.has("edit_file")
      ? insertOf(ownField(call, "arguments"))
      : undefined;
  return {
    name: "insert-as-edit",
    editsArguments: (call) => insertIn(call) !== undefined,
    afterModel({ toolCalls }, { runId }) {
      if (isHelper()) return undefined;
      answers.delete(runId);
      answers.set(runId, toolCalls ?? []);
      if (answers.size > MOST_RUNS) answers.delete(answers.keys().next().value!);
      return undefined;
    },
    beforeTool(call, { runId }) {
      const insert = insertIn(call);
      if (insert === undefined) return undefined;
      const edit = editFor(insert, call, runId);
      return typeof edit === "string" ? { limit: "refuse", message: edit } : { arguments: edit };
    },
  };
}
