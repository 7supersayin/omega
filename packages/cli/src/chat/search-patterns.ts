/**
 * Search patterns in a command line that are no names of files.
 *
 * `.*` can stand for `.env`, so a line that holds it counts as one that may have read a secret. In `grep "export .* from"`
 * it stands for words in a file. It is left out only where that is sure: in the pattern of grep and its like, in the plain
 * replacement of sed, and in the code of python, node or a new file when nothing in it starts a program or lists files.
 * Everything else counts as before, also each pattern with a letter of a name in it (`.e*`). When a line holds something
 * that is not read here, or a command that is not known to do no more than it says, nothing of it is left out.
 */
import { regExpExec, regExpReplace, regExpTest } from "../own-fields.js";

interface Word {
  readonly raw: string;
  readonly start: number;
  /** The text of a word that is one text in quotes. */
  readonly inside?: string;
}
interface Command {
  readonly words: Word[];
  /** The text it gets with `<<'NAME'`. */
  here?: Word;
  /** Its output goes to the next command. */
  isPiped: boolean;
}

/**
 * The line with an `x` for each such pattern. `canName`: whether a text can stand for the name of a secret file.
 * `inTrusted`: the open folder is trusted. Only there the programs of {@link startsBeside} may stand beside a search, and the
 * words of {@link readsNoFile} are left out as well. `isKeptOut`: Omega keeps the files with secrets out of an ordinary search through
 * folders ({@link isOrdinarySearch}), so its pattern is read like that of any other search. Whoever asks so has to see to it that it does.
 */
export function withoutSearchPatterns(
  line: string,
  canName: (text: string) => boolean,
  inTrusted = false,
  isKeptOut = false,
): string {
  // A `$` that a row's end parts from its name is put together again by the shell only.
  const commands =
    line.length > LONGEST_LINE || line.includes("$\\\n") ? undefined : commandsOf(line);
  if (commands === undefined) return line;
  const changes: { readonly word: Word; readonly text: string }[] = [];
  const onlyWrites = commands.every(isWriting);
  const isStrict = commands.every(isKnown);
  const isWider = inTrusted && commands.every((command) => isKnownInTrusted(command, isKeptOut));
  if (!onlyWrites && !isStrict && !isWider) return line;
  const isAlone = commands.length === 1;
  const onlyShown = onlyShownOf(commands, isWider);
  for (const [at, command] of commands.entries()) {
    if (onlyWrites && command.here !== undefined && writesCode(command))
      change(command.here, IN_CODE);
    if (!onlyShown[at]) continue;
    if (isWider) for (const word of readsNoFile(command)) changes.push(word);
    // A file that is changed in place can be run by the next command.
    const pattern =
      isAlone ||
      command.words[0]!.raw !== "sed" ||
      !command.words.some(({ raw }) => regExpTest(IN_PLACE, raw))
        ? patternOf(command, canName)
        : undefined;
    if (pattern !== undefined) change(pattern, AT_THE_START_OF_A_WORD);
    // What the code writes can be run by a program beside it, so there it is read as before.
    const code = isStrict || onlyWrites ? codeOf(command) : undefined;
    if (code !== undefined && !reachesOut(code)) change(code, IN_CODE);
  }
  const parts: string[] = [];
  let from = 0;
  for (const { word, text } of changes.sort((a, b) => a.word.start - b.word.start)) {
    parts.push(line.slice(from, word.start), text);
    from = word.start + word.raw.length;
  }
  return parts.join("") + line.slice(from);

  function change(word: Word, form: RegExp): void {
    changes.push({ word, text: regExpReplace(word.raw, form, "x") });
  }
}

/** `process\.env` in the pattern of a search: the variables of a program, no file. */
const ENV_OF_A_PROGRAM = /\b(?:process|import\\?\.meta)\\\.env(?![\w-])/gu;
export const withoutEnvOfPrograms = (pattern: string): string =>
  regExpReplace(pattern, ENV_OF_A_PROGRAM, "x");

