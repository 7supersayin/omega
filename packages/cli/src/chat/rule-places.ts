/**
 * "Never change a file in the folder prod" has to hold also when the model forgets it: a step that would change something in a place that a rule names
 * asks first, at every level, with No marked, and the card says which rule it is.
 *
 * What is seen here: the files that Omega's own tools and the tools of a server name; the files that a command line writes as far as it can be read; a
 * command that names something in the place, by a pattern too, and is not known to only read; and one that changes files and is given a folder with the
 * place in it, or searches below one; and one that is started in the place and may do more than look. What a program does there by itself is not.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  type Dirent,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import {
  approvalWriteTargets,
  lookupSpelling,
  shellWriteEffectsAreKnown,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
  type ToolCall,
  type ToolDefinition,
} from "@omega/core";
import { ownField } from "../own-fields.js";
import { resolveGitRoot } from "./directory-trust.js";
import { openFolder } from "./looking-commands.js";
import { placeElsewhere } from "./other-computer.js";
import type { ChatConfirmRequest } from "./types.js";
import { kindsOfLine } from "./yes-kinds.js";
import { regExpTest } from "../own-fields.js";

export interface PlaceRule {
  readonly words: string;
  /** The folders and files that the rule says not to change, as the person wrote them. */
  readonly places?: readonly string[];
}

/** The rules of this chat with a place, as they were read last. */
let inForce: readonly PlaceRule[] = [];
let folderOfChat: string | undefined;
export function holdPlaces(rules: readonly PlaceRule[], folder: string): void {
  folderOfChat = folder;
  forgetSeen();
  inForce = rules.filter(({ places }) => places !== undefined && places.length > 0);
}

/** How deep a list in a call, or a pattern in a pattern, is read. */
const DEEPEST = 4;
/** On the card for a rule with places, and behind one that was saved. It says no more than is true. */
export const asksBeforeChanges = (places: readonly string[]): string =>
  `Omega asks before a change ${places.length === 1 ? `in ${places[0]}` : "there"} that it can see coming; a script or program that it runs can still change files there.`;

