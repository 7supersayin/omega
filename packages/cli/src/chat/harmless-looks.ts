/**
 * Read-only version and non-secret environment checks (`ssh -V`, `curl --version`, `wget --version`,
 * `printenv HOME`, `echo $SHELL`, `npx --no-install tsc --version`) for confined `omega-chat` in a
 * trusted folder. Only these exact forms are replaced before risk classification; everything else in
 * the line (redirects, pipes, chained commands) is rated unchanged.
 */
import { accessSync, constants } from "node:fs";
import path from "node:path";
import { regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
import { openFolder, placeIn, realPlace } from "./looking-commands.js";
import { type PlainCommand, type PlainWord, readPlainCommandLine } from "./plain-command-line.js";

/** Non-secret standard environment variables commonly checked during setup and debugging. */
const NAMES = "HOME|LANG|LOGNAME|NODE_ENV|PATH|PWD|SHELL|TERM|USER";
const OPEN_NAME = new RegExp(`^(?:${NAMES})$`, "u");
const VARIABLE = new RegExp(`\\$(?:\\{(?:${NAMES})\\}|(?:${NAMES})(?!\\w))`, "gu");
const SAYS_ITS_VERSION: ReadonlyMap<string, RegExp> = new Map([
  ["ssh", /^-V$/u],
  ["curl", /^(?:-V|--version)$/u],
  ["wget", /^(?:-V|--version)$/u],
]);

/** Returns the command with these harmless checks neutralised, or `undefined` when none match. */
export function withoutHarmlessLooks(
  line: string,
  root: string | undefined,
  cwd = ".",
): string | undefined {
  if (!regExpTest(/\$|\b(?:ssh|curl|wget|printenv|npx)\b/u, line) || line.includes("\\"))
    return undefined;
  const spots: readonly (readonly [number, number])[] = [...line.matchAll(VARIABLE)].map(
    ({ index, 0: text }) => [index, text.length] as const,
  );
  const plain = regExpReplace(line, VARIABLE, (text: string) => "x".repeat(text.length));
  const commands = readPlainCommandLine(plain);
  if (commands === undefined) return undefined;
  const hasMoved = commands.some(({ words }) => words[0].text === "cd");
  let rest = plain;
  let found = 0;
  let known = 0;
  for (const command of commands) {
    const { words, variables, output } = command;
    const start = words[0].start;
    const end = words.at(-1)!.end;
    const insideSpots = spots.filter(([at]) => at >= start && at < end && !isIn(at, output));
    known += insideSpots.length;
    if (insideSpots.length > 0) {
      if (words[0].text !== "echo" || words[0].quoted || variables.length > 0) return undefined;
      for (const [at, length] of insideSpots) {
        const arg = words.slice(1).find((word) => at >= word.start && at < word.end);
        if (arg === undefined || !isBareVariableWord(line, arg, at, length)) return undefined;
      }
      found += 1;
    }
    if (variables.length > 0 || !isHarmless(command, hasMoved ? undefined : root, cwd)) continue;
    found += 1;
    rest = `${rest.slice(0, start)}${"true".padEnd(end - start)}${rest.slice(end)}`;
  }
  return found > 0 && known === spots.length ? rest : undefined;
}

const isIn = (at: number, word: PlainCommand["output"]): boolean =>
  word !== undefined && at >= word.start && at < word.end;

/** Accepts only a bare `$NAME`/`${NAME}` or `"$NAME"`/`"${NAME}"` word — never `$VAR/...` or `$VAR*`. */
function isBareVariableWord(line: string, word: PlainWord, at: number, length: number): boolean {
  if (word.pattern) return false;
  if (!word.quoted) return at === word.start && at + length === word.end;
  return (
    line[word.start] === '"' &&
    line[word.end - 1] === '"' &&
    at === word.start + 1 &&
    at + length === word.end - 1
  );
}

function isHarmless({ words }: PlainCommand, root: string | undefined, cwd: string): boolean {
  if (words.some(({ pattern, quoted }) => pattern || quoted)) return false;
  const [program, ...rest] = words.map(({ text }) => text);
  if (program === "printenv") return rest.length === 1 && regExpTest(OPEN_NAME, rest[0]!);
  if (program === "npx") return saysVersionOfProject(rest.join(" "), root, cwd);
  const option = SAYS_ITS_VERSION.get(program!);
  return option !== undefined && rest.length === 1 && regExpTest(option, rest[0]!);
}

/** `npx --no-install tsc --version` where the binary already exists inside `node_modules/.bin`. */
function saysVersionOfProject(words: string, root: string | undefined, cwd: string): boolean {
  const name = regExpExec(/^(?:--no-install|--no) ([a-z][\w-]*) (?:--version|-v|-V)$/u, words)?.[1];
  const folder = name === undefined || root === undefined ? undefined : openFolder(root);
  if (name === undefined || folder === undefined) return false;
  const at = path.resolve(folder.root, cwd);
  const file = path.join(at, "node_modules", ".bin", name);
  const real = realPlace(file);
  if (real === undefined || placeIn(folder.root, real) === undefined) return false;
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
