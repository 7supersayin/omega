/**
 * Follows read-only compound command lines that step into a project subfolder and back
 * (e.g. `cd src && cat app.js && cd ..`, `cd packages/app && cat ../../README.md`) so `..`
 * that stays strictly inside the open folder is not treated as leaving it.
 *
 * Only active for confined `omega-chat` lines where every command is parsed to its end,
 * read-only, non-secret, symlink-free on traversal, and never changes directory inside a pipeline.
 */
import path from "node:path";
import { regExpTest } from "../own-fields.js";
import { certainHomeSigns } from "./home-signs.js";
import { lookOf, openFolder, placeIn, realPlace } from "./looking-commands.js";
import { type PlainWord, readPlainCommandLine } from "./plain-command-line.js";
import { followCd } from "./yes-kinds.js";

/** `..` only at the start: behind a symlinked directory it would climb from the symlink target. */
const WAY_UP = /^\.\.(?:\/\.\.)*(?:\/(?!\.\.?(?:\/|$))[\w.@+-]+)*\/?$/u;
/** Any word containing a `..` path component. */
const HOLDS_A_WAY_UP = /(?:^|[^\w.])\.\.(?:$|[^\w.])/u;
/** Shell syntax we never follow here (`{`, backtick, backslash). */
const UNSAFE_SHELL = /[{`\\]/u;
/** Options that redirect a command's working directory (`git -C sub ...`). */
const STARTS_ELSEWHERE =
  /^(?:-[A-Za-z]*C|--(?:[\w-]*-)?(?:cwd|dir|directory|chdir|prefix|root|tree)(?:=|$))/u;

const NONE: ReadonlySet<string> = new Set();

/**
 * Returns the `..`-bearing tokens of `line` that provably stay inside `root` for a read-only line.
 * Returns an empty set on any ambiguity, symlink traversal, pipeline `cd`, secret path, or non-read-only command.
 */
export function waysThatStay(
  root: string | undefined,
  line: string,
  cwd = ".",
): ReadonlySet<string> {
  if (root === undefined || !line.includes("..") || !regExpTest(/\bcd\b/u, line)) return NONE;
  if (regExpTest(UNSAFE_SHELL, line)) return NONE;
  if ((process.env["CDPATH"] ?? "") !== "") return NONE;
  const baseFolder = openFolder(root);
  if (baseFolder === undefined) return NONE;
  const folder = { ...baseFolder, more: "signs" as const };
  const commands = readPlainCommandLine(line, certainHomeSigns());
  if (commands === undefined) return NONE;
  const start = path.resolve(folder.root, cwd);
  if (realPlace(start) !== start || placeIn(folder.root, start) === undefined) return NONE;

  const isInside = (place: string | undefined): boolean =>
    place !== undefined && placeIn(folder.root, place) !== undefined;
  const ways = new Set<string>();
  let dir = start;
  let before = ";";
  let runsForSure = true;
  let mayHaveStayed = false;
  for (const command of commands) {
    const { words, output, variables, endedBy, afterPipe } = command;
    const [program, ...rest] = words;
    if (output !== undefined || variables.length > 0 || before === "||") return NONE;
    const joined = before === "&&" || before === "|";
    if (!joined && mayHaveStayed) return NONE;
    if (!joined) runsForSure = true;
    before = endedBy;
    const isCd = program.text === "cd" && !program.quoted;
    if (!isCd) runsForSure = false;
    if (!regExpTest(/^[\w.-]+$/u, program.text)) return NONE;

    if (isCd) {
      // A `cd` inside a pipeline runs in a subshell and never moves the following command's directory.
      if (afterPipe || endedBy === "|") return NONE;
      if (rest.length !== 1) return NONE;
      const target = rest[0]!;
      if (target.pattern || target.text.startsWith("-")) return NONE;
      const next = followCd(folder, command, dir);
      if (next === undefined || next !== path.resolve(dir, target.text)) return NONE;
      if (regExpTest(HOLDS_A_WAY_UP, target.text)) {
        if (!regExpTest(WAY_UP, target.text) || realPlace(next) !== next) return NONE;
        ways.add(target.text);
      }
      if (!runsForSure && !joined) return NONE;
      if (!runsForSure) mayHaveStayed = true;
      dir = next;
      continue;
    }

    // Every non-cd command must itself be a verified read-only look with no secret paths or directory override.
    if (rest.some(({ text }) => regExpTest(STARTS_ELSEWHERE, text))) return NONE;
    if (
      (program.text === "grep" || program.text === "rg") &&
      rest.some(({ text }) => regExpTest(HOLDS_A_WAY_UP, text))
    )
      return NONE;
    const look = lookOf(folder, command, dir);
    if (!look.looks) return NONE;

    const staysWord = ({ text, pattern }: PlainWord): boolean => {
      if (pattern) return false;
      if (text.startsWith("-")) return !text.includes("/") && !text.includes("..");
      if (!regExpTest(HOLDS_A_WAY_UP, text)) return true;
      const place = path.resolve(dir, text);
      return regExpTest(WAY_UP, text) && realPlace(place) === place && isInside(place);
    };
    for (const word of rest) {
      if (!staysWord(word)) return NONE;
      if (regExpTest(HOLDS_A_WAY_UP, word.text)) ways.add(word.text);
    }
  }
  return ways;
}
