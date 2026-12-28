/**
 * What a tool call is about, for its row and for the list of steps (tool-format.ts has the names of the tools and what one argument
 * says). It is cut here for the first time, from the call itself, so its secrets are masked here, before the cut. That needs
 * `@omega/core`, which the first screen of a chat does not load: nothing that this screen draws may import this file.
 */
import { shortEndWithoutSecrets, shortWithoutSecrets } from "../shown-secrets.js";
import { asString, cap, salientToolDetail } from "./tool-format.js";

/** The last folders and the name of a path, as many as fit: `…/notes/todo.txt`. */
function endOfPath(file: string, max: number): string {
  const one = file.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const end = shortEndWithoutSecrets(one, max - 1);
  return `…${end.slice(Math.max(0, end.search(/[\\/]/)))}`;
}

/**
 * Tool-call-aware detail for the live card header. `find_files` and `glob` need both the
 * pattern and search root to distinguish calls such as `{name:"*.ts", path:"."}` and
 * `{name:"*.tsx", path:"."}`; the generic priority intentionally picks only one field.
 *
 * Keep this exception local to those two tools. Every other tool retains
 * `salientToolDetail`'s established command/query/url/pattern/path priority. Find-shaped
 * calls also never fall back to a raw JSON object in the terminal.
 *
 * It is cut here for the first time, from the call itself: so its secrets are masked here, before the cut.
 */
export function salientToolCallDetail(toolName: string, args: unknown, max = 60): string {
  const normalizedName = toolName.trim().toLowerCase();
  if (normalizedName === "file_write" || normalizedName === "edit_file") {
    // The row says which file was changed, so a long path gives up its beginning and not the name.
    const file =
      typeof args === "object" && args !== null
        ? asString((args as Record<string, unknown>).path)
        : undefined;
    if (file !== undefined) return endOfPath(file, max);
  }
  return shortWithoutSecrets(wholeCallDetail(normalizedName, args), max);
}

function wholeCallDetail(normalizedName: string, args: unknown): string {
  const max = Number.MAX_SAFE_INTEGER;
  if (normalizedName !== "find_files" && normalizedName !== "glob") {
    return salientToolDetail(args, max);
  }

  let findArgs = args;
  if (typeof args === "string") {
    try {
      findArgs = JSON.parse(args) as unknown;
    } catch {
      // A non-JSON string is already a human-readable glob.
      return cap(args, max);
    }
  }
  if (typeof findArgs !== "object" || findArgs === null || Array.isArray(findArgs)) return "";

  const obj = findArgs as Record<string, unknown>;
  const pattern = asString(obj.name) ?? asString(obj.pattern) ?? asString(obj.glob);
  const root = asString(obj.path) ?? asString(obj.root);
  if (pattern !== undefined && root !== undefined) return cap(`${pattern} in ${root}`, max);
  return cap(pattern ?? root ?? "", max);
}

/**
 * A delegated member's objective as its card target: the first non-empty line, capped. The objective
 * is the member's whole prompt (parent task context, planning notes, capability lists); measured in
 * the real TUI, a failed member card printed all of it as the card title.
 */
export function memberObjectiveDetail(objective: string, max = 80): string {
  const first = objective.split("\n").find((line) => line.trim().length > 0) ?? "";
  return shortWithoutSecrets(cap(first, Number.MAX_SAFE_INTEGER), max);
}