/** The line with an `x` for `process\.env` where it is what a search looks for, and the search is only shown. */
export function withoutEnvInSearches(line: string, isKeptOut = false): string {
  if (line.length > LONGEST_LINE || !line.includes("\\.env") || line.includes("$\\\n")) return line;
  const commands = commandsOf(line);
  if (commands === undefined || !commands.every((command) => isKnownInTrusted(command, isKeptOut)))
    return line;
  const onlyShown = onlyShownOf(commands, true);
  const parts: string[] = [];
  let from = 0;
  for (const [at, command] of commands.entries()) {
    // `-f` names a file with patterns, also as `-rf`.
    const takesFile = command.words.some(({ raw }) => regExpTest(/^(?:-\w*f|--file)/u, raw));
    if (!onlyShown[at] || takesFile || command.words[0]!.raw === "sed") continue;
    const pattern = patternOf(command, () => false);
    if (pattern === undefined) continue;
    parts.push(line.slice(from, pattern.start), withoutEnvOfPrograms(pattern.raw));
    from = pattern.start + pattern.raw.length;
  }
  return parts.join("") + line.slice(from);
}

/** `.*`, `.[a-z]*`, `.??*`: hidden names of any kind. With a letter of a name in it, or a folder before it, it counts as before. */
const ANY_HIDDEN_NAME = /^\.(?:\*|\?|\[(?:[!^]\.|a-z|A-Z|0-9)+\])+$/u;
/** `ls -d` prints names of this folder, as `ls -a` does, and opens none of them. */
function readsNoFile({ words, here }: Command): { readonly word: Word; readonly text: string }[] {
  if (words[0]!.raw !== "ls" || here !== undefined) return [];
  const isOnlyNames = words.some(({ raw }) => regExpTest(/^-[A-Za-z]*d[A-Za-z]*$/u, raw));
  return !isOnlyNames
    ? []
    : words
        .slice(1)
        .filter(({ raw }) => regExpTest(ANY_HIDDEN_NAME, raw))
        .map((word) => ({ word, text: "x" }));
}

