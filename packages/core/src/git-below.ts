/**
 * Git commands of a line that work in another repository than the one of the open folder: `cd code/shop && git config …` in a chat
 * that was opened in the folder above. sandbox-git-work.ts reads and runs only those of the open folder itself. Here nothing is run
 * and nothing is refused: it is said what a person should read before a yes. An everyday `git add`, `git commit` or new branch says
 * nothing.
 */
import path from "node:path";
import { gitActOf, type GitWord, gitWord } from "./git-commands.js";
import { storeOf } from "./git-store.js";
import { regExpTest } from "./own-fields.js";
import {
  folderAfter,
  GIT,
  leadsToAnotherComputer,
  real,
  repositoryOf,
  settingsOf,
  SHELL,
  signsBySetting,
  stepsOf,
} from "./sandbox-git-work.js";

/** Options of git itself that take the next word. */
const TAKES_NEXT =
  /^(?:-[Cc]|--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source|exec-path))$/;
const LEADS_ELSEWHERE = /^--(?:git-dir|work-tree)(?:=|$)/;
/** What git takes from the environment in place of its options. `GIT_PAGER=cat` and the like change nothing that lasts. */
const NAMES_IN_FRONT = /^GIT_(?:AUTHOR|COMMITTER)_\w+\+?=/;
const SETTINGS_IN_FRONT = /^GIT_CONFIG\w*\+?=/;
const PLACE_IN_FRONT = /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE)\+?=/;
/** Commands that make a commit from others: signed only when the line says so. */
const MAKES_COMMITS = /^(?:am|cherry-pick|commit-tree|merge|pull|rebase|revert)$/;
/** Programs that only print or look for their words. */
const ONLY_SPEAKS = /^(?:\[|cat|echo|grep|head|ls|man|printf|rg|tail|test|wc|which)$/;
const GOES_ELSEWHERE = /^(?:cd|pushd|popd)$/;
/** For a line that is not read here. */
const MAY_BE_MORE =
  /\bgit\b[^;&|\n]*?\s(?:config\s|(?:commit|tag)\b[^;&|\n]*\s(?:-[a-zA-Z]*[SsuCc]\b|--(?:amend|gpg-sign|sign|local-user|author|date|reset-author|reuse-message|reedit-message)\b))|\bGIT_(?:AUTHOR|COMMITTER|CONFIG)\w*=/;

const NOT_READ = "Omega cannot read which settings or signatures this line changes";
const SIGNS = "this signs with a key of yours";
const NAMES_OTHERS = "this names another person or another time than git would";
const MORE = "this has more than the usual options";

type Words = readonly (GitWord | undefined)[];
interface Found {
  readonly says: Set<string>;
  /** One of them works in another repository, or in one that nobody can tell from here. */
  isBelow: boolean;
}

/** What a person should read before a yes to the git commands of `argv` in other repositories. Empty when there is nothing. */
export function gitBelow(argv: readonly string[], root: string, cwd: string): readonly string[] {
  const top = real(root);
  const start = real(cwd);
  if (top === undefined || start === undefined) return [];
  const found: Found = { says: new Set(), isBelow: false };
  const shell = argv[0]?.split(/[\\/]/).at(-1) ?? "";
  if (argv.length === 3 && regExpTest(SHELL, shell) && /^-l?c$/.test(argv[1]!))
    readLine(argv[2]!, top, start, found, 0);
  else readCommand(argv.map(gitWord), top, start, found, 0, new Set());
  return found.isBelow ? [...found.says] : [];
}

function readLine(
  line: string,
  top: string,
  start: string | undefined,
  found: Found,
  depth: number,
): void {
  if (!/\bgit\b/.test(line)) return;
  const steps = depth > 3 || line.length > 100_000 ? undefined : stepsOf(line);
  if (steps === undefined) {
    if (!regExpTest(MAY_BE_MORE, line)) return;
    found.says.add(NOT_READ);
    found.isBelow ||= storeOf(top) === undefined || regExpTest(/\s-C\s|\b(?:cd|pushd)\b/, line);
    return;
  }
  /** Undefined: nobody can say where the line is. */
  let dir = start;
  const branched = new Set<string>();
  for (const step of steps) {
    const moved = dir === undefined ? undefined : folderAfter(step, dir, path.parse(dir).root);
    if (typeof moved === "string") {
      dir = moved;
      continue;
    }
    const goes = step.commands.some(({ words }) =>
      words.some((word) => word !== undefined && regExpTest(GOES_ELSEWHERE, word.text)),
    );
    if (moved === null || goes) dir = undefined;
    for (const { words } of step.commands) readCommand(words, top, dir, found, depth, branched);
  }
}

/** `branched`: the repositories in which the line has made or changed a branch before. */
function readCommand(
  words: Words,
  top: string,
  dir: string | undefined,
  found: Found,
  depth: number,
  branched: Set<string>,
): void {
  const has = (sets: RegExp): boolean =>
    words.some((word) => word !== undefined && regExpTest(sets, word.text));
  for (const [sets, says] of [
    [NAMES_IN_FRONT, NAMES_OTHERS],
    [SETTINGS_IN_FRONT, MORE],
  ] as const) {
    if (!has(sets)) continue;
    found.says.add(says);
    found.isBelow = true;
  }
  if (regExpTest(ONLY_SPEAKS, words[0]?.text ?? "")) return;
  const nested = words.findIndex((word) => regExpTest(/^-[a-z]*c$/, word?.text ?? ""));
  if (nested > 0 && words.slice(0, nested).some((word) => isShell(word))) {
    const line = words[nested + 1]?.text;
    if (line !== undefined) readLine(line, top, dir, found, depth + 1);
    return;
  }
  // Behind `env`, `timeout 5`, `then` or `xargs` it is git all the same.
  const from = words.findIndex((word) => word !== undefined && regExpTest(GIT, word.text));
  if (from < 0) return;
  const own = words.slice(from).map((word) => word ?? gitWord("x"));
  let at = 1;
  let target = dir;
  let isElsewhere = has(PLACE_IN_FRONT);
  for (; own[at]?.text.startsWith("-") === true; at += 1) {
    const option = own[at]!.text;
    isElsewhere ||= regExpTest(LEADS_ELSEWHERE, option);
    if (!regExpTest(TAKES_NEXT, option)) continue;
    at += 1;
    if (option !== "-C") continue;
    const to = words[from + at]?.text;
    target = target === undefined || to === undefined ? undefined : path.resolve(target, to);
  }
  const verb = own[at]?.text;
  if (verb === undefined) return;
  const place = target === undefined || isElsewhere ? undefined : (real(target) ?? target);
  const repository = place === undefined ? undefined : repositoryOf(path.parse(place).root, place);
  if (/^(?:checkout|switch|branch)$/.test(verb)) branched.add(repository ?? "");
  if (repository === top) return;
  const says = saysOf(verb, own, at, { repository, top, branched });
  if (says.length === 0) return;
  found.isBelow = true;
  for (const text of says) found.says.add(text);
}

const isShell = (word: GitWord | undefined): boolean =>
  regExpTest(SHELL, word?.text.split("/").at(-1) ?? "");
interface Place {
  readonly repository: string | undefined;
  readonly top: string;
  readonly branched: ReadonlySet<string>;
}

function saysOf(verb: string, words: readonly GitWord[], at: number, where: Place): string[] {
  const rest = words.slice(at + 1).map(({ text }) => text);
  if (verb === "config")
    return changesSettings(rest)
      ? [`this changes the settings of git${isForAll(rest) ? " for all your projects" : ""}`]
      : [];
  if (regExpTest(MAKES_COMMITS, verb))
    return rest.some((text) => regExpTest(/^(?:-S|--gpg-sign)/, text)) ? [SIGNS] : [];
  if (verb !== "commit" && verb !== "tag") return [];
  const root = where.repository ?? where.top;
  const act = gitActOf(words, { root, cwd: root, paths: [], names: [] });
  // `git tag` alone lists them.
  if (act !== undefined && act.name === undefined) return [];
  if (act !== undefined && act.says.length > 0) return [...act.says];
  if (act?.isEveryday !== true) return [reasonOf(verb, words.slice(1, at), rest)];
  return signs(verb, root, where.branched) ? [SIGNS] : [];
}

const isForAll = (words: readonly string[]): boolean =>
  words.some((text) => text === "--global" || text === "--system");
function reasonOf(verb: string, front: readonly GitWord[], rest: readonly string[]): string {
  const signing =
    verb === "tag" ? /^(?:-[a-zA-Z]*[su]|--sign|--local-user)/ : /^(?:-[a-zA-Z]*S|--gpg-sign)/;
  if (rest.some((text) => regExpTest(signing, text))) return SIGNS;
  const names = /^(?:-[Cc]|--(?:author|date|reset-author|reuse-message|reedit-message))/;
  return rest.some((text) => regExpTest(names, text)) ||
    front.some(({ text }) => regExpTest(/^user\./i, text))
    ? NAMES_OTHERS
    : MORE;
}

/** By the settings of the repository; where there is none yet, by those of the person. */
function signs(verb: string, root: string, branched: ReadonlySet<string>): boolean {
  const store = storeOf(root);
  if (store !== undefined && leadsToAnotherComputer(store, root)) return false;
  const isOnNewBranch = branched.has(root) || branched.has("");
  return signsBySetting([`git ${verb}`], settingsOf(root) ?? [], isOnNewBranch);
}

/** Of `git config`, the options that take the next word, those that only show something, and those that say where or how. */
const VALUE_OF_CONFIG = /^(?:-f|--(?:file|blob|type|default|comment|value|url))$/;
const SHOWS_SETTINGS =
  /^(?:-l|--(?:list|get|get-all|get-regexp|get-urlmatch|get-color|get-colorbool))$/;
const ONLY_SAYS_HOW =
  /^(?:-z|--(?:global|system|local|worktree|null|name-only|show-origin|show-scope|show-names|includes|no-includes|bool|int|bool-or-int|bool-or-str|path|expiry-date|no-type|all|regexp|fixed-value)|--(?:file|blob|type|default|value|url)=.*)$/;
/** Whether `git config` with these words writes: `git config user.name` only shows the name. An option not known here counts as one. */
export function changesSettings(words: readonly string[]): boolean {
  const plain: string[] = [];
  let shows = false;
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (regExpTest(SHOWS_SETTINGS, word)) shows = true;
    else if (regExpTest(VALUE_OF_CONFIG, word)) at += 1;
    else if (!word.startsWith("-") || word === "-") plain.push(word);
    else if (!regExpTest(ONLY_SAYS_HOW, word)) return true;
  }
  const [action = ""] = plain;
  if (shows || action === "get" || action === "list") return false;
  return (
    /^(?:set|unset|edit|rename-section|remove-section)$/.test(action) || plain.length > 1
  );
}
