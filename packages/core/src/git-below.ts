/**
 * Git commands of a line that work in another repository than the one of the open folder: `cd code/shop && git config …` in a chat
 * that was opened in the folder above. sandbox-git-work.ts reads and runs only those of the open folder itself. Here nothing is run
 * and nothing is refused: it is said what a person should read before a yes. An everyday `git add`, `git commit` or new branch says
 * nothing, unless it takes a file that holds secrets.
 */
import { homedir } from "node:os";
import path from "node:path";
import { gitActOf, type GitWord, gitWord } from "./git-commands.js";
import { storeOf } from "./git-store.js";
import { regExpExec, regExpReplace, regExpTest } from "./own-fields.js";
import {
  COULD_NOT_LOOK,
  GIT,
  leadsToAnotherComputer,
  real,
  repositoryOf,
  secretsStaged,
  secretsTaken,
  settingsOf,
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
const MAKES_REPOSITORY = /\bgit\b[^;&|\n]*\s(?:init|clone)\b/;
/** Programs that only print or look for their words. */
const ONLY_SPEAKS = /^(?:\[|cat|echo|grep|head|ls|man|printf|rg|tail|test|wc|which)$/;
const GOES_ELSEWHERE = /^(?:cd|pushd|popd)$/;
/** For a line that is not read here. */
const REMOTE_WRITE_WORDS = "add|set-url|set-branches|set-head|rename|remove|rm|prune|update";
const SUBMODULE_WRITE_WORDS =
  "add|set-url|set-branch|init|deinit|update|sync|absorbgitdirs|foreach";
const MAY_BE_MORE = new RegExp(
  `\\bgit\\b[^;&|\\n]*?\\s(?:config\\s|remote\\s+(?:${REMOTE_WRITE_WORDS})\\b|submodule\\s+(?:${SUBMODULE_WRITE_WORDS})\\b|(?:commit|tag)\\b[^;&|\\n]*\\s(?:-[a-zA-Z]*[SsuCc]\\b|--(?:amend|gpg-sign|sign|local-user|author|date|reset-author|reuse-message|reedit-message)\\b))|\\bGIT_(?:AUTHOR|COMMITTER|CONFIG)\\w*=`,
);

const NOT_READ = "Omega cannot read which settings or signatures this line changes";
const SIGNS = "this signs with a key of yours";
const NAMES_OTHERS = "this names another person or another time than git would";
const MORE = "this has more than the usual options";
/** Settings that name a program which `git add`, `git commit` or `git tag` starts. */
const STARTS =
  /^(?:core\.fsmonitor|filter\..+\.(?:clean|smudge|process)|trailer\..+\.(?:command|cmd))$/;
/** Git opens an editor for a text that the line does not give. */
const GIVES_TEXT = /^(?:-[a-zA-Z]*[mF]|--(?:message|file|no-edit)(?:=|$))/;
/** The same, where git signs; and settings for one branch, of which nobody asked git what they hold. */
const STARTS_TO_SIGN =
  /^(?:gpg\.(?:.+\.)?program|gpg\.ssh\.defaultkeycommand|includeif\.onbranch:.*)$/;
const SWITCHES_SIGNING_ON = /^(?:commit\.gpgsign|tag\.(?:gpgsign|forcesignannotated))$/;
const IS_OFF = /^(?:|false|no|off|0)$/i;
/** Not a program of the project: a switch for git's own, and what `git lfs install` writes. */
const IS_USUAL =
  /^(?:|true|false|yes|no|on|off|0|1|git-lfs (?:clean|smudge|filter-process)(?: --(?: %f)?)?)$/i;

type Words = readonly (GitWord | undefined)[];
/** A line on its way from command to command. */
interface Line {
  readonly text: string;
  /** What a variable of the line may hold: `D=code/shop`, `for d in a b`. */
  readonly holds: Map<string, readonly string[]>;
  /** Every folder that it has been in: `cd -` and `popd` go back to one of them. */
  readonly seen: Set<string>;
  /** It may be in so many folders that nobody looks at them all. */
  hasTooMany: boolean;
}
/** Each `cd` in a loop multiplies the folders; no line of an ordinary day comes near this. */
const MOST_PLACES = 32;
const LONGEST_LOOK_MS = 5_000;
const TOO_MANY = "this works in more folders than Omega can look at";
const CHANGES_SOMETHING = new RegExp(
  `\\bgit\\b[^;&|\\n]*\\s(?:add|stage|commit|tag|config|remote\\s+(?:${REMOTE_WRITE_WORDS})\\b|submodule\\s+(?:${SUBMODULE_WRITE_WORDS})\\b|(?:am|cherry-pick|commit-tree|merge|pull|rebase|revert)\\b[^;&|\\n]*\\s(?:-S|--gpg-sign))`,
);
interface Found {
  readonly says: Set<string>;
  /** Until when git is asked, in milliseconds of `performance.now()`: a person waits for all places of a line together. */
  readonly until: number;
  /** Told of each repository that git is asked about. */
  readonly onLook: () => void;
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
  onLook: () => void = () => undefined,
): readonly string[] {
  const top = real(root);
  const start = real(cwd);
  if (top === undefined || start === undefined) return [];
  const found: Found = {
    says: new Set(),
    holds,
    until: performance.now() + LONGEST_LOOK_MS,
    onLook,
    isBelow: false,
  };
  const places = { known: [start], isLost: false };
  const shell = argv[0]?.split(/[\\/]/).at(-1) ?? "";
  if (argv.length === 3 && regExpTest(SHELL, shell) && /^-l?c$/.test(argv[1]!))
    readLine(argv[2]!, top, places, found, 0);
  else {
    const line = { text: "", holds: new Map(), seen: new Set<string>(), hasTooMany: false };
    readCommand(argv.map(gitWord), argv, line, top, places, found, 0);
  }
  return found.isBelow ? [...found.says] : [];
}

function readLine(line: string, top: string, start: Places, found: Found, depth: number): void {
  if (!/\bgit\b/.test(line)) return;
  const steps = depth > 3 || line.length > 100_000 ? undefined : stepsOf(line);
  if (steps === undefined) {
    if (!regExpTest(MAY_BE_MORE, line)) return;
    found.says.add(NOT_READ);
    found.isBelow ||=
      start.isLost || storeOf(top) === undefined || regExpTest(/\s-C\s|\b(?:cd|pushd)\b/, line);
    return;
  }
  let places = start;
  const all: Line = { text: line, holds: new Map(), seen: new Set(start.known), hasTooMany: false };
  for (const step of steps) {
    // Omega looks no further, so the person has to: such a line never runs because nobody looked.
    all.hasTooMany ||= performance.now() > found.until;
    if (all.hasTooMany) break;
    const isOne = step.commands.length === 1 && !step.odd && step.before !== "||";
    for (const { words, places: spans } of step.commands) {
      const raws = spans.map(([from, to]) => line.slice(from, to));
      noteVariables(words, raws, all);
      const moved = placesAfter(words, raws, places, all);
      // In brackets, behind a pipe or a `||` the line may be back, or never have gone.
      if (moved !== undefined) places = isOne ? moved : bothOf(places, moved, all);
      else readCommand(words, raws, all, top, places, found, depth);
      for (const place of places.known) all.seen.add(place);
    }
  }
  if (!all.hasTooMany || !regExpTest(CHANGES_SOMETHING, line)) return;
  found.says.add(TOO_MANY);
  found.isBelow = true;
}

/** `D=code/shop` and `for d in a b`: what the variable may hold from then on. */
function noteVariables(words: Words, raws: readonly string[], line: Line): void {
  const note = (name: string, values: readonly (string | undefined)[]): void => {
    const known = values.filter((value) => value !== undefined);
    line.hasTooMany ||= known.length > MOST_PLACES;
    // One value that nobody knows, and the name says nothing any more.
    if (known.length < values.length) line.holds.delete(name);
    else line.holds.set(name, [...new Set([...(line.holds.get(name) ?? []), ...known])]);
  };
  const literal = (word: GitWord | undefined): string | undefined =>
    word === undefined || /[*?[{]/.test(word.text) ? undefined : withHome(word.text);
  const at = words[0]?.text === "for" ? 0 : words.findIndex((word) => word?.text === "for");
  if (at >= 0 && words[at + 2]?.text === "in")
    return note(words[at + 1]?.text ?? "", words.slice(at + 3).map(literal));
  for (const [n, raw] of raws.entries()) {
    const [, name] = regExpExec(/^(\w+)=/, raw) ?? [];
    if (name === undefined) return;
    const text = words[n]?.text;
    const value = raw.slice(name.length + 1);
    note(name, [text === undefined ? inHome(value) : withHome(text.slice(name.length + 1))]);
  }
}
const withHome = (text: string): string =>
  regExpReplace(text, /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, () => homedir());
/** `~/x`, `"$HOME/x"`: a word that only the shell knows, but for the home folder in front of it. */
const inHome = (raw: string): string | undefined => {
  const text = withHome(regExpReplace(raw, /["']/g, ""));
  return path.isAbsolute(text) && !/[$`*?[{]/.test(text) ? text : undefined;
};

/** The folders that a word may name for a line in `dirs`. Undefined when only the shell knows. */
function placesOf(
  word: GitWord | undefined,
  raw: string,
  dirs: readonly string[],
  line: Line,
): readonly string[] | undefined {
  const plain = regExpReplace(raw, /["']/g, "");
  const [, name, rest = ""] =
    word === undefined ? (regExpExec(/^\$\{?(\w+)\}?((?:\/.*)?)$/, plain) ?? []) : [];
  let texts: readonly string[] | undefined;
  if (word !== undefined) texts = [word.text, withHome(word.text)];
  else if (/^\$\((?:git rev-parse --show-toplevel|pwd)\)$/.test(plain))
    texts = plain.includes("pwd") ? dirs : dirs.map((dir) => repositoryAt(dir) ?? dir);
  else if (inHome(raw) !== undefined) texts = [inHome(raw)!];
  else if (name === "PWD") texts = dirs.map((dir) => `${dir}${rest}`);
  else if (name !== undefined) texts = line.holds.get(name)?.map((value) => `${value}${rest}`);
  if (texts === undefined || texts.some((text) => /[$`*?[]/.test(text))) return undefined;
  // Behind a link `cd ..` goes back to where the link lies, and git looks from where it leads.
  const all = new Set<string>();
  for (const dir of dirs)
    for (const text of texts) {
      if (all.size > MOST_PLACES) break;
      const place = path.resolve(dir, text);
      all.add(place).add(real(place) ?? place);
    }
  return atMost(all, line);
}
const repositoryAt = (dir: string): string | undefined => repositoryOf(path.parse(dir).root, dir);

const bothOf = (one: Places, other: Places, line: Line): Places => ({
  known: atMost(new Set([...one.known, ...other.known]), line),
  isLost: one.isLost || other.isLost,
});
/** `known`, or none and a word about it in `line` when there are too many. */
function atMost(known: ReadonlySet<string>, line: Line): readonly string[] {
  line.hasTooMany ||= known.size > MOST_PLACES;
  return line.hasTooMany ? [] : [...known];
}
/** Where the line is after `cd X`, whatever stands in front of it, such as `if`. Undefined for a command that goes nowhere. */
function placesAfter(
  words: Words,
  raws: readonly string[],
  { known, isLost }: Places,
  line: Line,
): Places | undefined {
  const at = words.findIndex((word) => word !== undefined && regExpTest(GOES_ELSEWHERE, word.text));
  if (at < 0 || words.slice(0, at).some((word) => word !== undefined && !isGrammar(word.text)))
    return undefined;
  const verb = words[at]!.text;
  const [to, ...more] = words.slice(at + 1);
  if (verb === "popd" || (more.length === 0 && to?.text === "-"))
    return { known: atMost(line.seen, line), isLost };
  if (words.length === at + 1) return verb === "cd" ? { known: [homedir()], isLost } : undefined;
  const isPlain = more.length === 0 && to?.text.startsWith("-") !== true;
  const next = isPlain ? placesOf(to, raws[at + 1] ?? "", known, line) : undefined;
  return next === undefined ? { known, isLost: true } : { known: next, isLost };
}
const isGrammar = (word: string): boolean =>
  /^(?:if|then|elif|else|while|until|do|!|\{|command|builtin)$/.test(word);

function readCommand(
  words: Words,
  raws: readonly string[],
  line: Line,
  top: string,
  places: Places,
  found: Found,
  depth: number,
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
  const effectivePlaces = placesAfterEnv(words, raws, places, line);
  if (readFindExec(words, raws, line, top, effectivePlaces, found, depth)) return;
  const nested = words.findIndex((word) => regExpTest(/^-[a-z]*c$/, word?.text ?? ""));
  if (nested > 0 && words.slice(0, nested).some((word) => isShell(word))) {
    const inside = words[nested + 1]?.text;
    if (inside !== undefined) readLine(inside, top, effectivePlaces, found, depth + 1);
    return;
  }
  // Behind `env`, `timeout 5`, `then` or `xargs` it is git all the same.
  const from = words.findIndex((word) => word !== undefined && regExpTest(GIT, word.text));
  if (from < 0) return;
  const isElsewhere = has(PLACE_IN_FRONT);
  // `… | xargs git add`: the files come from the command before.
  const isFed = words.slice(0, from).some((word) => word?.text === "xargs");
  const own = [...words.slice(from), ...(isFed ? [undefined] : [])];
  const all = isElsewhere
    ? [undefined]
    : [...effectivePlaces.known, ...(effectivePlaces.isLost ? [undefined] : [])];
  for (const dir of all) {
    line.hasTooMany ||= performance.now() > found.until;
    if (!line.hasTooMany) readGit(own, raws.slice(from), line, top, dir, found);
  }
}

const IS_FIND = /^(?:.*\/)?find$/;
const IS_FIND_EXEC = /^-(?:exec|execdir|ok|okdir)$/;
const FIND_PRE_FLAG = /^-(?:[HLPEXsx]|O\d)$/;
const FIND_PRE_TAKES = /^-[Df]$/;

/** Treat git invoked under `find -exec` / `find -execdir` as running in an unknown folder (plus any named start dirs). */
function readFindExec(
  words: Words,
  raws: readonly string[],
  line: Line,
  top: string,
  places: Places,
  found: Found,
  depth: number,
): boolean {
  const findAt = words.findIndex((word) => word !== undefined && regExpTest(IS_FIND, word.text));
  if (findAt < 0) return false;
  if (
    words
      .slice(0, findAt)
      .some((word) => isShell(word) || (word !== undefined && regExpTest(GIT, word.text)))
  ) {
    return false;
  }
  const hasExec = words
    .slice(findAt + 1)
    .some((word) => word !== undefined && regExpTest(IS_FIND_EXEC, word.text));
  if (!hasExec) return false;
  let at = findAt + 1;
  const startDirs = new Set<string>();
  while (at < words.length) {
    const text = words[at]?.text;
    if (text === undefined) break;
    if (regExpTest(FIND_PRE_FLAG, text)) {
      at += 1;
    } else if (regExpTest(FIND_PRE_TAKES, text)) {
      if (text === "-f" && at + 1 < words.length) {
        for (const resolved of placesOf(words[at + 1], raws[at + 1] ?? "", places.known, line) ??
          [])
          startDirs.add(resolved);
      }
      at += 2;
    } else {
      break;
    }
  }
  while (at < words.length) {
    const text = words[at]?.text;
    if (text !== undefined && /^(?:-.|[(!]$)/.test(text)) break;
    for (const resolved of placesOf(words[at], raws[at] ?? "", places.known, line) ?? [])
      startDirs.add(resolved);
    at += 1;
  }
  const execPlaces: Places = { known: atMost(startDirs, line), isLost: true };
  for (let i = at; i < words.length; i += 1) {
    const text = words[i]?.text;
    if (text === undefined || !regExpTest(IS_FIND_EXEC, text)) continue;
    const clauseStart = i + 1;
    let clauseEnd = clauseStart;
    while (clauseEnd < words.length) {
      const item = words[clauseEnd]?.text;
      if (item === ";" || item === "+") break;
      clauseEnd += 1;
    }
    const clauseWords = words
      .slice(clauseStart, clauseEnd)
      .map((word) =>
        word !== undefined && word.text.includes("{}") && !regExpTest(/\s/, word.text)
          ? undefined
          : word,
      );
    const clauseRaws = raws.slice(clauseStart, clauseEnd);
    if (clauseWords.length > 0) {
      readCommand(clauseWords, clauseRaws, line, top, execPlaces, found, depth);
    }
    i = clauseEnd;
  }
  return true;
}

const IS_ENV = /^(?:.*\/)?env$/;
/** Follow `env -C <dir>` / `env --chdir=<dir>` / `env --chdir <dir>` before the wrapped command. */
function placesAfterEnv(words: Words, raws: readonly string[], start: Places, line: Line): Places {
  const envAt = words.findIndex((word) => word !== undefined && regExpTest(IS_ENV, word.text));
  if (envAt < 0) return start;
  let current = start;
  for (let i = envAt + 1; i < words.length; i += 1) {
    const word = words[i];
    const text = word?.text;
    if (text === undefined) continue;
    if (text === "--") break;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(text)) continue;
    if (!text.startsWith("-")) break;
    const chdirEq = regExpExec(/^--chdir=(.*)$/, text);
    if (chdirEq !== null) {
      const target = chdirEq[1]!;
      const rawArg = regExpReplace(raws[i] ?? "", /^--chdir=/, "");
      const next = placesOf(gitWord(target), rawArg, current.known, line);
      current =
        next === undefined
          ? { known: current.known, isLost: true }
          : { known: next, isLost: current.isLost };
      continue;
    }
    if (text === "--chdir" || /^-[a-zA-Z0]*C$/.test(text)) {
      i += 1;
      const next = placesOf(words[i], raws[i] ?? "", current.known, line);
      current =
        next === undefined
          ? { known: current.known, isLost: true }
          : { known: next, isLost: current.isLost };
      continue;
    }
    const shortC = regExpExec(/^-[a-zA-Z0]*C(.+)$/, text);
    if (shortC !== null) {
      const target = shortC[1]!;
      const rawArg = regExpReplace(raws[i] ?? "", /^-[a-zA-Z0]*C/, "");
      const next = placesOf(gitWord(target), rawArg, current.known, line);
      current =
        next === undefined
          ? { known: current.known, isLost: true }
          : { known: next, isLost: current.isLost };
      continue;
    }
    if (/^(?:-[uS]|--(?:unset|split-string|argv0))$/.test(text)) i += 1;
  }
  return current;
}

/** One git command that starts in `dir`; undefined where nobody can say which folder that is. */
function readGit(
  words: Words,
  raws: readonly string[],
  line: Line,
  top: string,
  dir: string | undefined,
  found: Found,
): void {
  let at = 1;
  let targets: readonly string[] | undefined = dir === undefined ? undefined : [dir];
  for (; words[at]?.text.startsWith("-") === true; at += 1) {
    const option = words[at]!.text;
    if (regExpTest(LEADS_ELSEWHERE, option)) targets = undefined;
    if (!regExpTest(TAKES_NEXT, option)) continue;
    at += 1;
    if (option !== "-C") continue;
    targets =
      targets === undefined ? undefined : placesOf(words[at], raws[at] ?? "", targets, line);
  }
  const verb = words[at]?.text;
  if (verb === undefined) return;
  for (const target of targets ?? [undefined]) {
    line.hasTooMany ||= performance.now() > found.until;
    if (line.hasTooMany) break;
    readAt(words, verb, at, target === undefined ? undefined : (real(target) ?? target), {
      top,
      makesOne: regExpTest(MAKES_REPOSITORY, line.text),
      found,
    });
  }
}

/** The same command for one place; undefined where nobody can say which one that is. */
function readAt(
  words: Words,
  verb: string,
  at: number,
  place: string | undefined,
  {
    top,
    makesOne,
    found,
  }: { readonly top: string; readonly makesOne: boolean; readonly found: Found },
): void {
  const repository = place === undefined ? undefined : repositoryAt(place);
  if (repository === top) return;
  // In a folder without a repository git fails, but for the settings of all projects. One that is not there yet may bring one.
  const isEmpty = place !== undefined && repository === undefined && real(place) !== undefined;
  const texts = words.map((word) => word?.text ?? "");
  // `git config -f shop/.git/config …` needs no repository either.
  const namesFile = verb === "config" && texts.some((text) => /^(?:-f|--fi)/.test(text));
  if (isEmpty && !makesOne && !namesFile && !isForAll(texts)) return;
  // A word that only the shell knows: for `git add` it may be every file.
  const unknown = verb === "add" || verb === "stage" ? "." : "x";
  const own = words.map((word) => word ?? gitWord(unknown));
  const where = { repository, place, top, holds: found.holds };
  if (repository !== undefined && /^(?:add|stage|commit|tag)$/.test(verb)) found.onLook();
  const said = [
    ...saysOf(verb, own, at, where),
    ...takesSecrets(verb, own, at, where),
    ...startsPrograms(verb, own, repository),
  ];
  for (const text of said) {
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
  if (verb === "remote") return changesRemote(rest) ? ["this changes the remotes of git"] : [];
  if (verb === "submodule")
    return changesSubmodule(rest) ? ["this changes the submodules of git"] : [];
  if (regExpTest(MAKES_COMMITS, verb))
    return rest.some((text) => regExpTest(/^(?:-S|--gpg-sign)/, text)) ? [SIGNS] : [];
  if (verb !== "commit" && verb !== "tag") return [];
  const root = where.repository ?? where.top;
  const act = gitActOf(words, { root, cwd: root, paths: [], names: [] });
  // `git tag` alone lists them.
  if (act !== undefined && (act.name === undefined || act.isEveryday === true)) return [];
  // Signing that the settings switched on is what the person chose for every commit here: the line adds nothing to it.
  return reasonOf(verb, words.slice(1, at), withoutTexts(rest));
}

/** The options of `git commit` or `git tag` without the texts that they are given: `-m "--amend"` is a message. */
function withoutTexts(words: readonly string[]): readonly string[] {
  const all: string[] = [];
  for (let at = 0; at < words.length && words[at] !== "--"; at += 1) {
    all.push(words[at]!);
    if (regExpTest(TAKES_TEXT, words[at]!)) at += 1;
  }
  return all;
}
const TAKES_TEXT = /^(?:-[a-zA-Z]*[mF]|--(?:message|file|cleanup|trailer|template|fixup|squash))$/;

/** The files with secrets that `git add` or `git commit` takes, as the card of the open folder's own repository says it. */
function takesSecrets(
  verb: string,
  words: readonly GitWord[],
  at: number,
  { repository, place, holds }: Place,
): string[] {
  if (place === undefined || !/^(?:add|stage|commit)$/.test(verb)) return [];
  // Without a repository there is none to take them yet, and none to ask. Where nobody can say which one it is, it stays as it was.
  const store = repository === undefined ? undefined : storeOf(repository);
  if (repository === undefined || store === undefined) return [];
  if (leadsToAnotherComputer(store, repository)) return [];
  const plain = [words[0]!, ...words.slice(at)];
  const where = { root: repository, cwd: place, paths: [], names: [] };
  // With an option that is not known here it may take whatever is there.
  const most = verb === "commit" ? ["git", "commit", "-a"] : ["git", "add", ":/"];
  const act = gitActOf(plain, where) ?? gitActOf(most.map(gitWord), where)!;
  const secret = { paths: [], names: [], holds };
  const added = verb === "commit" ? [] : secretsTaken(act, secret, repository);
  const staged = secretsStaged(act, secret, repository);
  const along = verb === "commit" ? secretsTaken(act, secret, repository) : [];
  // A list that git could not give in time names no file, and nobody is asked about each `git add` of a large project.
  const isFile = (file: string): boolean => file !== COULD_NOT_LOOK;
  const into = [...new Set([...added, ...staged])].filter(isFile);
  const changed = along.filter((file) => isFile(file) && !into.includes(file));
  return [
    ...(into.length === 0 ? [] : [`this takes ${someOf(into)} into git`]),
    ...(changed.length === 0 ? [] : [`this takes your changes of ${someOf(changed)} along`]),
  ];
}

/**
 * The programs that the settings of the repository ITSELF name for this command. A folder that was copied or unpacked with its `.git`
 * brings them along. What the person's own settings name is theirs.
 */
function startsPrograms(
  verb: string,
  words: readonly GitWord[],
  repository: string | undefined,
): string[] {
  if (repository === undefined || !/^(?:add|stage|commit|tag)$/.test(verb)) return [];
  if (verb === "tag") {
    const act = gitActOf(words, { root: repository, cwd: repository, paths: [], names: [] });
    if (act !== undefined && act.name === undefined) return [];
  }
  const store = storeOf(repository);
  if (store === undefined || leadsToAnotherComputer(store, repository)) return [];
  const settings = settingsOf(repository);
  if (settings === undefined) return [];
  const own = settings.filter(({ isOwn }) => isOwn);
  const signs =
    /^(?:commit|tag)$/.test(verb) &&
    (own.some(({ key }) => key.startsWith("includeif.onbranch:")) ||
      settings.some(
        ({ key, value }) => regExpTest(SWITCHES_SIGNING_ON, key) && !regExpTest(IS_OFF, value),
      ));
  const isMade = verb === "commit" || words.some(({ text }) => /^(?:-a|--annotate)$/.test(text));
  const asksForText = isMade && !words.some(({ text }) => regExpTest(GIVES_TEXT, text));
  const keys = own.flatMap(({ key, value }) =>
    (asksForText && key === "core.editor" && value !== "") ||
    (regExpTest(STARTS, key) && !regExpTest(IS_USUAL, value)) ||
    (signs && regExpTest(STARTS_TO_SIGN, key) && value !== "")
      ? [key]
      : [],
  );
  return [...new Set(keys)].map((key) => `a setting of this repository starts a program (${key})`);
}

const isForAll = (words: readonly string[]): boolean =>
  words.some((text) => text === "--global" || text === "--system");
/** What a commit or a tag does beyond the everyday. Git takes the first letters of an option for all of it: `--amen`. */
function reasonOf(verb: string, front: readonly GitWord[], rest: readonly string[]): string[] {
  const has = (letters: RegExp, ...names: readonly string[]): boolean =>
    rest.some((text) => {
      const long = regExpExec(/^--([a-z][a-z-]*)(?:=|$)/, text)?.[1];
      return long === undefined
        ? regExpTest(letters, text)
        : long.length > 1 && names.some((name) => name.startsWith(long));
    });
  const isTag = verb === "tag";
  if (isTag ? has(/^-[a-zA-Z]*[su]/, "sign", "local-user") : has(/^-[a-zA-Z]*S/, "gpg-sign"))
    return [SIGNS];
  if (isTag) return front.length > 0 && isForOthers(front) ? [NAMES_OTHERS] : [];
  if (has(NO_LETTER, "amend")) return ["this writes your last commit anew"];
  const others = ["author", "date", "reset-author", "reuse-message", "reedit-message"];
  if (has(/^-[a-zA-Z]*[Cc]/, ...others) || isForOthers(front)) return [NAMES_OTHERS];
  return front.some(({ text }) => /^-c/.test(text)) ? [MORE] : [];
}
const NO_LETTER = /^$/;
const isForOthers = (front: readonly GitWord[]): boolean =>
  front.some(({ text }) => regExpTest(/^user\./i, text));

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

const REMOTE_READ_ONLY_FLAGS = /^(?:-v|--verbose|-h|--help)$/;
const REMOTE_READ_SUBS = /^(?:get-url|show)$/;
function changesRemote(words: readonly string[]): boolean {
  const sub = words.find((word) => !word.startsWith("-"));
  if (sub === undefined) return words.some((word) => !regExpTest(REMOTE_READ_ONLY_FLAGS, word));
  return !regExpTest(REMOTE_READ_SUBS, sub);
}

const SUBMODULE_READ_ONLY_FLAGS = /^(?:-q|--quiet|--cached|--recursive|-h|--help)$/;
const SUBMODULE_READ_SUBS = /^(?:status|summary)$/;
function changesSubmodule(words: readonly string[]): boolean {
  const sub = words.find((word) => !word.startsWith("-"));
  if (sub === undefined) return words.some((word) => !regExpTest(SUBMODULE_READ_ONLY_FLAGS, word));
  return !regExpTest(SUBMODULE_READ_SUBS, sub);
}