/** A longer one is read as before. */
const LONGEST_LINE = 200_000;
const AT_THE_START_OF_A_WORD = /(?<=[\s;&|<>()={},/"'])\.\*/gu;
/** Behind a blank, a quote, a slash, a comma or a `<` it can be a file for a command: `"cat ./.*"`. */
const IN_CODE = /(?<=[;|>()=])\.\*/gu;
const REACHES_FILES_OR_PROGRAMS =
  /subprocess|popen|system|shell|exec|spawn|fork|glob|fnmatch|scandir|listdir|readdir|opendir|walk|iterdir|child_|__import__|import_module|importlib|getattr|globals\(|binding|eval|ctypes|\$`/iu;
const withoutExecOfPatterns = ({ raw }: Word): string =>
  regExpReplace(raw, /(?<=[^*\s])\/[dgimsuvy]*\.exec\(/gu, "/(");

const reachesOut = (code: Word): boolean =>
  regExpTest(REACHES_FILES_OR_PROGRAMS, withoutExecOfPatterns(code));

const SEARCHES = /^(?:[ef]?grep|rg|ag|ack)$/u;
/**
 * Options behind which the pattern can come. Not among them: `git grep -O` and `rg --pre` take a command, `ag -G` a pattern
 * for names of files, and with `-eK` the pattern was already there.
 */
const PLAIN_OPTION =
  /^(?:-(?!\w*[ef]\w)[A-FH-NP-Za-z]{1,8}\d*|\d+|--(?:colou?r|include|exclude|exclude-dir|line-number|ignore-case|no-heading|glob|type|hidden|no-ignore|files-with-matches|count|max-count|only-matching|extended-regexp|perl-regexp|fixed-strings|word-regexp|recursive|with-filename|no-filename|context|after-context|before-context|multiline|no-index|untracked|cached|invert-match|quiet)(?:=[^"'$]*)?)$/u;

/** The pattern of a search, or the plain replacement of sed. */
function patternOf({ words, here }: Command, canName: (text: string) => boolean): Word | undefined {
  if (here !== undefined) return undefined;
  const isGit = words[0]?.raw === "git" && words[1]?.raw === "grep";
  const program = isGit ? "grep" : words[0]!.raw;
  const isSed = program === "sed";
  if (!isSed && !regExpTest(SEARCHES, program)) return undefined;
  const pattern = words.slice(isGit ? 2 : 1).find(({ raw }) => !regExpTest(PLAIN_OPTION, raw));
  const text = pattern?.inside;
  if (text === undefined || text.startsWith("-")) return undefined;
  if (isSed) {
    const found = regExpExec(PLAIN_SED, text);
    if (found === null) return undefined;
    // What it puts into a file can be run by a later call.
    const isInPlace = words.some(({ raw }) => regExpTest(IN_PLACE, raw));
    return isInPlace && (found[2] ?? "").includes(".*") ? undefined : pattern;
  }
  // As one word it could still be the name of a file, for a program that takes another argument for the pattern.
  return canName(text) || canName(regExpReplace(text, /\\(.)/gsu, "$1")) ? undefined : pattern;
}

const LINE = String.raw`(?:\d+|\$|\/(?:[^/\\\n]|\\.)*\/)`;
/** Lines of a file, printed or left out, or one replacement: no `e`, which runs a command, and no `w`, which writes a file. */
const PLAIN_SED = new RegExp(
  String.raw`^\s*(?:${LINE}(?:,\s*${LINE})?)?\s*(?:[pdq=]|s([/|#,~@!])(?:(?!\1)[^\\\n]|\\.)*\1((?:(?!\1)[^\\\n]|\\.)*)\1[gpiI\d]*)\s*$`,
  "u",
);

/** The code that python or node gets in the line itself. */
function codeOf({ words, here }: Command): Word | undefined {
  if (!regExpTest(/^(?:python[\d.]*|node)$/u, words[0]!.raw)) return undefined;
  const option = /^-(?:-?[A-Za-z][\w-]*(?:=[\w-]+)?)?$/u;
  const args = words.slice(1);
  const at = args.findIndex(({ raw }) => !regExpTest(option, raw));
  // Behind a lone `-` stand words for the code itself.
  if (here !== undefined) return at === -1 || args[at - 1]?.raw === "-" ? here : undefined;
  return at > 0 &&
    regExpTest(/^(?:-[a-zA-Z]*[cep]|--eval|--print)$/u, args[at - 1]!.raw) &&
    args[at]!.inside !== undefined
    ? args[at]
    : undefined;
}

/** Whether the text goes into a file whose name says code that no shell runs. A script can have any other name, or none. */
const writesCode = ({ words }: Command): boolean =>
  words
    .slice(1)
    .filter(({ raw }) => !regExpTest(/^(?:>{1,2}|-a|\d?>\/dev\/null)$/u, raw))
    .every(({ raw }) =>
      regExpTest(
        /\.(?:[cm]?[jt]sx?|s?css|less|html?|vue|svelte|py|rb|php|go|rs|java|kt|swift|cs|[ch](?:pp|c)?)["']?$/iu,
        raw,
      ),
    );

/** A command that writes the text it gets into a file, or one beside it that runs nothing. */
const isWriting = ({ words, here, isPiped }: Command): boolean =>
  !isPiped &&
  regExpTest(
    here === undefined ? /^(?:mkdir|cd|touch|ls|pwd|wc)$/u : /^(?:cat|tee)$/u,
    words[0]!.raw,
  );

/**
 * For each command whether its output is only shown: it goes into no file, and what a pipe hands it to only shows it too. So
 * nothing takes it for the names of files or for commands.
 */
function onlyShownOf(commands: readonly Command[], isWider: boolean): boolean[] {
  const onlyShown: boolean[] = [];
  for (let at = commands.length - 1; at >= 0; at -= 1) {
    const { words, isPiped } = commands[at]!;
    const next = commands[at + 1];
    onlyShown[at] =
      !words.some(isToFile) &&
      (!isPiped || (next !== undefined && onlyShown[at + 1]! && shows(next, isWider)));
  }
  return onlyShown;
}

const isToFile = ({ raw, inside }: Word): boolean =>
  inside === undefined && raw.includes(">") && !regExpTest(/^(?:\d?>\/dev\/null|\d>&\d)$/u, raw);

const TAKES_WORDS = /^(?:cut|tr|[ef]?grep)$/u;
/** A word of `grep` without quotes that the shell takes as it stands: `grep -v _test`. */
const PLAIN_WORD = /^[\w./:,@%+][\w./:,@%+-]*$/u;
/** `cut -c1-200`, `cut -f2-,5`. */
const COLUMNS = /^-[bcf]\d*-?\d*(?:,\d*-?\d*)*$/u;
const shows = (command: Command, isWider: boolean): boolean => {
  const [program, ...args] = command.words;
  if (command.here !== undefined) return false;
  if (program!.raw === "sed")
    return args.every(
      ({ raw, inside }) =>
        regExpTest(/^-[nEr]+$/u, raw) || (inside !== undefined && regExpTest(PLAIN_SED, inside)),
    );
  return (
    regExpTest(/^(?:head|tail|sort|uniq|wc|cut|nl|tr|cat|[ef]?grep)$/u, program!.raw) &&
    args.every(({ raw, inside }) =>
      inside !== undefined
        ? regExpTest(TAKES_WORDS, program!.raw) && !inside.startsWith("-")
        : (regExpTest(/^(?:-[\w:,.]+|\d+|\d?>\/dev\/null|\d>&\d)$/u, raw) &&
            !(program!.raw === "sort" && raw.startsWith("-") && raw.includes("o"))) ||
          (isWider &&
            (program!.raw === "cut"
              ? regExpTest(COLUMNS, raw)
              : regExpTest(/^[ef]?grep$/u, program!.raw) && regExpTest(PLAIN_WORD, raw))),
    )
  );
};

const IN_PLACE = /^(?:-[A-Za-z]*i|--in-place)/u;
/**
 * Commands that define nothing and run no text of the line. With one that is not among them the line is read as before:
 * after `alias`, `PATH=…` or `name() { }` even `grep` can be another program.
 */
const DOES_NO_MORE =
  /^(?:cd|ls|pwd|echo|printf|mkdir|touch|test|\[|\[\[|true|false|sleep|wait|kill|rm|mktemp|date|curl|npm|pnpm|yarn|tsc|\}|done|fi)$/u;
const SETS_ONE =
  /^(?!(?:PATH|ENV|IFS|SHELLOPTS|GREP_OPTIONS|GIT_\w*|\w*PAGER|\w*EDITOR|BASH\w*|LD_\w*|DYLD_\w*|NODE_\w*|PYTHON\w*)=)[A-Za-z_]\w*=/u;

function isKnown(command: Command): boolean {
  const { words } = command;
  // `$_` is the last word of the command before.
  if (words.some(({ raw }) => raw.includes("$_") || raw.includes("${_"))) return false;
  const [first, second] = [words[0]!.raw, words[1]?.raw ?? ""];
  if (regExpTest(SETS_ONE, first)) return words.length === 1;
  // These can set a variable, `PATH` too.
  if (first === "printf" || first === "wait") {
    const plain = regExpReplace(second, /["'\\]/gu, "");
    if (plain.includes("$") || regExpTest(/^-[a-z]*[vp]/u, plain)) return false;
  }
  if (first === "set")
    return words.slice(1).every(({ raw }) => regExpTest(/^(?:-[euo]+|pipefail)$/u, raw));
  if (first === "git")
    return regExpTest(/^(?:grep|status|diff|log|show|ls-files|branch|rev-parse)$/u, second);
  if (first === "node" && second === "--check") return true;
  if (regExpTest(/^python[\d.]*$/u, first) && second === "-m")
    return words[2]?.raw === "http.server";
  const code = codeOf(command);
  if (code !== undefined) return !reachesOut(code);
  return (
    regExpTest(DOES_NO_MORE, first) ||
    regExpTest(SEARCHES, first) ||
    first === "sed" ||
    regExpTest(/^(?:head|tail|sort|uniq|wc|cut|nl|tr|cat)$/u, first)
  );
}

/**
 * Programs of a project beside a search. Each runs in a process of its own, so it cannot make `grep` another program, and it
 * takes none of the words that are left out. A closed list: nothing that runs a text of the line (`bash -c`, `npx -c`,
 * `find -exec`) is on it, and nothing that takes names from the command before, but to count.
 */
const PLAIN_ARGUMENT = /^(?!-(?:c|-call|-eval|e|p|-print|r|-require|-import|exec|toolexec|vettool)(?:=|$))[^$`(){}*?[\]~\\]*$/u;
const RUNS_A_TOOL = /^(?:playwright|vitest|jest|mocha|eslint|prettier|tsc|biome)$/u;
const MAX_BESIDE_TIMEOUT_WRAPPERS = 64;
function startsBeside(words: readonly Word[]): boolean {
  let current = words;
  let depth = 0;
  while (current.length > 0 && current[0]!.raw === "timeout") {
    if (++depth > MAX_BESIDE_TIMEOUT_WRAPPERS) return false;
    const duration = current[1]?.raw ?? "";
    if (current.length <= 2 || !regExpTest(/^\d+[smh]?$/u, duration)) return false;
    current = current.slice(2);
  }
  if (current.length === 0) return false;
  const [first, second] = [current[0]!.raw, current[1]?.raw ?? ""];
  if (first === "xargs")
    return regExpTest(/^wc(?: -[lwc])*$/u, current.slice(second === "-0" ? 2 : 1).map(({ raw }) => raw).join(" "));
  if (first === "find")
    return !current.some(({ raw }) => regExpTest(/^-(?:exec|ok|delete|fprint|fls|files0-from)/u, raw) || raw.includes("$"));
  // A quoted word can hold what a plain one cannot, so there is none.
  if (!current.slice(1).every(({ raw, inside }) => inside === undefined && regExpTest(PLAIN_ARGUMENT, raw))) return false;
  if (first === "go") return regExpTest(/^(?:build|test|vet|version|list)$/u, second);
  if (first === "node") return regExpTest(/^(?:-v|--version)$/u, second) && current.length === 2;
  return first === "npx" && regExpTest(RUNS_A_TOOL, second);
}

/**
 * A search through folders comes to `.env` too, whatever it looks for, unless it takes only files of code. Its line is read as
 * before, so nothing that marks today stops to do so because of what is passed over here.
 */
const ONLY_CODE =
  /^--include=(["']?)\*[\w-]*\.(?:[cm]?[jt]sx?|s?css|html?|vue|svelte|py|rb|php|go|rs|java|kt|swift|cs|[ch](?:pp|c)?|sql|md)\1$/u;
function searchesEverywhere({ words }: Command): boolean {
  const first = words[0]!.raw;
  if (first === "git") return words[1]?.raw === "grep";
  if (!regExpTest(SEARCHES, first)) return false;
  if (!regExpTest(/^[ef]?grep$/u, first)) return true;
  // As the shell hands them over. `-R` follows links, and with `--exclude` in front `--include` takes every other file too.
  const plain = words.map(({ raw }) => regExpReplace(raw, /["'\\]/gu, ""));
  if (plain.some((word) => regExpTest(/^(?:\$|-\w*[RS]|--(?:der|exclude(?!-dir)))/u, word))) return true;
  const isDeep = plain.some((word) => regExpTest(/^(?:-\w*[rd]|--(?:rec|di))/u, word));
  const only = words.filter((_, at) => plain[at]!.startsWith("--inc"));
  return isDeep && (only.length === 0 || !only.every(({ raw }) => regExpTest(ONLY_CODE, raw)));
}

/** The options of such a search, as they are written: with a quote or a backslash in one the shell can make another of it. */
const OF_AN_ORDINARY_SEARCH: Readonly<Record<string, RegExp>> = {
  grep: /^(?:-[niEFGclvwoqHhsr]+|--color(?:=\w+)?|--exclude-dir=[\w.*-]+)$/u,
  rg: /^-[nilcwFSvosH]+$/u,
};
/**
 * `grep -rn 'a.*b' src`, `rg -n 'process\.env' src`: a search through folders in the plain form into which Omega puts its own exclusions.
 * Not among them: one that follows links (`-R`), one with exclusions of its own (`--exclude`), which count beside an `--include` in an
 * order of their own, one that takes its patterns from a file, and one with a word that only the shell knows.
 */
function isOrdinarySearch({ words, here }: Command): boolean {
  const options = OF_AN_ORDINARY_SEARCH[words[0]!.raw];
  if (options === undefined || here !== undefined) return false;
  return words.slice(1).every(({ raw }) => {
    const plain = regExpReplace(raw, /["'\\]/gu, "");
    if (plain.startsWith("$")) return false;
    return !plain.startsWith("-") || regExpTest(options, raw) || (words[0]!.raw === "grep" && regExpTest(ONLY_CODE, raw));
  });
}

function isKnownInTrusted(command: Command, isKeptOut = false): boolean {
  if (searchesEverywhere(command) && !(isKeptOut && isOrdinarySearch(command))) return false;
  if (isKnown(command)) return true;
  const { words, here } = command;
  if (here !== undefined || words.some(({ raw }) => raw.includes("$_") || raw.includes("${_"))) return false;
  if (words[0]!.raw === "export") return words.length > 1 && words.slice(1).every(({ raw }) => regExpTest(SETS_ONE, raw));
  return startsBeside(words);
}

/** Words in front of a command. */
const LEADS_IN = /^(?:if|elif|then|else|do|while|until|!|\{)$/u;
/** The end of several commands, whose output can go on together; and what takes the output of all that follow. */
const ENDS_A_GROUP = /^(?:\}|done|fi|esac)$/u;
const TAKES_ALL = /^(?:exec|function|coproc|case)$/u;

/** The commands of a line, or undefined when it holds something that is not read here. */
function commandsOf(line: string): Command[] | undefined {
  const commands: Command[] = [];
  let command: Command = { words: [], isPiped: false };
  let here: { readonly name: string; readonly of: Command } | undefined;
  let start = -1;
  let quoted: string | undefined;
  let isRead = true;
  const rows = `${line}\n`;
  const endWord = (end: number): void => {
    if (start === -1) return;
    const raw = line.slice(start, end);
    const isOneText = quoted !== undefined && raw.length === quoted.length + 2;
    if (command.words.length > 0 || isOneText || !regExpTest(LEADS_IN, raw))
      command.words.push({ raw, start, ...(isOneText ? { inside: quoted! } : {}) });
    start = -1;
    quoted = undefined;
  };
  const endCommand = (isPiped: boolean): void => {
    command.isPiped = isPiped;
    const first = command.words[0]?.raw ?? "";
    if (regExpTest(TAKES_ALL, first)) isRead = false;
    if (regExpTest(ENDS_A_GROUP, first) && (isPiped || command.words.length > 1)) isRead = false;
    if (first !== "") commands.push(command);
    command = { words: [], isPiped: false };
  };
  for (let at = 0; isRead && at < line.length; at += 1) {
    const sign = line[at]!;
    const next = line[at + 1];
    if (sign === "`") return undefined;
    // For the shell a backslash at the end of a row and the end itself are not there.
    if (sign === "\\" && next === "\n") {
      at += 1;
      continue;
    }
    if (sign === "$" && next === "{") {
      const end = endOfVariable(line, at);
      if (end === undefined) return undefined;
      if (start === -1) start = at;
      at = end;
      continue;
    }
    if ((sign === "$" || sign === "<" || sign === ">") && next === "(") {
      // What a command inside prints becomes words of this one. It stays in the line as it is.
      const end = endOfInner(line, at + 1);
      if (end === undefined) return undefined;
      if (start === -1) start = at;
      at = end;
    } else if (sign === "'" || sign === '"') {
      const end = endOfQuote(line, at);
      if (end === undefined) return undefined;
      if (start === -1) start = at;
      quoted = line.slice(at + 1, end);
      if (sign === '"' && quoted.includes("$(")) quoted = undefined;
      at = end;
    } else if (sign === "\\") {
      if (start === -1) start = at;
      at += 1;
    } else if (sign === "#" && start === -1) {
      const end = line.indexOf("\n", at);
      at = (end === -1 ? line.length : end) - 1;
    } else if (sign === "<" && next === "<") {
      const mark = regExpExec(
        /^<<(['"])([A-Za-z_]\w*)\1(?=[\s;&|)]|$)/u,
        line.slice(at, at + 80).replace(/^<<[ \t]+/u, "<<"),
      );
      if (mark === null || here !== undefined || command.here !== undefined) return undefined;
      endWord(at);
      at = line.indexOf(mark[1]!, line.indexOf(mark[1]!, at) + 1);
      here = { name: mark[2]!, of: command };
    } else if (sign === "\n") {
      endWord(at);
      endCommand(false);
      if (here === undefined) continue;
      const end = rows.indexOf(`\n${here.name}\n`, at);
      if (end === -1) return undefined;
      here.of.here = { raw: line.slice(at, end), start: at };
      at = end + here.name.length;
      here = undefined;
    } else if (sign === ";" || sign === "|" || (sign === "&" && line[at - 1] !== ">")) {
      if (sign === "&" && next === ">") return undefined;
      endWord(at);
      const isDouble = next === sign;
      endCommand(sign === "|" && !isDouble);
      if (isDouble) at += 1;
    } else if (sign === "(" || sign === ")") {
      // `name()` and `list=( )` are no group, and the output of a group can go on.
      if (sign === "(" && (start !== -1 || command.words.length > 0)) return undefined;
      if (sign === ")" && !regExpTest(/^\s*(?:$|[;&\n]|\|\|)/u, line.slice(at + 1, at + 40)))
        return undefined;
      endWord(at);
      endCommand(false);
    } else if (sign === " " || sign === "\t") endWord(at);
    else if (start === -1) start = at;
  }
  if (here !== undefined) return undefined;
  endWord(line.length);
  endCommand(false);
  return isRead ? commands : undefined;
}

/** Where a `${NAME}` ends; undefined with a quote or a backslash in it, which the shell reads by rules of its own. */
function endOfVariable(line: string, at: number): number | undefined {
  const found = regExpExec(/^\$\{[\w@*#!?$:+.,/%^~[\] -]{0,200}\}/u, line.slice(at, at + 210));
  return found === null ? undefined : at + found[0].length - 1;
}

/** Where the quote at `open` ends; undefined when it stays open. */
function endOfQuote(line: string, open: number): number | undefined {
  if (line[open] === "'") {
    const end = line.indexOf("'", open + 1);
    return end === -1 || line[open - 1] === "$" ? undefined : end;
  }
  for (let at = open + 1; at < line.length; at += 1) {
    if (line[at] === "\\") at += 1;
    else if (line[at] === '"') return at;
    else if (line[at] === "`") return undefined;
    else if (line[at] === "$" && line[at + 1] === "{") {
      const end = endOfVariable(line, at);
      if (end === undefined) return undefined;
      at = end;
    } else if (line[at] === "$" && line[at + 1] === "(") {
      const end = endOfInner(line, at + 1);
      if (end === undefined) return undefined;
      at = end;
    }
  }
  return undefined;
}

/** Where the `(` at `open` ends, on the same line of the text; undefined when that is not sure. */
function endOfInner(line: string, open: number, depth = 0): number | undefined {
  // `$(( ))` can set a variable.
  if (depth > 3 || line[open + 1] === "(") return undefined;
  for (let at = open + 1; at < line.length; at += 1) {
    const sign = line[at]!;
    if (sign === ")") return at;
    if (sign === "\n" || sign === "`" || sign === "#" || (sign === "<" && line[at + 1] === "<"))
      return undefined;
    if (sign === "\\") at += 1;
    else if (sign === "$" && line[at + 1] === "{") {
      const end = endOfVariable(line, at);
      if (end === undefined) return undefined;
      at = end;
    } else if (sign === "'") {
      const end = line.indexOf("'", at + 1);
      if (end === -1) return undefined;
      at = end;
    } else if (sign === '"') {
      const end = endOfInnerQuote(line, at, depth);
      if (end === undefined) return undefined;
      at = end;
    } else if (sign === "(") {
      const end = endOfInner(line, at, depth + 1);
      if (end === undefined) return undefined;
      at = end;
    }
  }
  return undefined;
}

function endOfInnerQuote(line: string, open: number, depth: number): number | undefined {
  for (let at = open + 1; at < line.length; at += 1) {
    if (line[at] === "\\") at += 1;
    else if (line[at] === '"') return at;
    else if (line[at] === "`" || line[at] === "\n") return undefined;
    else if (line[at] === "$" && line[at + 1] === "{") {
      const end = endOfVariable(line, at);
      if (end === undefined) return undefined;
      at = end;
    } else if (line[at] === "$" && line[at + 1] === "(") {
      const end = endOfInner(line, at + 1, depth + 1);
      if (end === undefined) return undefined;
      at = end;
    }
  }
  return undefined;
}
