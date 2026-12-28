/** A push that replaces or deletes commits on the other side: Omega asks before each one, also where it asks about little else. */
import type { LocalSandbox, ToolApprovalRequest } from "@omega/core";
import { regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
import { commandsStartedByCall } from "./tool-rule-commands.js";
import { commandLineFromArgs, stringField } from "./utils.js";

const GIT = /(?:^|[\\/])git(?:\.exe)?$/iu;
/** Options of git itself whose value is the next word. */
const TAKES_THE_NEXT =
  /^(?:-[cC]|--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source))$/u;
/** `--force` and its kin, `--delete`, `--mirror`, `--prune`, as short as git takes them, and `+main` or `:main`. */
const REPLACES = /^(?:--(?:for|de|m|pru)|-[a-z\d]*[fd]|[+:])/iu;

/** Whether `words` are such a push. */
export function replacesByPush(words: readonly string[]): boolean {
  if (!regExpTest(GIT, words[0] ?? "")) return false;
  let at = 1;
  while (words[at]?.startsWith("-") === true) at += regExpTest(TAKES_THE_NEXT, words[at]!) ? 2 : 1;
  return words[at] === "push" && words.slice(at + 1).some((word) => regExpTest(REPLACES, word));
}

const PUSH = /push/iu;
/** `push` with one of `-+:$` behind it, or with a `$` in front of it: the first `push` and the first `$` decide, whatever follows. */
export function mayReplace(line: string): boolean {
  const push = regExpExec(PUSH, line)?.index;
  if (push === undefined) return false;
  const variable = line.indexOf("$");
  return (
    regExpTest(/[-+:$]/u, line.slice(push + 4)) ||
    (variable >= 0 && regExpTest(PUSH, line.slice(variable + 1)))
  );
}

const PUSH_IN_ROW = /\bpush(?=\s)/iu;
const PUSH_AT_END = /\bpush$/iu;
const FIRST_WORD = /^(?:-[a-z\d-]*|[+:])/iu;
const REPLACES_THERE = /\s(?:-[a-z\d-]*[fdm]|[+:])/iu;
/** `push`, and behind it in its row, or as the first word of the next one, an option or a place that replaces. */
export function looksReplacing(line: string): boolean {
  const rows = line.split("\n");
  const holds = (text: string, next = ""): boolean =>
    regExpTest(REPLACES_THERE, `${text}\n${regExpExec(FIRST_WORD, next)?.[0] ?? ""}`);
  return rows.some((row, at) => {
    if (row.length < "push".length) return false;
    const push = regExpExec(PUSH_IN_ROW, row);
    return (
      (push !== null && holds(row.slice(push.index + 4), rows[at + 1])) ||
      (at + 1 < rows.length && regExpTest(PUSH_AT_END, row) && holds(`\n${rows[at + 1]}`, rows[at + 2]))
    );
  });
}

/** Whether the line of `request` starts such a push, wherever it stands in the line. */
export async function startsReplacingPush(
  request: ToolApprovalRequest,
  sandbox: Partial<Pick<LocalSandbox, "environmentOf">>,
  root?: string,
): Promise<boolean> {
  const written = `${commandLineFromArgs(request.arguments)}\n${stringField(request.arguments, "stdin") ?? ""}`;
  const line = regExpReplace(written, /\\\n|['"\\]/gu, "");
  // Most lines hold no such word and are not read a second time.
  if (!mayReplace(line)) return false;
  const { commands, unread } = await commandsStartedByCall(request, sandbox, root);
  return (
    commands.some((command) => replacesByPush(command.split(/\s+/u))) ||
    // A part of the line was not read: then it counts by its look.
    (unread && looksReplacing(line))
  );
}