const LONGEST_PLACE = 200;
/** The places out of the model's list that the rule itself names: nothing else is kept. */
export function placesNamed(words: string, given: unknown): readonly string[] {
  if (!Array.isArray(given)) return [];
  const said = words.toLowerCase();
  const names = given
    .filter((one): one is string => typeof one === "string")
    // `prod/**/*.yaml` counts by the folder in front of the pattern.
    .map((one) =>
      one
        .trim()
        .replace(/(?:^|[\\/])[^\\/]*[*?[{].*$/u, "")
        .replace(/[\\/]+$/u, ""),
    )
    .filter(
      (one) =>
        partsOf(one).length > 0 && one.length <= LONGEST_PLACE && said.includes(one.toLowerCase()),
    );
  return [...new Set(names)];
}

const partsOf = (text: string): readonly string[] =>
  text
    .normalize("NFC")
    .toLowerCase()
    .split(/[\\/]+/u)
    .filter((part) => part !== "" && part !== ".");

const atHome = (text: string, env: NodeJS.ProcessEnv = process.env): string => {
  const home = env["HOME"] ?? env["USERPROFILE"];
  return home !== undefined && /^~(?=$|[\\/])/u.test(text) ? path.join(home, text.slice(1)) : text;
};

/** Whether `file`, a whole path, is the place or stands in it. A name such as `prod` or `deploy/prod` means every folder and file of that name. */
export function isIn(file: string, place: string): boolean {
  const [target, wanted] = [partsOf(file), partsOf(atHome(place))];
  const from = path.isAbsolute(atHome(place)) ? 0 : target.length - wanted.length;
  for (let at = 0; at <= from; at += 1)
    if (wanted.every((part, nth) => target[at + nth] === part)) return true;
  return false;
}

/**
 * Where a place lies on another computer, by the words of the path and of the links on its way. Windows signs in there as soon as somebody asks about
 * it, and nobody has said yes yet. So such a place counts by its words, as if everything that they name were there.
 */
const elsewhere = (place: string): string | undefined => {
  if (process.platform !== "win32") return undefined; // there every path is on this computer
  if (performance.now() - seenAt > SEEN_MS) forgetSeen();
  if (seen.has(place)) return seen.get(place);
  const folder = path.dirname(place);
  const far = foldersHere.has(folder) && isNoLink(place) ? undefined : lookForPlace(place);
  if (far === undefined) foldersHere.add(folder);
  seen.set(place, far);
  return far;
};
function lookForPlace(place: string): string | undefined {
  const opened = folderOfChat === undefined ? [] : [folderOfChat];
  const isUnasked = lookupSpelling(place, opened) === undefined; // also a computer without a share, as in `\\?\UNC\server`
  return placeElsewhere(place, opened) ?? (isUnasked ? place : undefined);
}
function isNoLink(place: string): boolean {
  try {
    return lstatSync(place, { throwIfNoEntry: false })?.isSymbolicLink() !== true;
  } catch {
    return false;
  }
}
/** So long an answer counts, as in {@link placeElsewhere}: a pattern can stand for thousands of files in a few folders. */
const SEEN_MS = 100;
const seen = new Map<string, string | undefined>();
const foldersHere = new Set<string>();
let seenAt = 0;
function forgetSeen(): void {
  seen.clear();
  foldersHere.clear();
  seenAt = performance.now();
}

/** One on another computer counts by its words: nobody asks there. */
export const isThere = (place: string): boolean =>
  elsewhere(place) !== undefined || existsSync(place);
/** The same for `name` in a folder of this computer. Most folders have nothing of that name, and then one look is enough. */
const hasInside = (folder: string, name: string): boolean => {
  const [first = ""] = name.split(/[\\/]/u);
  try {
    if (lstatSync(path.join(folder, first), { throwIfNoEntry: false }) === undefined) return false;
  } catch {
    return false;
  }
  return isThere(path.join(folder, name));
};

const isFolder = (file: string): boolean => {
  if (elsewhere(file) !== undefined) return false;
  try {
    return statSync(file).isDirectory();
  } catch {
    return false;
  }
};

/** No path is longer; behind it nothing can be opened. */
const LONGEST_PATH = 4_096;
/** Up to here a line is read as it is. */
const SHORT_ENOUGH = 2_000;
/** How many folders are looked into below one that goes as a whole. */
const MOST_FOLDERS = 500;
/** Whether the place stands somewhere below `folder`: who deletes or moves that, changes the place too. */
export function holds(folder: string, place: string): boolean {
  const wanted = atHome(place);
  const isFar = elsewhere(folder) !== undefined;
  if (!isFar && !isFolder(folder)) return false;
  if (path.isAbsolute(wanted)) return isIn(wanted, folder);
  if (isFar) return false;
  if (isThere(path.join(folder, wanted))) return true;
  const open = [folder];
  for (let looked = 0; looked < MOST_FOLDERS && open.length > 0; looked += 1) {
    const at = open.shift()!;
    // Only folders that are no links come here, so they are on this computer too.
    for (const entry of namesHere(at)) {
      if (!entry.isDirectory() || entry.name === "node_modules" || entry.name === ".git") continue;
      const below = path.join(at, entry.name);
      if (isIn(below, place) || hasInside(below, wanted)) return true;
      open.push(below);
    }
  }
  return false;
}

/** The path as it is written, and where it really is when a link stands in it. */
function spellings(file: string): readonly string[] {
  const far = elsewhere(file);
  if (far !== undefined) return [file, far];
  const real = realPlace(file);
  return real === undefined || real === file ? [file] : [file, real];
}
function realPlace(file: string): string | undefined {
  const folder = path.dirname(file);
  if (look === undefined || folder === file) return realFromTheTop(file);
  // A pattern stands for many files of one folder: that one is asked once.
  let real = look.reals.get(folder);
  if (real === undefined) {
    real = existsSync(folder) ? (realFromTheTop(folder) ?? "") : "";
    look.reals.set(folder, real);
  }
  return real !== "" && isNoLink(file)
    ? path.join(real, path.basename(file))
    : realFromTheTop(file);
}
function realFromTheTop(file: string): string | undefined {
  // From the top, so a name as long as a line costs no more than what there is of it.
  let there = path.parse(file).root;
  const parts = file.slice(there.length).split(path.sep).filter(Boolean);
  let known = 0;
  for (; known < parts.length && existsSync(path.join(there, parts[known]!)); known += 1)
    there = path.join(there, parts[known]!);
  try {
    return path.join(realpathSync(there), ...parts.slice(known));
  } catch {
    return undefined;
  }
}

const FILE_FIELDS = new Set([
  "path",
  "paths",
  "file",
  "files",
  "filePath",
  "file_path",
  "filename",
  "from",
  "to",
  "source",
  "destination",
  "target",
  "targetPath",
  "oldPath",
  "newPath",
]);
const PATCH_FIELDS = new Set(["patch", "diff", "input"]);
/** The files that a patch changes, by its own headings. */
const filesOfPatch = (patch: string): readonly string[] =>
  [
    ...patch.matchAll(
      /^(?:\*\*\* (?:Add File|Update File|Delete File|Move to): |\+\+\+ (?:b\/)?|--- (?:a\/)?)([^\t\r\n]+)/gmu,
    ),
  ].map(([, file]) => file!.trim());
/** The files that the arguments of a tool name, also in a list of changes. */
function filesOf(value: unknown, isFile = false, depth = 0): readonly string[] {
  if (typeof value === "string") return isFile && value.trim() !== "" ? [value] : [];
  if (value === null || typeof value !== "object" || depth > DEEPEST) return [];
  if (Array.isArray(value)) return value.flatMap((one) => filesOf(one, isFile, depth + 1));
  return Object.entries(value).flatMap(([field, one]) =>
    typeof one === "string" && PATCH_FIELDS.has(field)
      ? filesOfPatch(one)
      : filesOf(one, FILE_FIELDS.has(field), depth + 1),
  );
}

/** `{dev,prod}/a.txt` is two files. */
function unfolded(word: string, depth = 0): readonly string[] {
  let before = 0;
  for (let end = word.indexOf("}"); end >= 0; end = word.indexOf("}", end + 1)) {
    const start = word.lastIndexOf("{", end);
    const inside = start < before ? "" : word.slice(start + 1, end);
    before = end + 1;
    if (!inside.includes(",")) continue;
    if (depth > DEEPEST) {
      leaveOut();
      return [word];
    }
    return inside
      .split(",")
      .flatMap((one) => unfolded(`${word.slice(0, start)}${one}${word.slice(end + 1)}`, depth + 1));
  }
  return [word];
}
/** `-v ./prod:/data`, `C:\\x` */
const holdsPlaces = (word: string): boolean => {
  const colon = word.indexOf(":");
  return (
    colon >= 0 &&
    (word.search(/[\\/]/u) < word.lastIndexOf(":")
      ? /[\\/]/u.test(word)
      : /[\\/]/u.test(word.slice(colon)))
  );
};
/** Each word of a command line that can be a path; what an option is given with `=` counts as well. */
const wordsOf = (line: string): readonly string[] =>
  line
    .split(/[\s'"`;|&()<>=]+/u)
    .flatMap((word) => (/\{[^{}]*,/u.test(word) ? unfolded(word) : word.split(",")))
    .flatMap((word) => (holdsPlaces(word) ? [word, ...word.split(":")] : [word]))
    .filter((word) => word !== "" && !word.startsWith("-"));

const IS_PATTERN = /[*?[]/u;
/** The longest name that a file can have. */
const LONGEST_NAME = 255;
type PatternSign = "*" | "?" | { readonly is: string } | { readonly oneOf: RegExp };
/** One part of a path with signs of a pattern in it. Reading a name takes no longer than the pattern times the name, whatever stands in it. */
function partPattern(part: string): Pick<RegExp, "test"> {
  const signs: PatternSign[] = [];
  let plain = 0;
  for (let at = 0; at < part.length && plain <= LONGEST_NAME; at += 1) {
    const sign = part[at]!;
    const end = sign === "[" ? part.slice(at + 2, at + 200).indexOf("]") : -1;
    if (sign === "*") {
      if (signs.at(-1) !== "*") signs.push("*");
      continue;
    }
    plain += 1;
    if (sign === "?") signs.push("?");
    else if (end < 0) signs.push({ is: sign.toLowerCase() });
    else {
      const set = part.slice(at + 1, at + 2 + end);
      const isNot = set.startsWith("!");
      signs.push(oneOf(isNot, isNot ? set.slice(1) : set));
      at += 2 + end;
    }
  }
  if (plain > LONGEST_NAME) return { test: () => false };
  return { test: (name) => fits(signs, name.toLowerCase()) };
}
function oneOf(isNot: boolean, set: string): PatternSign {
  try {
    return {
      oneOf: new RegExp(`^[${isNot ? "^" : ""}${set.replace(/[\\[\]]/gu, "\\$&")}]$`, "iu"),
    };
  } catch {
    return "?"; // not readable: every sign counts
  }
}
function fits(signs: readonly PatternSign[], name: string): boolean {
  let [at, sign, star, from] = [0, 0, -1, 0];
  while (at < name.length) {
    const one = signs[sign];
    if (one === "*") {
      star = sign;
      from = at;
      sign += 1;
    } else if (
      one !== undefined &&
      (one === "?" || ("is" in one ? one.is === name[at] : regExpTest(one.oneOf, name[at]!)))
    ) {
      sign += 1;
      at += 1;
    } else if (star >= 0) {
      from += 1;
      at = from;
      sign = star + 1;
    } else return false;
  }
  while (signs[sign] === "*") sign += 1;
  return sign === signs.length;
}
/** What one line may cost: folders that are looked into, and words that are held against the files. */
const MOST_LOOKS = 3_000;
const MOST_WORDS = 20_000;
const MOST_MOVES = 32;
/** Programs in one part of a line that are followed by options. */
const MOST_PROGRAMS = 100;
const PROGRAMS =
  /(?:^|[\s('"/])(?:[ef]?grep|zgrep|git|rg|ag|ack|ripgrep|cp|scp|rsync|(?:g|bsd)?tar|zip|7z|find|fd|fdfind|g?sed|perl|ruby|yq|gofmt|goimports|shfmt|ln)(?=\s)|\s-i?(?:path|wholename|name)(?=\s)/gu;
/** The look at the folders that is on its way: what it cost, what was read, and whether something had to be left out. */
interface Look {
  count: number;
  isCut: boolean;
  readonly folders: Map<string, readonly Dirent[]>;
  /** Where a folder really is; empty where there is none. */
  readonly reals: Map<string, string>;
}
let look: Look | undefined;
/** Reads with a fresh look at the folders, and says whether the line was read to its end. */
export function lookedOnce<Value>(find: () => Value): {
  readonly value: Value;
  readonly isCut: boolean;
} {
  const mine: Look = { count: 0, isCut: false, folders: new Map(), reals: new Map() };
  const outer = look;
  look = mine;
  try {
    const value = find();
    return { value, isCut: mine.isCut };
  } finally {
    look = outer;
  }
}
const leaveOut = (): void => {
  if (look !== undefined) look.isCut = true;
};
/** The first `most` of them; the line counts as not read to its end when there are more. */
function atMost<One>(all: Iterable<One>, most: number): readonly One[] {
  const some = [...new Set(all)];
  if (look === undefined || some.length <= most) return some;
  look.isCut = true;
  return some.slice(0, most);
}
const namesIn = (folder: string): readonly Dirent[] =>
  elsewhere(folder) === undefined ? namesHere(folder) : [];
const namesHere = (folder: string): readonly Dirent[] => {
  const seen = look?.folders.get(folder);
  if (seen !== undefined) return seen;
  let names: readonly Dirent[] = [];
  try {
    names = readdirSync(folder, { withFileTypes: true });
  } catch {
    // no folder, or not readable: nothing can be said about it
  }
  look?.folders.set(folder, names);
  return names;
};

interface ReadOut {
  readonly files: readonly string[];
  /** There is too much to look at all of it: the folders that are left. */
  readonly left: readonly string[];
}
/** What a pattern of the shell stands for in the folders as they are now. */
function readOut(pattern: string): ReadOut {
  const { root } = path.parse(pattern);
  let found: readonly string[] = [root];
  let looked = 0;
  const parts = pattern
    .slice(root.length)
    .split(/[\\/]+/u)
    .filter((part) => part !== "");
  for (const [at, part] of parts.entries()) {
    if (!IS_PATTERN.test(part)) {
      found = found.map((one) => path.join(one, part)).filter(isThere);
      continue;
    }
    const isDeep = part === "**";
    const wanted = isDeep ? /^[^.]/u : partPattern(part);
    const next: string[] = isDeep ? [...found] : [];
    const open = [...found];
    while (open.length > 0) {
      if (look !== undefined) look.count += 1;
      if ((looked += 1) > MOST_FOLDERS || (look?.count ?? 0) > MOST_LOOKS)
        return { files: at === parts.length - 1 ? next : [], left: [...found] };
      const folder = open.shift()!;
      for (const entry of namesIn(folder)) {
        if (!wanted.test(entry.name) || (entry.name.startsWith(".") && !part.startsWith(".")))
          continue;
        if (isDeep && at < parts.length - 1 && entry.isFile()) continue; // nothing stands below it
        const one = path.join(folder, entry.name);
        next.push(one);
        if (isDeep && entry.isDirectory()) open.push(one);
      }
    }
    found = next;
  }
  return { files: found, left: [] };
}

interface Changed {
  readonly files: readonly string[];
  /** Only named by the line: nobody can say whether they are changed. */
  readonly named: readonly string[];
  /** Where the line goes with `cd`. */
  readonly folders: readonly string[];
  /** Where it starts something that may do more than look. */
  readonly works?: readonly string[];
  /** The line changes files, so a folder that it names changes as a whole. */
  readonly changes?: boolean;
  /** Which files it changes is found by the line itself, below the folders that it names or below its own. */
  readonly searches?: boolean;
  readonly repository?: boolean;
}

/** Commands of Windows that only show; a line with more in it than one of them is not read there. */
const SHOWS_ON_WINDOWS =
  /^(?:type|dir|more|findstr|diff|fc|comp|where|tree|get-content|gc|get-childitem|gci|select-string|sls|test-path|resolve-path)\s[^;&|<>`$(){}]*$/iu;

/** What is written to a link later changes the file in the place. */
const MAKES_LINKS =
  /(?:^|[\s;&|(])(?:ln\s|cp\s[^;&|]*?\s?-(?:-link|-symbolic-link|[a-zA-Z]*[ls]))/u;

/** Git's own list of what goes into the next commit, and what it shows: the files stay as they are. */
const LEAVES_FILES =
  /^\s*git\s+(?:-C\s+[^\s$`]+\s+)?(?:add|commit|diff|log|show|status|blame)(?=\s|$)(?!.*\s--output)/u;

/** Whether a line only looks, but for a file that its output goes into: then nothing happens to what it names. */
function isRead(line: string, root: string, cwd: string): boolean {
  if (MAKES_LINKS.test(line)) return false;
  if (shellWriteEffectsAreKnown(line) || SHOWS_ON_WINDOWS.test(line.trim())) return true;
  if (LEAVES_FILES.test(line) && !/[;&|<>`$\n]/u.test(line)) return true;
  const folder = openFolder(root);
  const steps = folder && kindsOfLine(folder, line, cwd)?.steps;
  return (
    steps !== undefined &&
    steps.every((step) => step.kind === "looks" || (step.kind === "makes" && step.output === true))
  );
}

/** A search by name; a pattern in it says how the files are called, not where they are. */
const FINDS = /(?:^|[\s;&|(`"'])(?:find|fd|fdfind)\s/u;
/** A copy changes only where it goes to: its last word, which core reads, unless `-t` names it. */
const COPIES = /^\s*cp\s(?!(?:.*\s)?-(?:-target-directory|[a-zA-Z]*t))/u;
/** A new folder in the place is a change there. */
const MAKES_FOLDERS = /^\s*mkdir\s/u;
export const segmentsOf = (line: string): readonly string[] =>
  line
    .replace(/(?<!\d)\d*[<>]&\d+/gu, " ")
    .replace(/&(?=>)/gu, " ")
    .split(/&&|\|\||[;|&\n]/u);
const foldersMade = (line: string): readonly string[] =>
  segmentsOf(line)
    .filter((part) => MAKES_FOLDERS.test(part))
    .flatMap((part) => wordsOf(part).slice(1));

const ONE_WORD = "(?:\"[^\"$`]*\"|'[^']*'|[^\\s\"'`;|&()<>]+)";
const BY_NAME = `-i?(?:path|wholename|name)\\s+${ONE_WORD}`;
/** `find . ! -path './prod/*'`, read only where nothing else of the search turns it round: no other branch and no group. */
const NOT_THERE = new RegExp(`(?:^|\\s)(?:\\\\?!|-not)\\s+${BY_NAME}`, "gu");
const HAS_BRANCHES = /\s-(?:o|or)\s|[()]/u;
/** `find . -path ./prod -prune -o …`: what comes behind the `-o` never sees it. */
const PRUNED = new RegExp(
  `(?:\\\\\\(\\s*)?${BY_NAME}(?:\\s+-o\\s+${BY_NAME})*(?:\\s*\\\\\\))?(?:\\s+-type\\s+d)?\\s+-prune\\s+-(?:o|or)(?=\\s)`,
  "gu",
);
const EXCLUDED = new RegExp(`(^|\\s)--exclude(?:-dir)?(?:=|\\s+)${ONE_WORD}`, "gu");
/**
 * The line without the places that it leaves out itself: it names them in order not to touch them. Only for what the line names. One that changes
 * files and searches below a folder with the place in it asks all the same.
 */
function withoutLeftOut(part: string): string {
  const rest = part.replace(EXCLUDED, "$1");
  if (!FINDS.test(rest)) return rest;
  const pruned = rest.replace(PRUNED, " ");
  return HAS_BRANCHES.test(pruned) ? pruned : pruned.replace(NOT_THERE, " ");
}
const namedIn = (line: string, isLook: (part: string) => boolean): readonly string[] =>
  [...new Set(segmentsOf(line))]
    // Where it goes is followed by itself (foldersOfWork).
    .filter((part) => !GOES_TO.test(part.replace(/^[\s(]+|[\s)]+$/gu, "")))
    .filter((part) => (!COPIES.test(part) || MAKES_LINKS.test(part)) && !isLook(part))
    .map(withoutLeftOut)
    .flatMap(wordsOf);
/** Works on the folder that it runs in when it is told no other. */
const WHOLE_TREE =
  /(?:^|[\s;&|(])(?:git\s+(?:-C\s+\S+\s+)?(?:clean|reset\s[^;&|]*--hard|stash(?!\s+(?:list|show)))|(?:cargo|deno|go|terraform)\s+fmt|(?:ruff|dart|dotnet)\s+format)(?=\s|$)/u;
/** Of git these work on the whole repository, also from a folder below; `:/` is its top. */
const WHOLE_REPOSITORY =
  /(?:^|[\s;&|(])git\s(?:[^;&|]*?\s)?(?:reset\s[^;&|]*--hard|stash(?!\s+(?:list|show))|(?:checkout|restore|clean|rm)\s[^;&|]*?:\/)(?=\s|$)/u;
/** Programs and options that change the files they are given, and all below a folder. */
const CHANGES = new RegExp(
  [
    "(?:^|[\\s;&|('\"/])(?:rm|mv|rmdir|unlink|shred|trash|rsync|cp|tee|touch|truncate|patch|chmod|chown|chgrp|sd|black|isort|autopep8|yapf|rustfmt|jscodeshift|git\\s+(?:mv|rm|checkout|restore|apply))(?=\\s|$)",
    "(?:^|[\\s;&|('\"/])(?:g?sed|perl|ruby|yq)\\s(?:[^;&|]*?\\s)?-(?:[a-zA-Z]*i|-in-?place)",
    "(?:^|[\\s;&|(/])(?:gofmt|goimports|shfmt)\\s(?:[^;&|]*?\\s)?-w",
    "\\s(?:--write|--fix|--in-place|-delete)(?=[\\s=]|$)",
    // `> "$f"` in a loop.
    ">\\s*[\"']?\\$",
    WHOLE_TREE.source,
  ].join("|"),
  "u",
);
/** The line finds the files itself and hands them on: `find … -exec`, `… | xargs`, a loop, `$(…)`. */
const SEARCHES = /(?:^|[\s;&|(`])(?:find|fd|fdfind|xargs|parallel|for|while)\s|\$\(|`/u;
/** `cd dev && …`: the rest runs there or not at all. */
const GOES_FIRST = /^\s*cd\s+(?:--\s+)?("[^"$`*?]*"|'[^']*'|[^\s;&|()$`*?"']+)\s*&&\s*/u;

/** Words of the shell that start nothing. */
const STARTS_NOTHING =
  /^(?:(?:exit|return|set|unset|export|local|true|false|wait|fi|done|esac)\b[^$`]*|:|\}|[a-zA-Z_]\w*=[^\s$`]*)?$/u;
const GOES_TO =
  /^(?:(?:do|then|else|\{)\s+)?(cd|pushd)(?:\s+--)?(?:\s+("[^"]*"|'[^']*'|[^\s"']+))?$/u;

/** The folders in which a part of the line starts something that may do more than look: `cd prod && npm install`. */
function foldersOfWork(line: string, root: string, cwd: string): readonly string[] {
  if (isRead(line, root, cwd)) return [];
  const found: string[] = [];
  const groups: string[] = [];
  const pushed: string[] = [];
  let at = cwd;
  let moves = 0;
  const looked = new Map<string, boolean>();
  const onlyLooks = (part: string): boolean => {
    const key = `${at}\n${part}`;
    const known = looked.get(key) ?? isRead(part, root, at);
    looked.set(key, known);
    return known;
  };
  for (const segment of segmentsOf(line)) {
    let part = segment.trim();
    for (; part.startsWith("("); part = part.slice(1).trimStart()) groups.push(at);
    let ended = 0;
    for (; ended < groups.length && part.endsWith(")"); part = part.slice(0, -1).trimEnd())
      ended += 1;
    const [, how, to] = GOES_TO.exec(part) ?? [];
    if (how !== undefined) {
      if (how === "pushd") pushed.push(at);
      moves += 1;
      if (moves > MOST_MOVES) leaveOut();
      else at = path.resolve(at, atHome(to?.replace(/^["']|["']$/gu, "") ?? "~"));
    } else if (part === "popd") at = pushed.pop() ?? at;
    else if (!STARTS_NOTHING.test(part) && !onlyLooks(part)) found.push(at);
    for (; ended > 0; ended -= 1) at = groups.pop()!;
  }
  return found;
}

const COMMANDS = new Set(["shell", "bash", "exec", "run_command", "terminal_exec"]);

const lineOf = (args: Readonly<Record<string, unknown>>): string => {
  const more = ownField(args, "args");
  return [ownField(args, "command"), ...(Array.isArray(more) ? more : [])]
    .filter((one) => typeof one === "string")
    .join(" ")
    .replace(/\$(?:PWD\b|\{PWD\}|\(pwd\))/gu, ".")
    .replace(/\$(?:HOME\b|\{HOME\})/gu, "~");
};

function changedBy(request: Call, root: string, cwd: string): Changed {
  const args = (request.arguments ?? {}) as Readonly<Record<string, unknown>>;
  if (!COMMANDS.has(String(request.toolName))) {
    const onlyReads = ownField(ownField(request, "annotations") ?? {}, "readOnly") === true;
    return {
      files: onlyReads
        ? []
        : [...approvalWriteTargets(request as ToolApprovalRequest), ...filesOf(args)],
      named: [],
      folders: [],
    };
  }
  const line = lineOf(args);
  let rest = line;
  while (GOES_FIRST.test(rest)) rest = rest.replace(GOES_FIRST, "");
  const folders = [
    ...rest.matchAll(/(?:^|[\s;&|(])(?:cd|pushd)\s+(?:--\s+)?("[^"]*"|'[^']*'|[^\s;&|)]+)/gu),
  ].map(([, folder]) => folder!.replace(/^["']|["']$/gu, ""));
  const handsOn = SEARCHES.test(rest);
  return {
    files: [...approvalWriteTargets(request as ToolApprovalRequest), ...foldersMade(rest)],
    // What a part of the line only shows goes nowhere, unless the line hands it on.
    named: isRead(line, root, cwd)
      ? []
      : namedIn(rest, (part) => !handsOn && isRead(part, root, cwd)),
    folders,
    works: foldersOfWork(line, root, cwd),
    changes: CHANGES.test(rest),
    repository: WHOLE_REPOSITORY.test(rest),
    searches: CHANGES.test(rest) && (handsOn || WHOLE_TREE.test(rest)),
  };
}

type Call = Pick<ToolApprovalRequest, "toolName" | "arguments" | "annotations">;

/** Where a call would change something, as far as that can be seen. */
export interface Reach {
  /** Files that it writes. */
  readonly written: readonly string[];
  /** What a command names that is not known to only read. */
  readonly touched: readonly string[];
  /** Folders in which it starts something that may do more than look. */
  readonly started: readonly string[];
  /** Folders that change as a whole. */
  readonly whole: readonly string[];
  /** Folders below which it changes files by a pattern, too many to look at all of them. */
  readonly left: readonly string[];
  /** The same by the folder in front of the pattern, with what the pattern can name there. */
  readonly partly: readonly FolderInPart[];
}
export function reachOf(request: Call, root: string): Reach | undefined {
  const given: unknown = ownField(request.arguments as Readonly<Record<string, unknown>>, "cwd");
  const cwd = path.resolve(root, typeof given === "string" ? atHome(given) : ".");
  const {
    files,
    named,
    folders,
    works = [],
    changes,
    searches,
    repository,
  } = changedBy(request, root, cwd);
  if (files.length + named.length + works.length === 0 && searches !== true) return undefined;
  const started = works.flatMap(spellings);
  const finds =
    COMMANDS.has(String(request.toolName)) &&
    FINDS.test(lineOf(request.arguments as Readonly<Record<string, unknown>>));
  let start = cwd;
  if (COMMANDS.has(String(request.toolName))) {
    let rest = lineOf(request.arguments as Readonly<Record<string, unknown>>);
    for (let to = GOES_FIRST.exec(rest); to !== null; to = GOES_FIRST.exec(rest)) {
      start = path.resolve(start, atHome(to[1]!.replace(/^["']|["']$/gu, "")));
      rest = rest.slice(to[0].length);
    }
  }
  const starts = [start];
  if (folders.length > MOST_MOVES) leaveOut();
  for (const folder of folders.slice(0, MOST_MOVES))
    starts.push(path.resolve(starts.at(-1)!, atHome(folder)));
  /** Folders that change as a whole. */
  const whole: string[] = [];
  const partly: FolderInPart[] = [];
  const notRead: string[] = [];
  /** The line says itself where it searches: a folder, or a pattern that fits something. */
  let isTold = false;
  const at = (names: readonly string[]): readonly string[] =>
    atMost(names, Math.floor(MOST_WORDS / starts.length))
      .flatMap((name) => starts.map((from) => path.resolve(from, atHome(name))))
      .flatMap((file) => {
        if (!IS_PATTERN.test(file)) return [file];
        const { files: read, left } = readOut(file);
        notRead.push(...left);
        partly.push(...inPart(left, file));
        isTold ||= read.length > 0;
        return [file, ...read];
      })
      .flatMap(spellings);
  const written = at(files);
  // A word that only looks like the place, as the `prod` of `--stage prod`, counts when there is such a file or folder. A path can be new.
  const touched = [
    ...at(named).filter(isThere),
    ...at(named.filter((one) => /[\\/]/u.test(one))).filter((one) => isFolder(path.dirname(one))),
  ];
  if (changes === true) whole.push(...touched);
  if (searches === true && !(isTold && !finds) && !touched.some(isFolder)) whole.push(...starts);
  if (repository === true)
    whole.push(
      ...starts.map((from) =>
        elsewhere(from) === undefined ? (resolveGitRoot(from) ?? from) : from,
      ),
    );
  return { written, touched, started, whole, left: notRead, partly };
}

/** Commands that read through all of a folder, or take all of it somewhere else; without a folder they go through their own. */
const READS_THROUGH =
  /(?:^|[\s;&|(/])(?:(?:[ef]?grep|zgrep)\s(?:[^;&|]*?\s)?-(?:[a-zA-Z]*[rR]|-(?:dereference-)?recursive)|git\s+(?:-[Cc]\s+\S+\s+|-(?![Cc]\s)\S+\s+)*grep|(?:rg|ag|ack|ripgrep)\s|(?:cp|scp)\s(?:[^;&|]*?\s)?-(?:[a-zA-Z]*[rRa]|-(?:recursive|archive))|rsync\s|(?:g|bsd)?tar\s(?:[^;&|]*?\s)?-?(?:[a-zA-Z]*c|-create)|zip\s(?:[^;&|]*?\s)?-[a-zA-Z]*r|7z\s+a\s|find\s[^;|]*-exec|find\s[^;]*\|\s*(?:xargs|parallel|while)\s)|(?:\$\(|`|<\()\s*(?:find|fd|fdfind|git\s+(?:-[Cc]\s+\S+\s+|-(?![Cc]\s)\S+\s+)*ls-files)(?=[\s)`])[^()|`]*[)`]/u;
/** Of these a file or folder with a dot in front is left out, unless the line says otherwise. */
const LEAVES_HIDDEN =
  /(?:^|[\s;&|(/])(?:rg|ag|ripgrep)\s(?!(?:[^;&|]*\s)?(?:--hidden|--no-ignore|-[a-zA-Z]*[u.]))/u;
/** `--exclude-dir=vault`, `-g '!vault/**'`: what the line leaves out itself. */
const LEFT_OUT =
  /--exclude(?:-dir)?(?:=|\s+)["']?([^\s"']+)|(?:-g|--i?glob)(?:=|\s*)["']?!([^\s"']+)/gu;
/** `find . -name '*.ts'`, `grep -r --include=*.ts`, `rg -g '*.ts'`: only files with such a name. */
const ONLY_NAMED =
  /(?:\s-i?name\s+|\s--include(?:=|\s+)|\s(?:-g|--i?glob)(?:=|\s*))(?:"([^"!][^"]*)"|'([^'!][^']*)'|([^\s"'!][^\s)`]*))/gu;
/** A folder that a line goes through, and which places it goes past there. */
export interface FolderInPart {
  readonly folder: string;
  readonly leavesOut: (place: string) => boolean;
  /** What it does with the files there; undefined where it may show them. */
  readonly by?: SoftReach | "search" | undefined;
}
/** What a line does with a place that a rule closes, where that is not to show it: it changes files there, takes them along, or uses them. */
export type SoftReach = "change" | "copy" | "use";
/** Shows lines of the files that it goes through. */
const SHOWS_LINES = /(?:^|[\s;&|(/])(?:[ef]?grep|zgrep|rg|ag|ack|ripgrep)\s/u;
/** Takes a folder along as a whole, into a file or to another place, and prints nothing of it. */
const TAKES_ALONG =
  /^\s*(?:sudo\s+)?(?:\S*\/)?(?:(?:cp|scp|rsync|zip|7z)\s|(?:g|bsd)?tar\s(?:[^;&|]*\s)?(?:-?[a-zA-Z]*f|--file[=\s])\s*(?!-(?=\s|$))[^\s-])(?![^;&|]*(?:\s-(?:\s|$)|\s-so|\/dev\/))/u;
/** Programs that show nothing of what stands in the files that they are given. */
const SHOWS_NOTHING = new Set(
  "rm unlink rmdir trash chmod chown chgrp touch truncate ls stat realpath readlink basename dirname tee test [ [[".split(
    " ",
  ),
);
const HANDED_TO = /(?:\s-(?:exec|ok)(?:dir)?|(?:^|[\s;&|])xargs(?:\s+-\S+(?:\s+\d+)?)*)\s+(\S+)/gu;
function howItGoes(part: string): FolderInPart["by"] {
  if (SHOWS_LINES.test(part)) return "search";
  if (TAKES_ALONG.test(part)) return "copy";
  if (/\$\(|`|<\(|(?:^|[\s;&|(])(?:for|while)\s/u.test(part)) return undefined;
  const programs = [...part.matchAll(HANDED_TO)].map(([, program]) => program!);
  return programs.length > 0 && programs.every((one) => SHOWS_NOTHING.has(one)) ? "use" : undefined;
}

const A_WORD = "(\"[^\"]*\"|'[^']*'|[^\\s;&|<>()]+)";
const INTO_FILE = new RegExp(`(?<!<)\\d?>{1,2}\\|?\\s*${A_WORD}`, "gu");
const ENV_FILE = new RegExp(
  `(?:--env-file(?:-if-exists)?|\\bdotenv(?:-cli)?\\s+-e|\\benv-cmd\\s+-f)(?:=|\\s+)${A_WORD}`,
  "gu",
);
/** `export $(grep -v '^#' .env | xargs)` and `env $(cat .env) npm start` do what `source .env` does. */
const GIVES_VALUES =
  /(?:^|(?<=[\s;&|(]))(export|env)\s+\$\(\s*(?:cat|[ef]?grep|sed|xargs)\s([^()`$]*)\)(?=\s*(?:$|[;&\n])|(\s+[^\s;&|]))/gu;
/** What may stand in front of a program. */
const IN_FRONT_OF =
  /^(?:[({!]\s*|(?:if|then|else|elif|do|while|until|time|sudo|command|exec|nohup|env|builtin)\s+|[A-Za-z_]\w*=[^\s;&|]*\s+)/u;
/** Whoever has read the values into the line can print them so. */
const PRINTS_VALUES = new RegExp(
  [
    "(?:^|[\\s;&|(/])(?:printenv|compgen|typeset|declare|environ|eval)(?=[\\s;&|)\"']|$)",
    "(?:^|[\\s;&|(/])(?:env|export(?:\\s+-p)?|set(?:\\s+-o)?)\\s*(?:$|[;&|)>\\n\"'])",
    "\\bset\\s+-(?:o\\s+xtrace|[a-zA-Z]*[xv])",
    "\\b(?:ba|z|da|k)?sh\\s+(?:-\\S+\\s+)*-[a-zA-Z]*[cxv]",
    "\\b(?:echo|printf)\\s[^;&|\\n]*\\$",
    "\\b(?:node|deno|bun|tsx|ruby|perl)\\s+(?:-\\S+\\s+)*(?:-[a-zA-Z]*[ep]|--eval|--print)(?=[\\s=]|$)",
    "\\b(?:python[\\d.]*\\s+(?:-\\S+\\s+)*-[a-zA-Z]*c|php\\s+-r)(?=\\s|$)",
    "\\bcurl\\s(?:[^;&|\\n]*\\s)?(?:-[a-zA-Z]*v|--verbose|--trace)",
    "\\bcompose\\s(?:[^;&|\\n]*\\s)?(?:config|convert)(?=\\s|$)",
    "<<",
  ].join("|"),
  "u",
);
/** Longer ones are not told apart: they count as showing it. */
const LONGEST_TOLD = 4_000;
const MOST_IN_FRONT = 20;

function showsNothing(part: string, isMine: (word: string) => boolean): boolean {
  let rest = part.trim();
  for (let at = 0; at < MOST_IN_FRONT && IN_FRONT_OF.test(rest); at += 1)
    rest = rest.replace(IN_FRONT_OF, "");
  const [first = "", ...words] = rest.replace(/[\s)}]+$/u, "").split(/\s+/u);
  const program = first.slice(first.lastIndexOf("/") + 1);
  if (SHOWS_NOTHING.has(program)) return true;
  const given = words.filter((word) => !word.startsWith("-"));
  if (program === "wc")
    return words.every((word) => !word.startsWith("-") || /^-[clmwL]+$/u.test(word));
  // `-i.bak` leaves a copy that anybody can read.
  if (program === "sed")
    return (
      words.some((word) => /^(?:-[a-zA-Z]*i|--in-place)$/u.test(word)) &&
      !words.some((word) => word.includes("/dev/"))
    );
  if (program === "git") {
    const does = words.find(
      (word, at) => !word.startsWith("-") && !/^-[Cc]$/u.test(words[at - 1] ?? ""),
    );
    return /^(?:check-ignore|rm|ls-files|status|update-index)$/u.test(does ?? "");
  }
  // `cp .env.example .env` writes it.
  if (program === "cp" || program === "mv")
    return (
      given.length > 1 &&
      !words.some((word) => /^(?:-[a-zA-Z]*t|--target-directory)/u.test(word)) &&
      !given.slice(0, -1).some((word) => wordsOf(word).some(isMine))
    );
  return false;
}
/**
 * Whether a line that names a closed file only uses it and shows nothing of it: `source .env && npm start`, `docker compose --env-file .env up`,
 * `[ -f .env ]`, `rm .env`, `echo A=1 >> .env`. False wherever the line does not say so by itself. `raw`: the line as it was written; `line`: as the
 * rules read it.
 */
export function onlyUses(raw: string, line: string, isMine: (word: string) => boolean): boolean {
  if (line.length > LONGEST_TOLD) return false;
  let gives = false;
  const text = line.replace(GIVES_VALUES, (all, how: string, inner: string, next?: string) => {
    const file = wordsOf(inner).find(isMine);
    return file === undefined || (how === "env") !== (next !== undefined)
      ? all
      : ` source ${file};`;
  });
  if (/`|\$\(|[<>]\(|<</u.test(text)) return false;
  for (const part of segmentsOf(text)) {
    const without = (all: string, word: string): string => (wordsOf(word).some(isMine) ? " " : all);
    const rest = part.replace(INTO_FILE, without).replace(ENV_FILE, (all, word: string) => {
      const kept = without(all, word);
      gives ||= kept !== all;
      return kept;
    });
    if (!wordsOf(rest).some(isMine)) continue;
    if (rest.includes("<")) return false;
    if (/^(?:source|\.)\s/u.test(rest.trim().replace(/^(?:[({!]\s*|(?:if|then|else|do)\s+)+/u, "")))
      gives = true;
    else if (!showsNothing(rest, isMine)) return false;
  }
  return !gives || (raw.length <= LONGEST_TOLD && !PRINTS_VALUES.test(raw));
}
/** Whether no file with one of these names is the place or stands in it. */
function hasNone(names: readonly string[], place: string): boolean {
  if (!isFolder(place)) return !names.some((one) => partPattern(one).test(path.basename(place)));
  return names.every((one) => {
    const { files, left } = readOut(path.join(place, "**", one));
    return files.length === 0 && left.length === 0;
  });
}
/** The folder in front of a pattern that was not read to its end: `src` of `src/**\/*.ts`. */
function inPart(left: readonly string[], pattern: string): readonly FolderInPart[] {
  if (left.length === 0) return [];
  const { root } = path.parse(pattern);
  const parts = pattern.slice(root.length).split(path.sep);
  const folder = path.join(
    root,
    ...parts.slice(
      0,
      parts.findIndex((part) => IS_PATTERN.test(part)),
    ),
  );
  return [{ folder, leavesOut: (place) => hasNone([path.basename(pattern)], place) }];
}
/** `git grep WORD`, with folders only behind `--`: one more word can be an earlier version, and there Git may keep what it has forgotten since. */
const READS_KEPT =
  /^\s*git\s+(?:--no-pager\s+)?grep(?!.*\s--(?:no-|untracked|recurse))(?:\s+-[^\s-]\S*)*\s+(?:"[^"]*"|'[^']*'|[^\s"'`$-]\S*)\s*(?:\d?>\s*\/dev\/null\s*)?(?:--(?:\s.*)?)?$/u;
/** Whether Git keeps a file or folder of this name, by its own list. Yes where the list cannot be read. */
function isKeptByGit(folder: string, name: string): boolean {
  const top = elsewhere(folder) === undefined ? resolveGitRoot(folder) : undefined;
  if (top === undefined) return true;
  try {
    const list = readFileSync(path.join(top, ".git", "index"));
    // The fourth form of the list shortens the names.
    return list.readUInt32BE(4) > 3 || list.includes(`${name}\0`) || list.includes(`${name}/`);
  } catch {
    return true;
  }
}
/** The folders that a command line reads through, and which places it goes past. */
export function foldersReadThrough(request: Call, root: string): readonly FolderInPart[] {
  const args = request.arguments as Readonly<Record<string, unknown>>;
  const line = lineOf(args);
  const parts = FINDS.test(line) || /\$\(|`|<\(/u.test(line) ? [line] : segmentsOf(line);
  const through = parts.filter((part) => READS_THROUGH.test(part));
  return atMost(through, MOST_PROGRAMS).flatMap((part) => {
    const going = line.slice(0, line.indexOf(part));
    const named = filesNamedBy(
      { ...request, arguments: { ...args, command: part, args: undefined } } as unknown as Call,
      startOf(args, root, going),
    ).files.filter(isFolder);
    const folders = named.length > 0 ? named : [startOf(args, root, going)];
    const left = [...part.matchAll(LEFT_OUT)].map(([, one, other]) =>
      partPattern((one ?? other)!.replace(/^(?:\.?\/|\*\*\/)+/u, "").replace(/\/(?:\*+)?$/u, "")),
    );
    const only = [...part.matchAll(ONLY_NAMED)].map(([, one, two, three]) =>
      path.posix.basename((one ?? two ?? three)!),
    );
    const readsKept = !FINDS.test(part) && READS_KEPT.test(part);
    const leavesOut = (place: string): boolean => {
      const name = path.basename(place);
      if (readsKept && folders.every((folder) => !isKeptByGit(folder, name))) return true;
      if ((name.startsWith(".") && LEAVES_HIDDEN.test(part)) || left.some((one) => one.test(name)))
        return true;
      return only.length > 0 && hasNone(only, place);
    };
    return folders.map((folder) => ({ folder, leavesOut, by: howItGoes(part) }));
  });
}
/** The first file or folder below `folder` with such a name that `isMine` knows, as far as there are not too many folders. */
export function foundBelow(
  folder: string,
  name: string,
  isMine: (file: string) => boolean,
): string | undefined {
  const wanted = unfolded(name).map(partPattern);
  const open = isFolder(folder) ? [folder] : [];
  for (let looked = 0; looked < MOST_FOLDERS && open.length > 0; looked += 1) {
    const at = open.shift()!;
    for (const entry of namesIn(at)) {
      const file = path.join(at, entry.name);
      if (
        wanted.some((one) => one.test(entry.name)) &&
        isMine(entry.isDirectory() ? path.join(file, "x") : file)
      )
        return file;
      if (entry.isDirectory() && entry.name !== "node_modules" && entry.name !== ".git")
        open.push(file);
    }
  }
  return undefined;
}
/** `patch <<EOF` and `git apply` with the patch in the line. */
const PATCHES =
  /(?:^|[\s;&|(/])(?:patch|git\s+(?:-[Cc]\s+\S+\s+|-(?![Cc]\s)\S+\s+)*(?:apply|am))(?=\s)/u;
const HAS_CODE = /(?:^|[\s;&|(/])(?:python[\d.]*|node|ruby|perl|php|deno|bun)\s/u;
/** `open('a.ini', 'w')`, `writeFileSync("a.ini"`, `Path('a.ini').write_text(`. */
const CODE_WRITES =
  /\bopen\(\s*\\?["']([^"'\\\n]{1,500})\\?["']\s*,\s*(?:mode\s*=\s*)?\\?["'][rbt]*[wax+]|\b(?:writeFile|appendFile|createWriteStream|unlink|rm|truncate|writeFileSync|appendFileSync|unlinkSync|rmSync|truncateSync|remove)\(\s*\\?["'`]([^"'`\\\n]{1,500})\\?["'`]|\bPath\(\s*\\?["']([^"'\\\n]{1,500})\\?["']\s*\)\.(?:write_|unlink|touch)/gu;
/** The files that a patch in the line changes, and those that the code of an interpreter in it names for writing. */
export const filesChangedByText = (line: string): readonly string[] => [
  ...(PATCHES.test(line) ? filesOfPatch(line) : []),
  ...(HAS_CODE.test(line)
    ? Array.from(line.matchAll(CODE_WRITES), ([, one, two, three]) => (one ?? two ?? three)!)
    : []),
];
/** Whether `find` meets such a name at `place` or below it, also behind a dot. Yes where there is too much to look at. */
function findsIn(place: string, wanted: Pick<RegExp, "test">): boolean {
  if (wanted.test(path.basename(place))) return true;
  const open = isFolder(place) ? [place] : [];
  for (let looked = 0; open.length > 0; looked += 1) {
    if (looked > MOST_FOLDERS) return true;
    const folder = open.shift()!;
    if (elsewhere(folder) !== undefined) return true;
    for (const entry of namesIn(folder)) {
      if (wanted.test(entry.name)) return true;
      if (entry.isDirectory()) open.push(path.join(folder, entry.name));
    }
  }
  return false;
}
/** A search that deletes what it finds, and nothing else in the line. */
const DELETES_FOUND = /^\s*(?:\S*\/)?find\s[^;&|`$()]*\s-delete\s*$/u;
/**
 * Which places such a search changes nothing in: `find . -not -path './prod/*' -delete` says so itself, and `find . -name '*.pyc' -delete` finds no such
 * file there now.
 */
export function placesFindGoesPast(request: Call, root: string): (place: string) => boolean {
  const args = request.arguments as Readonly<Record<string, unknown>>;
  const line = lineOf(args);
  if (!DELETES_FOUND.test(line) || HAS_BRANCHES.test(line)) return () => false;
  const bare = (word: string): string => word.replace(/^["']|["']$/gu, "");
  const from = startOf(args, root, "");
  const not = [
    ...line.matchAll(
      new RegExp(`\\s(?:\\\\?!|-not)\\s+-i?(?:path|wholename)\\s+(${ONE_WORD})`, "gu"),
    ),
  ].map(([, word]) => bare(word!));
  const names = [
    ...line.replace(NOT_THERE, " ").matchAll(new RegExp(`\\s-i?name\\s+(${ONE_WORD})`, "gu")),
  ].map(([, word]) => path.posix.basename(bare(word!)));
  return (place) => {
    const isName = !path.isAbsolute(place); // a name counts at any depth
    const at = isName ? place : path.relative(from, place).replaceAll("\\", "/");
    if (not.includes(`*/${at}/*`) || (!isName && not.includes(`./${at}/*`))) return true;
    if (isName || names.length === 0) return false;
    return names.some((one) => !findsIn(place, partPattern(one)));
  };
}
/** Where a part of a line runs, behind the `cd` in front of it. */
function startOf(args: Readonly<Record<string, unknown>>, root: string, before: string): string {
  const given: unknown = ownField(args, "cwd");
  let at = path.resolve(root, typeof given === "string" ? atHome(given) : ".");
  for (const [, to] of before.matchAll(
    /(?:^|[\s;&|(])(?:cd|pushd)\s+(?:--\s+)?("[^"]*"|'[^']*'|[^\s;&|)]+)/gu,
  ))
    at = path.resolve(at, atHome(to!.replace(/^["']|["']$/gu, "")));
  return at;
}

/**
 * The line without words that stand in it again and again, and with no word longer than a path can be. In a part with more programs in it than anybody
 * writes, what belongs to which is not read.
 */
export function shortLine(line: string): string {
  const short = line.replace(/[^\s'"`;|&()<>=,:{}]+/gu, (word) => word.slice(0, LONGEST_PATH));
  return short.length <= SHORT_ENOUGH
    ? short
    : short.replace(/[^;&|\n]+/gu, (part) => {
        const words = part.trim().split(/\s+/u);
        const last = new Map(words.map((word, at) => [word, at]));
        const first = new Set<string>();
        const kept = words.filter((word, at) => {
          const isNew = !first.has(word);
          first.add(word);
          return isNew || last.get(word) === at;
        });
        return ` ${kept.join(" ")} `;
      });
}
/** Whether a part of the line holds more programs than are read. */
export const holdsTooMany = (line: string): boolean =>
  line.length > SHORT_ENOUGH &&
  segmentsOf(line).some((part) => (part.match(PROGRAMS)?.length ?? 0) > MOST_PROGRAMS);

/** `git show HEAD:.env` names the file behind the colon. */
const SHOWS_A_VERSION =
  /(?:^|[\s;&|(/])git\s+(?:-[Cc]\s+\S+\s+|-(?![Cc]\s)\S+\s+)*(?:show|cat-file|diff|difftool)\s/u;
/** The files and folders that a command line names, whatever it does with them. A word that is neither does not count. */
export function filesNamedBy(
  request: Call,
  root: string,
): {
  readonly files: readonly string[];
  readonly partly: readonly FolderInPart[];
  /** The same by the words of the line. */
  readonly byWord: ReadonlyMap<string, readonly string[]>;
} {
  const args = request.arguments as Readonly<Record<string, unknown>>;
  const given: unknown = ownField(args, "cwd");
  const line = lineOf(args);
  const starts = [path.resolve(root, typeof given === "string" ? atHome(given) : ".")];
  const moves = [
    ...line.matchAll(/(?:^|[\s;&|(])(?:cd|pushd)\s+(?:--\s+)?("[^"]*"|'[^']*'|[^\s;&|)]+)/gu),
  ];
  if (moves.length > MOST_MOVES) leaveOut();
  for (const [, to] of moves.slice(0, MOST_MOVES))
    starts.push(path.resolve(starts.at(-1)!, atHome(to!.replace(/^["']|["']$/gu, ""))));
  const words = [...new Set(segmentsOf(line))]
    .map(withoutLeftOut)
    .flatMap((part) =>
      SHOWS_A_VERSION.test(part)
        ? wordsOf(part).flatMap((word) => [word, word.slice(word.indexOf(":") + 1)])
        : wordsOf(part),
    )
    .flatMap((word) => (word.startsWith("@") ? [word, word.slice(1)] : [word])); // `curl -d @file`
  const partly: FolderInPart[] = [];
  const byWord = new Map(
    atMost(words, Math.floor(MOST_WORDS / starts.length)).map((word) => [
      word,
      starts
        .map((from) => path.resolve(from, atHome(word)))
        .flatMap((file) => {
          if (!IS_PATTERN.test(file)) return [file];
          const { files, left } = readOut(file);
          partly.push(...inPart(left, file));
          return files;
        })
        .filter(isThere)
        .flatMap(spellings),
    ]),
  );
  const files = [
    ...starts.slice(1).filter(isThere).flatMap(spellings),
    ...[...byWord.values()].flat(),
  ];
  return { files: [...new Set(files)], partly: atMost(partly, MOST_PROGRAMS), byWord };
}

/** The rule in whose place this call would change something, as far as that can be seen. */
export function ruleOver(request: Call, root = folderOfChat): PlaceRule | undefined {
  if (inForce.length === 0 || root === undefined) return undefined;
  const { value: found, isCut } = lookedOnce(() => {
    const reach = reachOf(request, root);
    if (reach === undefined) return undefined;
    const { written, touched, started, whole, left } = reach;
    const folders = [...whole, ...left];
    return inForce.find(({ places = [] }) =>
      places.some(
        (place) =>
          written.some((file) => isIn(file, place) || holds(file, place)) ||
          [...touched, ...started].some((file) => isIn(file, place)) ||
          folders.some((folder) => isIn(folder, place) || holds(folder, place)),
      ),
    );
  });
  return found ?? (isCut ? inForce[0] : undefined); // what was not read can change something there
}

interface Held {
  readonly rule: PlaceRule;
  /** The person has seen a card for it. */
  wasShown: boolean;
}
const asked = new AsyncLocalStorage<Held>();
/** Runs the gate for a call that a rule holds: no earlier answer counts for it, and its card names the rule. */
export const underRule = <T>(rule: PlaceRule | undefined, gate: () => T): T =>
  rule === undefined ? gate() : asked.run({ rule, wasShown: false }, gate);
/** The same for the decision itself. A way through the gate that says yes without a card does not count here: `ask` brings one. */
export async function decidedUnderRule(
  rule: PlaceRule | undefined,
  gate: () => Promise<ToolApprovalDecision>,
  ask: () => Promise<boolean>,
): Promise<ToolApprovalDecision> {
  return underRule(rule, async () => {
    const decision = await gate();
    if (rule === undefined || !decision.approved || asked.getStore()?.wasShown === true)
      return decision;
    return (await ask())
      ? decision
      : { approved: false, reason: "Not done: nobody said yes to it." };
  });
}
export const isUnderRule = (): boolean => asked.getStore() !== undefined;

export function withRuleOnCard(request: ChatConfirmRequest): ChatConfirmRequest {
  const held = asked.getStore();
  if (held === undefined) return request;
  held.wasShown = true;
  const { rule } = held;
  const mine = `your rule: “${rule.words}”`;
  const {
    again: _again,
    brief: _brief,
    chatFirst: _chatFirst,
    note: _note,
    onlyReads: _onlyReads,
    ...yes
  } = request.yes ?? {};
  const isDelete = (yes.title ?? "").startsWith("delete");
  // What the step does stays on the card: who asks for more care is not told less.
  const warns = yes.always === mine ? undefined : isDelete ? yes.because : yes.always;
  return {
    ...request,
    grants: [],
    yes: {
      ...yes,
      always: mine,
      ...(warns === undefined ? {} : { warns }),
      // The card for a delete says only this one.
      ...(isDelete ? { because: `of your rule “${rule.words}”` } : {}),
    },
  };
}

/** The gate has to see such a call also when its tool has no question of its own. */
export const inPlaceOfRule = (
  tool: ToolDefinition | undefined,
  call: ToolCall,
): string | undefined => {
  const annotations = tool === undefined ? undefined : ownField(tool, "annotations");
  const rule = ruleOver({
    toolName: call.name,
    arguments: call.arguments,
    ...(annotations === undefined ? {} : { annotations }),
  });
  return rule === undefined ? undefined : `A rule of the user names this place: ${rule.words}`;
};

/** What the model hears of a step in such a place that did not run. */
export function withRuleNamed(
  decision: ToolApprovalDecision,
  { words }: PlaceRule,
): ToolApprovalDecision {
  if (decision.approved || ownField(decision.metadata ?? {}, "posture") !== undefined)
    return decision;
  return {
    ...decision,
    reason: `${decision.reason} The user has a rule for this place: ${JSON.stringify(words)}. Leave the place as it is, and do not try it another way.`,
  };
}
