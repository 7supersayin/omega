/**
 * What a question shows of a value that a folder's file sets. Such a file can hold a key or a password, in a command, an
 * address or a name, and a question is on a screen that others see too. So only a value that is plainly none is shown: a
 * path or a file name of ordinary words, an address range, a number, true or false, a well-known program with a
 * well-known word after it, and the name of a profile that is the person's own. Of all else it says that it is set.
 */
import { printableName } from "../consent-text.js";
import { maskEchoedValue } from "../environment-variable-name.js";
import { regExpTest } from "../own-fields.js";
import { getProfile } from "./profiles.js";

/** In the place of a value, or the rest of one, that is not shown. The file that holds it is named beside it. */
export const NOT_SHOWN = "[set, not shown]";
/** Longest text of one path; a longer one says how much is left out. */
const PATH_CHARS = 160;
/** No system opens a longer one. */
const LONGEST_PATH = 32_768;
/** Most entries of one list: a folder with more must not hold the question up. No card has room for these. */
const LIST_ENTRIES = 200;

type Show = (value: unknown) => string;
/** The settings of `.omega/chat.config.json` that a question names, with what their values are. */
const SETTINGS: ReadonlyMap<string, Show> = new Map<string, Show>([
  ["worktree", fields({ root: shownPath, allowedRoots: list(shownPath) })],
  ["swarmWorktree", oneOf("auto", "always", "off")],
  ["webFetch", fields({ allowCidrs: list(shownAddresses) })],
  ["setup.sandboxRoots", list(shownPath)],
  ["setup.shellEnvironment", fields({ kind: oneOf("venv", "conda", "bash-env"), path: shownPath })],
  ["setup.commands", fields({ build: shownCommand, test: shownCommand, lint: shownCommand })],
  ["setup.verification", list(shownCommand)],
]);
/** What `.omega/worktree.json` can hold. */
const WORKTREE_FILE = fields({
  setup: shownCommand,
  copy: list(shownPath),
  link: list(shownPath),
  submodules: shownOther,
});

/** The value of the setting `name` of `.omega/chat.config.json`. */
export const shownSetting = (name: string, value: unknown): string =>
  (SETTINGS.get(name) ?? shownOther)(value);

/** What `.omega/worktree.json` holds. */
export const shownWorktreeFile: Show = WORKTREE_FILE;

/** The name of the profile that a folder chooses: chat uses only one that the person has. */
export function shownProfile(name: string, env: NodeJS.ProcessEnv = process.env): string {
  try {
    return getProfile(env, name)?.name ?? NOT_SHOWN;
  } catch {
    return NOT_SHOWN;
  }
}

/** Each field that Omega knows by its name; the others in one, because a name could be a key, too. */
function fields(known: Readonly<Record<string, Show>>): Show {
  return (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return NOT_SHOWN;
    const held = Object.entries(value);
    const shown = held.flatMap(([key, set]) =>
      Object.hasOwn(known, key) ? [`${key} ${known[key]!(set)}`] : [],
    );
    const others = held.length - shown.length;
    return [...shown, ...(others > 0 ? [`${others} more ${NOT_SHOWN}`] : [])].join(", ");
  };
}

/** Every entry; a very long list is cut. A value that should be a list and is none is one entry. */
function list(show: Show): Show {
  return (value) => {
    const entries: readonly unknown[] = Array.isArray(value) ? value : [value];
    const texts = entries.slice(0, LIST_ENTRIES).map(show);
    const more = entries.length - texts.length;
    return [...texts, ...(more > 0 ? [`and ${more} more entries`] : [])].join(", ");
  };
}

function oneOf(...words: readonly string[]): Show {
  return (value) => words.find((word) => word === value) ?? NOT_SHOWN;
}

function shownOther(value: unknown): string {
  return typeof value === "boolean" || typeof value === "number" ? String(value) : NOT_SHOWN;
}

/** An address or a range of addresses, which has no letters but those of its digits. */
function shownAddresses(value: unknown): string {
  const isRange =
    typeof value === "string" &&
    /^(?:\d{1,3}(?:\.\d{1,3}){3}|[\da-f]{0,4}(?::[\da-f]{0,4}){2,7})(?:\/\d{1,3})?$/iu.test(value);
  return isRange ? value : NOT_SHOWN;
}

/** Programs that build, test or set up a project, by their names. */
const PROGRAMS: ReadonlySet<string> = new Set(
  (
    "bash bazel biome black brew bun bundle cargo cmake composer conda curl deno docker dotnet eslint git go gradle " +
    "gradlew jest just lerna make mise mocha mvn mvnw mypy next node npm npx nx omega php pip pip3 pipenv playwright " +
    "pnpm poetry prettier pytest python python3 rake ruby ruff rustup sh swift task tox tsc turbo uv vite vitest " +
    "yarn zsh"
  ).split(" "),
);
/** The words after them that say what happens. */
const WORDS: ReadonlySet<string> = new Set(
  (
    "all bootstrap build check ci clean compile coverage deps dev e2e exec fmt format generate init install integration " +
    "lint local migrate prepare restore run setup start sync test tests typecheck unit update verify vet watch"
  ).split(" "),
);

