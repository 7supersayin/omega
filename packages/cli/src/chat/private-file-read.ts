/**
 * private-file-read.ts: a file of the open folder that can hold secrets is read by its name only after a yes of the person.
 *
 * Its rows go to the model, and from there to the company that runs it. Searches leave such files out (left-out-names.ts), and the
 * sandbox opens `.env` at the top to nobody. This is about the others: `config/.env.production`, `credentials.json`, a key. Only what
 * shows their text is meant. Writing one, copying one, and a program that takes its settings from one go on without a word.
 */
import path from "node:path";
import { ownField, regExpTest } from "../own-fields.js";
import { UNTIL_CLOSED } from "./kept-families.js";
import {
  exists,
  holdsSecrets,
  isFolder,
  isTemplate,
  namesOfPattern,
  type OpenFolder,
  placeIn,
  realPlace,
} from "./looking-commands.js";
import { type PlainCommand, type PlainWord, readPlainCommandLine } from "./plain-command-line.js";
import type { CardYes } from "./types.js";
import { followCd } from "./yes-kinds.js";

/** Why a call comes to the gate, and the factor on its card. */
export const NAMES_PRIVATE_FILE = "names_private_file";

/** Closed by the sandbox itself, or no file with a secret of the person's: nothing to ask about. */
const NOT_ASKED =
  /^\.env$|^secrets\/|(?:^|\/)(?:\.git|\.omega|\.ssh)(?:\/|$)|(?:^|\/)\.env\.test(?:\.[^/]*)?$|\.pub$/iu;

/** Whether a file at this place of the open folder is read only after a yes. */
export const isAskedAbout = (place: string): boolean =>
  holdsSecrets(place) && !regExpTest(NOT_ASKED, place) && !isTemplate(path.posix.basename(place));

/** Omega's own tools that give the text of the file they name. */
const READS_PATH: ReadonlySet<string> = new Set([
  ...["file_read", "extract_pdf", "extract_spreadsheet", "view_image", "grep", "file_search"],
]);

/** The path that a call of Omega's own tools reads. */
function pathOf(tool: string, args: unknown): string | undefined {
  const isView =
    tool === "str_replace_based_edit_tool" && ownField(args as object, "command") === "view";
  if (!isView && !READS_PATH.has(tool)) return undefined;
  const given = ownField(args as object, "path");
  return typeof given === "string" && given !== "" ? given : undefined;
}

/** Whether a call has to come to the gate: by the name alone, because only the gate knows in which copy of the folder it reads. */
export const readsPrivateFile = (tool: string, args: unknown): boolean => {
  const given = pathOf(tool, args);
  return (
    given !== undefined &&
    isAskedAbout(path.posix.normalize(given.replaceAll("\\", "/")).replace(/^(?:\.\/)+/u, ""))
  );
};

/** The files that a call reads and a person has to allow, by their place in the open folder. */
export function privateFilesOfCall(
  folder: OpenFolder,
  tool: string,
  args: unknown,
): readonly string[] {
  const given = pathOf(tool, args);
  return given === undefined ? [] : asked(folder, path.resolve(folder.root, given));
}

function asked(folder: OpenFolder, file: string): readonly string[] {
  if (!exists(file)) return [];
  // By the name that was given and by the file behind a link.
  return [file, realPlace(file)]
    .flatMap((one) => {
      const place = one === undefined ? undefined : placeIn(folder.root, one);
      const named = place?.split(path.sep).join("/");
      return named !== undefined && isAskedAbout(named) ? [named] : [];
    })
    .slice(0, 1);
}

/** Programs that print the text of the files they name. */
const PRINTS: ReadonlySet<string> = new Set(
  (
    "cat tac nl head tail less more bat batcat sed awk gawk mawk jq yq sort uniq cut paste column fold rev grep egrep fgrep zgrep rg " +
    "strings base64 base32 xxd od hexdump diff"
  ).split(" "),
);
/** The first word that is no option is what they look for or do, not a file. */
const FIRST_IS_NO_FILE: ReadonlySet<string> = new Set(
  "grep egrep fgrep zgrep rg sed awk gawk mawk jq yq".split(" "),
);
const IN_PLACE = /^(?:-i|--in-place)/u;
const GIVES_THE_FIRST = /^(?:-e|-f|--regexp|--file|--expression)/u;

/** The files whose text a line prints and a person has to allow. Empty for a line that Omega does not read to its end. */
export function privateFilesOfLine(folder: OpenFolder, line: string, cwd = "."): readonly string[] {
  let dir: string | undefined = realPlace(path.resolve(folder.root, cwd));
  const found = new Set<string>();
  for (const command of readPlainCommandLine(line) ?? []) {
    if (dir === undefined) break;
    if (command.words[0].text === "cd") {
      dir = followCd(folder, command, dir);
      continue;
    }
    // Its output goes into a file, not to the model.
    if (command.output !== undefined) continue;
    for (const file of filesOf(command, dir)) for (const one of asked(folder, file)) found.add(one);
  }
  return [...found];
}

function filesOf({ words }: PlainCommand, dir: string): readonly string[] {
  const [program, ...rest] = words;
  const name = path.posix.basename(program.text);
  if (name === "git") return filesOfGit(rest, dir);
  if (!PRINTS.has(name)) return [];
  const options = rest.filter(({ text }) => text.startsWith("-"));
  if (name === "sed" && options.some(({ text }) => regExpTest(IN_PLACE, text))) return [];
  const named = rest.filter(({ text }) => !text.startsWith("-"));
  const isGiven = options.some(({ text }) => regExpTest(GIVES_THE_FIRST, text));
  const files = FIRST_IS_NO_FILE.has(name) && !isGiven ? named.slice(1) : named;
  return files.flatMap((word) => placesOf(word, dir)).filter((file) => !isFolder(file));
}

const placesOf = ({ text, pattern }: PlainWord, dir: string): readonly string[] =>
  (pattern ? (namesOfPattern(dir, text) ?? []) : [text]).map((one) => path.resolve(dir, one));

/** `git show HEAD:config/.env.production`. */
function filesOfGit(rest: readonly PlainWord[], dir: string): readonly string[] {
  if (!["show", "cat-file"].includes(rest[0]?.text ?? "")) return [];
  return rest.slice(1).flatMap(({ text }) => {
    const at = text.startsWith("-") ? -1 : text.indexOf(":");
    return at < 0 || at === text.length - 1 ? [] : [path.resolve(dir, text.slice(at + 1))];
  });
}

/** What the yes for the chat is kept by: the file, so that another way to read it does not ask again. */
export const privateFileKey = (place: string): string => `reads private file ${place}`;

/** What the card says. */
export function privateFileCard(files: readonly string[]): CardYes {
  const [first] = files;
  const names = files.length === 1 ? first! : `${first!} and ${files.length - 1} more`;
  return {
    because: `${names} can hold secrets`,
    again: `don't ask again about ${files.length === 1 ? "this file" : "these files"} ${UNTIL_CLOSED}`,
    brief: files.length === 1 ? "this file" : "these files",
    note: "What stands in it goes to the model.",
  };
}
