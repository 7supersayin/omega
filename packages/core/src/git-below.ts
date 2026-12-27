/**
 * Git commands of a line that work in another repository than the one of the open folder: `cd code/shop && git config …` in a chat
 * that was opened in the folder above. sandbox-git-work.ts reads and runs only those of the open folder itself. Here nothing is run
 * and nothing is refused: it is said what a person should read before a yes. An everyday `git add`, `git commit` or new branch says
 * nothing, unless it takes a file that holds secrets.
 */
import path from "node:path";
import { gitActOf, type GitWord, gitWord } from "./git-commands.js";
import { storeOf } from "./git-store.js";
import { regExpTest } from "./own-fields.js";
import {
  COULD_NOT_LOOK,
  GIT,
  leadsToAnotherComputer,
  real,
  repositoryOf,
  secretsStaged,
  secretsTaken,
  SHELL,
  someOf,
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
  /** Whether a file, by its way from the top of its repository, holds secrets. */
  readonly holds: (file: string) => boolean;
  /** One of them works in another repository, or in one that nobody can tell from here. */
  isBelow: boolean;
}

/** Every folder in which a line may be at one of its commands. */
interface Places {
  readonly known: readonly string[];
  /** It may be in still another one that nobody can tell from here. */
  readonly isLost: boolean;
}

/**
 * What a person should read before a yes to the git commands of `argv` in other repositories. Empty when there is nothing. `holds`:
 * whether a file, by its way from the top of its repository, holds secrets.
 */
export function gitBelow(
  argv: readonly string[],
  root: string,
  cwd: string,
  holds: (file: string) => boolean,
): readonly string[] {
  const top = real(root);
  const start = real(cwd);
  if (top === undefined || start === undefined) return [];
  const found: Found = { says: new Set(), holds, isBelow: false };
  const places = { known: [start], isLost: false };
  const shell = argv[0]?.split(/[\\/]/).at(-1) ?? "";
  if (argv.length === 3 && regExpTest(SHELL, shell) && /^-l?c$/.test(argv[1]!))
    readLine(argv[2]!, top, places, found, 0);
  else readCommand(argv.map(gitWord), top, places, found, 0);
  return found.isBelow ? [...found.says] : [];
}

function readLine(line: string, top: string, start: Places, found: Found, depth: number): void {
  if (!/\bgit\b/.test(line)) return;
  const steps = depth > 3 || line.length > 100_000 ? undefined : stepsOf(line);
  if (steps === undefined) {
    if (!regExpTest(MAY_BE_MORE, line)) return;
    found.says.add(NOT_READ);
    found.isBelow ||= storeOf(top) === undefined || regExpTest(/\s-C\s|\b(?:cd|pushd)\b/, line);
    return;
  }
  let places = start;
  for (const step of steps) {
    const isOne = step.commands.length === 1 && !step.odd && step.before !== "||";
    for (const { words } of step.commands) {
      const moved = placesAfter(words, places);
      // In brackets, behind a pipe or a `||` the line may be back, or never have gone.
      if (moved !== undefined) places = isOne ? moved : bothOf(places, moved);
      else readCommand(words, top, places, found, depth);
    }
  }
}