/** The program of a command, and the word after it, where both are well known. */
export function shownCommand(command: unknown): string {
  const parts: readonly unknown[] = Array.isArray(command) ? command : [command];
  if (!parts.every((part) => typeof part === "string")) return NOT_SHOWN;
  const [, program = "", word, more] = /^\s*(\S*)(?:\s+(\S+)(\s+\S)?)?/u.exec(parts.join(" "))!;
  if (!PROGRAMS.has(program.replace(/^\.[\\/]/u, ""))) return NOT_SHOWN;
  const isKnown = word !== undefined && WORDS.has(word);
  const isWhole = word === undefined || (isKnown && more === undefined);
  return [program, ...(isKnown ? [word] : []), ...(isWhole ? [] : [NOT_SHOWN])].join(" ");
}

/** Text that begins like a path or has a separator in it. A single word could be a password. */
const LIKE_PATH = /^[.~]|^\$\{?HOME\}?(?:$|[\\/])|[\\/]/u;
/** Names without anything of a path in them that a worktree often gets. */
const FILE_NAMES: ReadonlySet<string> = new Set(["node_modules", "vendor", "target", "dist"]);

/** Folders that everybody has, also with a short number behind them. */
const COMMON_FOLDERS: ReadonlySet<string> = new Set(
  (
    "app apps archive archives backup backups bin build builds cache caches code config configs data database databases " +
    "dataset datasets desktop dev disk dist docs documents downloads drive etc home images lib library libs local log " +
    "logs media mnt models node_modules opt output outputs package packages private project projects public repo " +
    "repos repositories root scripts share shared site sites source sources src srv storage target temp test tests " +
    "tmp tools trees user users usr var vendor volume volumes web work workspace workspaces worktree worktrees www"
  ).split(" "),
);
const isCommonFolder = (name: string): boolean =>
  /^(?:|\.{1,2}|~|\$HOME|\$\{HOME\})$/u.test(name) ||
  COMMON_FOLDERS.has(name.toLowerCase().replace(/\d{1,2}$/u, ""));

/**
 * A path whose names are ordinary words, whole. Of any other its front part, which says where it leads, as far as everybody has
 * such folders: a key can have a `/` in it, so that a word before the part that is not shown can be the beginning of the key.
 */
export function shownPath(value: unknown): string {
  if (typeof value !== "string" || value.length > LONGEST_PATH) return NOT_SHOWN;
  if (!regExpTest(LIKE_PATH, value) && !FILE_NAMES.has(value)) return NOT_SHOWN;
  // Masked whole, before anything is cut: with a known key, or the shape of one, nothing of the text is shown.
  if (maskEchoedValue(value) !== value) return NOT_SHOWN;
  const drive = /^[A-Za-z]:(?=[\\/])/u.exec(value)?.[0] ?? "";
  const parts = value.slice(drive.length).split(/(?<=[\\/])/u);
  const names = parts.map((part) => part.replace(/[\\/]$/u, ""));
  const isWhole = names.every(isPlainName);
  const known = names.findIndex((name) => !isPlainName(name) || !isCommonFolder(name));
  const front = drive + (isWhole ? parts : parts.slice(0, known)).join("");
  const more = front.length - PATH_CHARS;
  // With a way back up in the part that is not on the screen, the front part would name another place.
  const seen = value.slice(0, Math.min(front.length, PATH_CHARS));
  const unseen = value.slice(seen.search(/[^\\/]*$/u)); // from the start of the name that is cut
  if (seen !== value && /(?:^|[\\/])\.\.(?:$|[\\/])/u.test(unseen)) return NOT_SHOWN;
  const shown = printableName(more > 0 ? front.slice(0, PATH_CHARS) : front).replaceAll(" (", "(");
  const rest = more > 0 ? `... and ${more} more characters` : "";
  return `${shown}${rest}${isWhole ? "" : NOT_SHOWN}`;
}

/**
 * A word in one of the usual spellings, also with a short number or a year at its end: `data`, `README`, `MyApp`,
 * `python3`. Longer ones are as often a password.
 */
const WORD =
  /^(?:\p{Lu}{1,10}|\p{Lu}?[\p{Ll}\p{Lo}\p{M}]{0,15}|\p{Ll}{1,15}(?:\p{Lu}\p{Ll}{2,15})+|\p{Lu}\p{Ll}{1,15}(?:\p{Lu}\p{Ll}{2,15})+)\d{0,4}$/u;

/** A name in a path that is made of words and numbers, with the signs that stand between them. */
function isPlainName(name: string): boolean {
  if (name === "$HOME" || name === "${HOME}") return true;
  const words = name.split(/[ ._~+,()*-]/u);
  const isWord = (word: string): boolean =>
    /^\d{0,8}$/u.test(word) || (word.length <= 30 && WORD.test(word));
  if (!words.every(isWord)) return false;
  // A key in groups: four or more of one length.
  if (words.length > 3 && words[0]!.length > 3 && words.every((w) => w.length === words[0]!.length))
    return false;
  // A key with signs in it falls into short pieces, and into letters beside digits. A name has few of them.
  const isOdd = (word: string): boolean =>
    word !== "" && word.length < 4 && !/^(?:\p{Ll}+|\d+)$/u.test(word);
  const isMixed = (word: string): boolean => /\d/u.test(word) && /\p{L}/u.test(word);
  const few = (is: (word: string) => boolean): boolean =>
    words.length === 1 || words.filter(is).length * 2 <= words.length;
  return few(isOdd) && (name.length < 16 || few(isMixed));
}
