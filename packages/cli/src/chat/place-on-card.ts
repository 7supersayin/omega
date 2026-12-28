/**
 * Which place a card names for a command. What Omega finds in the words of a line can be text: `<\/h1>` in a check that runs
 * with `node <<'JS'` looks like the path `/h1`. The question stays, and a real place outside is always named: only where a
 * path is no place on this computer, and stands in the text of a program or in a tag of it alone, the card leaves it out.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { realPlace } from "./looking-commands.js";

const INTERPRETER = String.raw`(?:node|bun|deno|python[\d.]*|ruby|perl|php)`;
const QUOTED = String.raw`(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*')`;
const RUNS_THEM = "[$`]\\(|`";
/** `node -e "…"`: the text of a program as an argument. */
const PROGRAM = new RegExp(
  String.raw`(^|[;&|\n]\s*)(${INTERPRETER}(?:\s+-[\w-]+(?:=\S+)?)*\s+-{1,2}(?:e|c|p|pe|r|eval|print)[\s=]+)(${QUOTED})`,
  "gu",
);
/** `node <<'JS'` and the lines to `JS`. The program is the command right in front, and nothing gets what it prints. */
const PROGRAM_BELOW = new RegExp(
  String.raw`(^|[;&\n]\s*)(${INTERPRETER}(?:\s+-[\w-]*(?:=\S+)?)*\s*<<-?\s*(["'])(\w+)\3[ \t]*\n)([\s\S]*?\n)?[ \t]*\4(?=\n|$)`,
  "gu",
);
/** Who hands a text to a shell, or to another computer, can mean each path in it. */
const HANDS_ON =
  /\b(?:(?:ba|z|da|k|fi|c|tc)?sh|eval|source|ssh|su|sudo|docker|podman|kubectl|xargs|watch|parallel|env)\b/u;

/** A `/` that no other sign of a path stands beside. */
const LONE_SLASH = /(?<![\w./~*?$\])}<\\-])\/(?![\w./~*?$[({\\-])/gu;
/** `7 / 10`: a number is divided, and nothing goes into a file behind it. */
const DIVIDES = /^\s+\d+(?:\.\d+)?(?![\d.]*[<>&|])/u;
/** Whether everything in quotes has ended there. An apostrophe in a comment counts as open: then the place is named. */
const isOutsideQuotes = (text: string): boolean =>
  ['"', "'", "`"].every((quote) => (text.split(quote).length - 1) % 2 === 0);

/** The texts of the programs in a line, and what stands beside them. */
function programsIn(command: string): {
  readonly programs: readonly string[];
  readonly beside: string;
} {
  const programs: string[] = [];
  const beside = command
    .replace(PROGRAM_BELOW, (_all, before: string, start: string, _quote, _word, text = "") => {
      programs.push(text);
      return `${before}${start}`;
    })
    .replace(PROGRAM, (all: string, before: string, start: string, text: string) => {
      if (text.startsWith('"') && new RegExp(RUNS_THEM, "u").test(text)) return all;
      programs.push(text.slice(1, -1));
      return `${before}${start}`;
    });
  return { programs, beside };
}

/** Whether the line itself names the top of the disk, and not only the text of a program in it. */
export const namesTheTop = (command: string): boolean =>
  HANDS_ON.test(command) || programsIn(command).beside.match(LONE_SLASH) !== null;

/** Whether each lone `/` of the line divides two numbers in the text of a program. */
function onlyDivides(command: string): boolean {
  const { programs, beside } = programsIn(command);
  if (beside.match(LONE_SLASH) !== null) return false;
  let divisions = 0;
  for (const text of programs)
    for (const { index } of text.matchAll(LONE_SLASH)) {
      const isDivision =
        /[\w)\]]\s+$/u.test(text.slice(0, index)) &&
        DIVIDES.test(text.slice(index + 1)) &&
        isOutsideQuotes(text.slice(0, index));
      if (!isDivision) return false;
      divisions += 1;
    }
  return divisions > 0;
}

/** Whether `place` is in `command` only text of a program, and no place on this computer. When in doubt it is one. */
export function isTextOfProgram(command: string, place: string): boolean {
  if (place === "/") return !HANDS_ON.test(command) && onlyDivides(command);
  if (!/^\/[^/]/u.test(place) || !command.includes(place) || HANDS_ON.test(command)) return false;
  const besidePrograms = command
    .replace(PROGRAM_BELOW, "$1$2")
    .replace(PROGRAM, (all: string, before: string, start: string, text: string) =>
      text.startsWith('"') && new RegExp(RUNS_THEM, "u").test(text) ? all : `${before}${start}`,
    );
  if (besidePrograms.includes(place) || existsSync(place)) return false;
  // `</h1>` and `<\/h1>`. Every other path of a program can be one that it is about to make, with all the folders on the way:
  // it is left out only when nothing of it is there.
  const parts = command.split(place);
  const isTag =
    /^\/[a-z][\w-]*$/iu.test(place) &&
    parts.every(
      (part, at) =>
        (at === parts.length - 1 || /<\\?$/u.test(part)) && (at === 0 || part.startsWith(">")),
    );
  return isTag || !existsSync(`/${place.split("/")[1]}`);
}

/** Whether a command runs in the open folder itself, which the first line of the card names. */
export const isOpenFolder = (root: string | undefined, cwd: string): boolean =>
  root !== undefined && realPlace(path.resolve(root, cwd)) === realPlace(path.resolve(root));
