import { homedir } from "node:os";
import path from "node:path";
import type { ToolResult } from "@omega/core";
import { printableNames } from "../../consent-text.js";
import { ownField } from "../../own-fields.js";
import {
  nonEmptyRegularFile,
  type ChatCompletionFileCheck,
} from "../completion-contract-surface.js";

/** Where a call names the files it works on. */
const NAMES_A_FILE = [
  "command",
  "commandLine",
  "path",
  "filePath",
  "file",
  "targetPath",
  "destination",
];
/** The chat waits meanwhile, and a script in a command can have thousands of words. Behind these limits the warning stays. */
const MOST_LOOKS = 200;
const MOST_WORDS = 500;
const LONGEST_TEXT = 20_000;
/** What stands around a path in a command. */
const AROUND_A_PATH = /[\s'"`=:;,()<>|&]+/u;

/**
 * What the chat says of the files that an answer names. A name that Omega could not look up is often the short form of a
 * file it has just worked on (`src/price.js` after `cd shop`): then there is nothing to report. The names that are left
 * stand as the answer has them, because nobody knows the folder they lie in.
 */
export function fileCheckLines(
  check: ChatCompletionFileCheck,
  workspaceRoot: string,
  turn: {
    readonly calls: readonly { readonly id?: string; readonly arguments?: unknown }[];
    readonly results: readonly ToolResult[];
  },
): readonly string[] {
  const lines = check.notice?.split("\n") ?? [];
  if (check.unchecked.length === 0) return lines;
  const written = check.written.map(slashed);
  const words = wordsOf(turn);
  let looks = MOST_LOOKS;
  const isThere = (file: string): boolean => looks > 0 && (looks--, nonEmptyRegularFile(file));
  const open = check.unchecked.filter((file) => {
    const asNamed = slashed(path.relative(workspaceRoot, file));
    if (written.some((one) => one.endsWith(`/${asNamed}`)) || nonEmptyRegularFile(file))
      return false;
    // Named is not enough: a command also names a file that it looked for in vain, or removed.
    return !words.some((one) => {
      if (looks === 0) return false;
      const place = path.resolve(workspaceRoot, one.replace(/^~(?=\/|$)/u, homedir()));
      const inside = path.relative(workspaceRoot, place);
      if (inside.startsWith("..") || path.isAbsolute(inside)) return false;
      return (
        (`/${slashed(place)}`.endsWith(`/${asNamed}`) && isThere(place)) ||
        isThere(path.join(place, asNamed))
      );
    });
  });
  // The notice ends with the names that could not be looked up.
  return [
    ...lines.slice(0, -1),
    ...(open.length === 0
      ? []
      : [
          `File check could not complete: ${printableNames(open.map((file) => path.relative(workspaceRoot, file)))}`,
        ]),
  ];
}

/** The words of the calls that went through, each once and those of the newest call first: what was just worked on counts most. */
function wordsOf({ calls, results }: Parameters<typeof fileCheckLines>[2]): readonly string[] {
  const worked = new Set(results.filter(wentThrough).map(({ id }) => id));
  const words = new Set<string>();
  for (const call of [...calls].reverse()) {
    if (call.id === undefined || !worked.has(call.id)) continue;
    const given = ownField(call, "arguments");
    if (!hasFields(given)) continue;
    for (const key of NAMES_A_FILE) {
      const text = ownField(given, key) as unknown;
      if (typeof text !== "string") continue;
      for (const word of withoutHereText(text.slice(0, LONGEST_TEXT)).split(AROUND_A_PATH)) {
        if (word !== "") words.add(slashed(word));
        if (words.size >= MOST_WORDS) return [...words];
      }
    }
  }
  return [...words];
}

/** Behind `<<EOF` stands what is written, and not the names of files: it is left out from the next line on. */
function withoutHereText(command: string): string {
  const here = /<<-?\s*['"\\]?\w/u.exec(command);
  const end = here === null ? -1 : command.indexOf("\n", here.index);
  return end === -1 ? command : command.slice(0, end);
}

const slashed = (file: string): string => file.replaceAll("\\", "/");

const hasFields = (value: unknown): value is object => value !== null && typeof value === "object";

function wentThrough(result: ToolResult): boolean {
  if (!result.ok) return false;
  const { content } = result;
  if (content === null || typeof content !== "object") return true;
  if (ownField(content, "ok") === false) return false;
  const exitCode = ownField(content, "exitCode");
  return typeof exitCode !== "number" || exitCode === 0;
}
