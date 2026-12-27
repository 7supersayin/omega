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
  const worked = new Set(turn.results.filter(wentThrough).map(({ id }) => id));
  const named = turn.calls
    .filter(({ id }) => id !== undefined && worked.has(id))
    .flatMap((call) => {
      const given = ownField(call, "arguments");
      return hasFields(given) ? NAMES_A_FILE.map((key) => ownField(given, key) as unknown) : [];
    })
    .flatMap((text) => (typeof text === "string" ? text.split(AROUND_A_PATH) : []))
    .concat(check.written)
    .map(slashed);
  const open = check.unchecked.filter((file) => {
    if (nonEmptyRegularFile(file)) return false;
    const asNamed = slashed(path.relative(workspaceRoot, file));
    // Named is not enough: a command also names a file that it looked for in vain, or removed.
    return !named.some((one) => {
      const place = path.resolve(workspaceRoot, one.replace(/^~(?=\/|$)/u, homedir()));
      const inside = path.relative(workspaceRoot, place);
      if (inside.startsWith("..") || path.isAbsolute(inside)) return false;
      return (
        (`/${slashed(place)}`.endsWith(`/${asNamed}`) && nonEmptyRegularFile(place)) ||
        nonEmptyRegularFile(path.join(place, asNamed))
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