const bothOf = (one: Places, other: Places): Places => ({
  known: [...new Set([...one.known, ...other.known])],
  isLost: one.isLost || other.isLost,
});
/** Where the line is after `cd X`, whatever stands in front of it, such as `if`. Undefined for a command that goes nowhere. */
function placesAfter(words: Words, { known, isLost }: Places): Places | undefined {
  const at = words.findIndex((word) => word !== undefined && regExpTest(GOES_ELSEWHERE, word.text));
  if (at < 0 || words.slice(0, at).some((word) => word !== undefined && !isGrammar(word.text)))
    return undefined;
  const [to, ...more] = words.slice(at + 1);
  const isPlain =
    words[at]!.text === "cd" &&
    to !== undefined &&
    more.length === 0 &&
    !/^[-~]|[*?[]/.test(to.text);
  if (!isPlain) return { known, isLost: true };
  // Behind a link `cd ..` goes back to where the link lies, and git looks from where it leads.
  const next = known.flatMap((dir) => {
    const place = path.resolve(dir, to.text);
    return [place, real(place) ?? place];
  });
  return { known: [...new Set(next)], isLost };
}
const isGrammar = (word: string): boolean =>
  /^(?:if|then|elif|else|while|until|do|!|\{|command|builtin)$/.test(word);

function readCommand(words: Words, top: string, places: Places, found: Found, depth: number): void {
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
    if (line !== undefined) readLine(line, top, places, found, depth + 1);
    return;
  }
  // Behind `env`, `timeout 5`, `then` or `xargs` it is git all the same.
  const from = words.findIndex((word) => word !== undefined && regExpTest(GIT, word.text));
  if (from < 0) return;
  const isElsewhere = has(PLACE_IN_FRONT);
  const own = words.slice(from);
  const all = isElsewhere ? [undefined] : [...places.known, ...(places.isLost ? [undefined] : [])];
  for (const dir of all) readGit(own, top, dir, found);
}

/** One git command that starts in `dir`; undefined where nobody can say which folder that is. */
function readGit(words: Words, top: string, dir: string | undefined, found: Found): void {
  let at = 1;
  let target = dir;
  for (; words[at]?.text.startsWith("-") === true; at += 1) {
    const option = words[at]!.text;
    if (regExpTest(LEADS_ELSEWHERE, option)) target = undefined;
    if (!regExpTest(TAKES_NEXT, option)) continue;
    at += 1;
    if (option !== "-C") continue;
    const to = words[at]?.text;
    target = target === undefined || to === undefined ? undefined : path.resolve(target, to);
  }
  const verb = words[at]?.text;
  if (verb === undefined) return;
  const place = target === undefined ? undefined : (real(target) ?? target);
  const repository = place === undefined ? undefined : repositoryOf(path.parse(place).root, place);
  if (repository === top) return;
  // A word that only the shell knows: for `git add` it may be every file.
  const unknown = verb === "add" || verb === "stage" ? "." : "x";
  const own = words.map((word) => word ?? gitWord(unknown));
  const where = { repository, place, top, holds: found.holds };
  for (const text of [...saysOf(verb, own, at, where), ...takesSecrets(verb, own, at, where)]) {
    found.isBelow = true;
    found.says.add(text);
  }
}

const isShell = (word: GitWord | undefined): boolean =>
  regExpTest(SHELL, word?.text.split("/").at(-1) ?? "");
interface Place {
  readonly repository: string | undefined;
  /** Where git starts. */
  readonly place: string | undefined;
  readonly holds: (file: string) => boolean;
  readonly top: string;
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
  // Signing that the settings switched on is what the person chose for every commit here: the line adds nothing to it.
  return act?.isEveryday === true ? [] : [reasonOf(verb, words.slice(1, at), rest)];
}

/** The files with secrets that `git add` or `git commit` takes, as the card of the open folder's own repository says it. */
function takesSecrets(
  verb: string,
  words: readonly GitWord[],
  at: number,
  { repository, place, holds }: Place,
): string[] {
  if (!/^(?:add|stage|commit)$/.test(verb)) return [];
  if (place === undefined) return [`this takes ${COULD_NOT_LOOK} into git`];
  // Without a repository there is none to take them yet, and none to ask.
  const store = repository === undefined ? undefined : storeOf(repository);
  if (repository === undefined || store === undefined) return [];
  if (leadsToAnotherComputer(store, repository)) return [];
  const plain = [words[0]!, ...words.slice(at)];
  const act = gitActOf(plain, { root: repository, cwd: place, paths: [], names: [] });
  if (act === undefined) return [`this takes ${COULD_NOT_LOOK} into git`];
  const secret = { paths: [], names: [], holds };
  const added = verb === "commit" ? [] : secretsTaken(act, secret, repository);
  const staged = secretsStaged(act, secret, repository);
  const along = verb === "commit" ? secretsTaken(act, secret, repository) : [];
  const into = [...new Set([...added, ...staged])];
  const changed = along.filter((file) => !into.includes(file));
  return [
    ...(into.length === 0 ? [] : [`this takes ${someOf(into)} into git`]),
    ...(changed.length === 0 ? [] : [`this takes your changes of ${someOf(changed)} along`]),
  ];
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
  return /^(?:set|unset|edit|rename-section|remove-section)$/.test(action) || plain.length > 1;
}
