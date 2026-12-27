/**
 * What the exit code of a command line says. A `grep` that finds nothing ends with 1, and so does a `diff` of two files that
 * differ: that is an answer and no failure. The code belongs to one command of the line, and it is told as an answer only where
 * it can come from nothing else.
 *
 * This file stands in @omega/core and in @omega/cli, letter for letter: `exit-code-of-line.test.ts` compares them.
 */
import { regExpExec, regExpReplace, regExpTest } from "./own-fields.js";

/** `2>&1`, `> out.txt`: where a command writes, not what it does. */
const OUTPUT_GOES = /(?:\b\d|&)?>>?[ \t]*(?:&\d|[^\s;|&<>()]+)/gu;
export const withoutOutput = (command: string): string => command.replace(OUTPUT_GOES, "").trim();

/** Whether the exit code of `line` speaks for all of it: one command, or each one ran only because the one in front went well. */
export const speaksForAll = (line: string): boolean =>
  !regExpTest(/[;|\n`]|\$\(|(?<!&)&(?!&)|(?:^|\s)!\s/u, withoutOutput(line));

/**
 * `well`: code 0. `found nothing`, `is different` and `is not so`: the answer of a search, a comparison or a check, and nothing
 * failed. `unclear`: such an answer, or a failure of another command of the line. `failed`: everything else.
 */
export type EndOfLine =
  "well" | "failed" | "unclear" | "found nothing" | "is different" | "is not so";

type Answer = Extract<EndOfLine, "found nothing" | "is different" | "is not so">;

interface Command {
  readonly words: readonly string[];
  /** What stands in front of it: `&&`, `||`, `|`, `;`, `&`, a line break; empty for the first one. */
  readonly joined: string;
  /** Its output goes into a file, which can fail by itself. */
  readonly writes: boolean;
  /** What it says of errors is thrown away: `2>/dev/null`. */
  readonly isSilent: boolean;
  /** What it prints is thrown away: `> /dev/null`. */
  readonly isMute: boolean;
  /** Its errors go where its output goes: `2>&1`. */
  readonly isTogether: boolean;
  /** What it prints goes into the next command. */
  readonly isPiped: boolean;
  /** Nobody sees what it says of errors: it is thrown away, or it goes into the pipe with the rest, `2>&1 |`. */
  readonly isUnheard: boolean;
  /** The text in the line that it reads: `<<EOF`. */
  readonly text?: string;
  /** Where it stands in the line. */
  readonly from: number;
  readonly to: number;
}

/** What is known of the output of a line. Who does not know it leaves it out. */
export interface Said {
  /** All of it, with what stands on stderr. Undefined when it is not whole. */
  readonly printed?: string | undefined;
  /** What stands on stderr: the line there that names something wrong, or an empty text when no line does. Undefined: nothing. */
  readonly errors?: string | undefined;
  /** A line somewhere else names something wrong. It can also be a text that the line was to show. */
  readonly blames: boolean;
}

/**
 * What `code` says of `line`. An answer is told only when no other command of the line can have failed, or when nothing in the
 * output speaks of it.
 */
export function endOfLine(line: string, code: number, said?: Said): EndOfLine {
  const end = endByCode(line, code, said?.printed);
  if (end === "well" || end === "failed") return end;
  const names = (said?.errors ?? "") !== "";
  if (end === "unclear") return names || said?.blames === true ? "failed" : "unclear";
  const lost = lostEnds(line);
  const { programs, looks, unseen } = lost;
  if (!programs && !looks && !lost.unsure) return end;
  if (said === undefined) return "unclear";
  const unsure = lost.unsure || lost.onStdout.some((name) => said.printed?.includes(name));
  // `ls *.css; grep x a.txt`: that something is not there is no failure either.
  if (names) return programs && !regExpTest(SAID_BY_LOOK, said.errors!) ? "failed" : "unclear";
  if (unseen) return said.blames ? "failed" : "unclear";
  if (programs && said.blames) return looks ? "unclear" : "failed";
  // `npm audit; grep x a.txt`: "3 vulnerabilities" is bad news, too, and nobody knows the words of every program. `./deploy.sh; grep
  // -c ERROR log.txt`: a program can also fail without a word.
  if (lost.tells) return "unclear";
  return said.errors === undefined && !unsure ? end : "unclear";
}

const SAID_BY_LOOK =
  /^(?:ls|cat|head|tail|stat|file|find|wc|du|jq|grep|rg|awk|sed|sort|cut|tree|readlink|realpath): /u;

/** What the code alone says. `printed` tells whether a command in front, such as `cd`, has worked. */
function endByCode(line: string, code: number, printed: string | undefined): EndOfLine {
  if (code === 0) return "well";
  // The programs below say 1 for "no"; `ls` says 2 on Linux. Every other code is an error of theirs, too.
  if (code !== 1 && code !== 2 && code !== FROM_XARGS) return "failed";
  const commands = commandsOf(line);
  const last = commands?.at(-1);
  if (code === FROM_XARGS)
    return last !== undefined && nameOf(last.words[0]!) === "xargs" && holdsAnswer(last.words)
      ? "unclear"
      : "failed";
  if (commands === undefined || last === undefined)
    return code === 1 && regExpTest(NAMES_ONE, line) && !regExpTest(ENDS_ITSELF, line)
      ? "unclear"
      : "failed";
  const own = withoutHandingOn(commands);
  if (own.some(({ words }) => CONTROL.has(words[0]!)))
    return code === 1 &&
      own.some(({ words }) => holdsAnswer(words)) &&
      !regExpTest(ENDS_ITSELF, line)
      ? "unclear"
      : "failed";
  const ends = canEndTheLine(own)
    .filter((command) => !hasWorked(command, printed))
    .map((command) => endOfCommand(command, code, printed));
  if (ends.length === 0 || ends.every((end) => end === "failed")) return "failed";
  if (ends.some((end) => end === "failed" || end === "unclear") || canEndEarly(own))
    return "unclear";
  return new Set(ends).size === 1 ? ends[0]! : "is not so";
}

/** What `xargs` ends with when a command that it started did not end well. */
const FROM_XARGS = 123;
/** `grep -q x a.txt || { echo missing; exit 1; }`: whoever wrote it calls that a failure. */
const ENDS_ITSELF = /(?:^|[\s;&|({])(?:exit|return)\s+[1-9]/u;

/** The other commands of a line whose exit code is only that of its last search or check: how they ended is not in it. */
interface LostEnds {
  /** Some of them do a piece of work, which can fail; also the writing of a file. */
  readonly programs: boolean;
  /** Some only show what is there: what they print is a text and no word of their own. */
  readonly looks: boolean;
  /**
   * What a program among them says is not seen: `npx tsc | grep a.ts`, `node a.js > out.txt; grep x out.txt`. Or it has failed for
   * sure, whatever it said: `node a.js || grep x a.txt`.
   */
  readonly unseen: boolean;
  /**
   * The answer can be about nothing, and nobody was told: `cat log.txt 2>&1 | grep x` without a log, `cd shop 2>/dev/null; grep x a.txt`
   * without a shop.
   */
  readonly unsure: boolean;
  /** How the errors begin of those that say them on stdout: `cat log.txt 2>&1; grep x a.txt`. */
  readonly onStdout: readonly string[];
  /** A program can have failed without a word on stderr. */
  readonly tells: boolean;
}

function lostEnds(line: string): LostEnds {
  const all = commandsOf(line);
  const onStdout: string[] = [];
  if (all === undefined) {
    const lost = { programs: true, looks: true, unseen: false, unsure: false, tells: true };
    return { ...lost, onStdout };
  }
  const commands = withoutHandingOn(all);
  const known = new Set(canEndTheLine(commands));
  // `grep x a.txt > no/such/file` ends with 1 when the file cannot be written.
  let programs = [...known].some(({ writes }) => writes);
  let [looks, unseen, unsure, tells] = [false, false, false, false];
  /** The last command of the pipe that this one stands in. */
  let end: Command | undefined;
  /** `A || B`, `A && C || B`, where the code is that of B: it ran because something in front of it had failed. */
  let hasFailed = false;
  for (let at = commands.length - 1; at >= 0; at -= 1) {
    const command = commands[at]!;
    const joined = commands[at + 1]?.joined;
    if (joined === "||") hasFailed ||= known.has(end!);
    else if (joined !== "|" && joined !== "&&") hasFailed = false;
    if (joined !== "|") end = command;
    if (command.words.some(hidesErrorsInside)) unsure = true;
    const program = nameOf(command.words[0]!);
    // `out=$(./deploy.sh)`: how that ended is in no exit code either.
    if (!known.has(command) && command.words.some((word) => regExpTest(/\$\(|`/u, word)))
      unsure = true;
    if (known.has(command) || (!command.writes && regExpTest(ENDS_WELL, program))) continue;
    if (onlyLooks(command)) {
      looks = true;
      // `cat a.txt 2>/dev/null; grep x b.txt`: whoever wrote it knows that a.txt may be missing, and the search is about b.txt.
      const isApart = command.isSilent && !known.has(end!) && !regExpTest(GOES_TO, program);
      if (command.isUnheard && !isApart) unsure = true;
      if (command.isTogether) onStdout.push(program === "git" ? "fatal: " : `${program}: `);
    } else {
      programs = true;
      if (command.isUnheard || command.writes || hasFailed) unseen = true;
      const how = howItFails(command);
      if (how === "on stderr") continue;
      if (how === "with its code") unseen = true;
      tells = true;
      if (command.isPiped || command.isMute) unseen = true;
    }
  }
  return { programs, looks, unseen, unsure, onStdout, tells };
}

/** `files=$(ls shop 2>/dev/null)`: what went wrong inside is told to nobody. */
function hidesErrorsInside(word: string): boolean {
  const from = word.search(/\$\(|`/u);
  return from >= 0 && regExpTest(/2>|&>|\|&/u, word.slice(from));
}

const GOES_TO = /^(?:cd|pushd|popd)$/u;

/**
 * How a program tells that it has failed. `on stderr`: always there, whatever it prints, as `cp`, `git add` and a script in the line
 * itself do. `as it likes`: also in what it prints. `with its code`: a script in the line that can end itself, perhaps without a word.
 */
function howItFails({ words, text }: Command): "on stderr" | "as it likes" | "with its code" {
  const own = withoutFront(words);
  const program = nameOf(own[0] ?? "");
  // `timeout 5 cp a b`: what is cut off says nothing.
  const front = words.slice(0, words.length - own.length);
  if (front.some((word) => regExpTest(/^g?timeout$/u, nameOf(word)))) return "as it likes";
  if (endsByItself(program, own)) return "as it likes";
  if (regExpTest(SAYS_ITS_NAME, program)) return "on stderr";
  if (program === "git") return regExpTest(GIT_ALOUD, own[1] ?? "") ? "on stderr" : "as it likes";
  const isInLine = own.some((word) => regExpTest(/^(?:-[a-zA-Z0-9]*[ce]|--eval)$/u, word));
  const script = `${own.slice(1).join("\n")}\n${text ?? ""}`;
  if (regExpTest(RUNS_SCRIPTS, program) && (isInLine || text !== undefined)) {
    if (regExpTest(ENDS_ITSELF_THERE, script)) return "with its code";
    const language = SCRIPTS.find(({ name }) => regExpTest(name, program));
    if (language !== undefined && isTrusted(own, text, language)) return "on stderr";
  }
  return "as it likes";
}

function isTrusted(own: readonly string[], text: string | undefined, language: Language): boolean {
  let at = 1;
  while (at < own.length && regExpTest(language.options, own[at]!)) at += 1;
  const isInLine = regExpTest(/^(?:-[a-zA-Z0-9]*[ce]|--eval)$/u, own[at] ?? "");
  if (!isInLine && (text === undefined || (at < own.length && own[at] !== "-"))) return false;
  const script = `${own.slice(at + 1).join("\n")}\n${text ?? ""}`;
  return (
    !regExpTest(STARTS_OTHERS, script) &&
    !regExpTest(language.loads, regExpReplace(script, language.own, ""))
  );
}

const RUNS_SCRIPTS = /^(?:python[\d.]*|node|perl|ruby|php|deno|bun|(?:ba|z|da|k)?sh)$/u;
const ENDS_ITSELF_THERE = /exit|quit\b|abort|\$\?|\bfalse\s*$/imu;
/**
 * A script in the line fails with an error of its language on stderr. But it can end itself, and what it loads or starts can do so
 * as well: `import check`, `require("./check.js")`. So it is trusted only with modules that belong to the language, and not when
 * the script is somewhere else: `$(cat check.py)`.
 */
const STARTS_OTHERS = /kill|exec|eval|system|popen|spawn|fork|signal|getattr|\$\(|`/iu;
const OF_PYTHON =
  "ast|base64|calendar|codecs|collections|configparser|copy|csv|dataclasses|datetime|decimal|difflib|enum|fnmatch|fractions|functools|glob|gzip|hashlib|html|io|itertools|json|locale|math|operator|os|pathlib|pprint|random|re|secrets|shutil|sqlite3|stat|statistics|string|struct|sys|tempfile|textwrap|time|tomllib|typing|unicodedata|urllib|uuid|xml|zipfile";
const OF_NODE =
  "assert|buffer|crypto|events|fs|os|path|querystring|readline|stream|string_decoder|url|util|zlib";
interface Language {
  readonly name: RegExp;
  /** What may stand in front of the script. */
  readonly options: RegExp;
  /** What loads something, or ends without a word. */
  readonly loads: RegExp;
  /** That, for a module of the language itself. */
  readonly own: RegExp;
}
const SCRIPTS: readonly Language[] = [
  {
    name: /^python[\d.]*$/u,
    options: /^-[uBIsSEq]+$/u,
    loads: /\bimport\b|__import__|importlib/u,
    own: new RegExp(
      String.raw`(?:^|[;:])[ \t]*(?:from (?:${OF_PYTHON})(?:\.\w+)* import\b|import (?:${OF_PYTHON})(?:\.\w+)*(?: as \w+)?(?:, ?(?:${OF_PYTHON})(?:\.\w+)*(?: as \w+)?)*[ \t]*(?=[;\n#]))`,
      "gmu",
    ),
  },
  {
    name: /^node$/u,
    options: /^(?:--input-type=(?:module|commonjs)|--no-warnings)$/u,
    loads:
      /\b(?:import|require|constructor|Function)\b|\bprocess\b(?!\.(?:argv|env|stdin|stdout|stderr|cwd|platform)\b)/u,
    own: new RegExp(
      String.raw`\b(?:require\(|import\(|import (?:[\w*{}, ]{1,200} from )?)(["'])(?:node:)?(?:${OF_NODE})(?:/promises|/posix)?\1`,
      "gu",
    ),
  },
  {
    name: /^perl$/u,
    options: /^-[0-9pnilaswW]+(?:\.\w+)?$/u,
    loads: /\$\?|`|\b(?:use|require|do|qx)\b/u,
    own: /\buse (?:strict|warnings|utf8);/gu,
  },
];
const GIT_ALOUD = /^(?:add|checkout|switch|restore|mv|rm|init|fetch|push|reset|clone)$/u;
const LOOKS =
  /^(?:cd|pushd|popd|ls|cat|head|tail|wc|file|stat|du|df|od|xxd|sort|uniq|cut|tr|awk|date|basename|dirname|realpath|readlink|find|ps|env|printenv|jq|column|less|more|tree|id|whoami|uname|hostname)$/u;
const GIT_LOOKS =
  /^(?:status|log|diff|show|branch|ls-files|ls-tree|rev-parse|blame|remote|tag|describe|config|grep|cat-file|shortlog|reflog)$/u;

function onlyLooks({ words, writes }: Command): boolean {
  const own = withoutFront(words);
  const program = nameOf(own[0] ?? "");
  if (writes || endsByItself(program, own)) return false;
  if (regExpTest(SETS_A_VALUE, own[0] ?? "")) return true;
  if (program === "sed")
    return !own.some((word) => regExpTest(/^(?:-[a-zA-Z]*i|--in-place)/u, word));
  if (program === "git")
    return regExpTest(GIT_LOOKS, own.find((word, at) => at > 0 && !word.startsWith("-")) ?? "");
  return regExpTest(LOOKS, program) || answerOf(own) !== undefined;
}

/** `find . -exec check.sh {} +`, `awk '/ERROR/{exit 1}' log.txt`, `sed q1`, `jq -e .ok`: here a look can fail as well, without a word. */
function endsByItself(program: string, words: readonly string[]): boolean {
  const how = ENDS_BY_ITSELF.find(([name]) => name === program);
  return how !== undefined && words.some((word, at) => at > 0 && regExpTest(how[1], word));
}
const ENDS_BY_ITSELF: readonly (readonly [program: string, sign: RegExp])[] = [
  ["find", /^-(?:exec|ok)(?:dir)?$/u],
  ["awk", /\b(?:exit|system)\b|^-f/u],
  ["sed", /[qQ]\s*\d|^-f/u],
  ["jq", /^(?:-[a-zA-Z]*e[a-zA-Z]*|--exit-status)$/u],
];

/**
 * The one command of a line of several that the exit code belongs to: `node check.js` of `npm run build; node check.js`. Undefined
 * when it can be another one's, too, where the others only stand around it, `cd shop; node check.js`, and when `code` is an answer
 * of that command and no failure.
 */
export function commandWithCode(line: string, code: number): string | undefined {
  const commands = commandsOf(line);
  if (
    commands === undefined ||
    canEndEarly(commands) ||
    commands.some(({ words }) => CONTROL.has(words[0]!))
  )
    return undefined;
  const [one, ...others] = canEndTheLine(commands).filter((each) => !hasWorked(each, undefined));
  if (one === undefined || others.length > 0) return undefined;
  if (endOfCommand(one, code, undefined) !== "failed") return undefined;
  if (regExpTest(/^(?:exit|return)$/u, one.words[0]!)) return undefined;
  if (commands.every((each) => each === one || isAroundTheWork(each))) return undefined;
  return line.slice(one.from, one.to).trim();
}

/** A `cd` or `A=1` in front is not what a line is about. */
const isAroundTheWork = ({ words }: Command): boolean =>
  regExpTest(SETS_A_VALUE, words[0]!) ||
  regExpTest(
    /^(?:cd|pushd|popd|set|export|unset|source|\.|echo|printf|true|:|mkdir|sleep|ulimit)$/u,
    words[0]!,
  );

/** `cd shop || exit 1; grep x a.txt`: the line can have ended in front of its last command. */
const canEndEarly = (commands: readonly Command[]): boolean =>
  commands.some(
    ({ words }, at) =>
      at < commands.length - 1 && regExpTest(/^(?:exit|return|trap|exec|eval)$/u, words[0]!),
  );

/** `if`, `for` and brackets: which of the commands inside gave the code is not looked into. */
const CONTROL = new Set([
  ...["if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac"],
  ...["select", "function", "coproc", "{", "}"],
]);

/** `grep x a.txt; exit $?` hands on what the one in front of it said. */
const withoutHandingOn = (commands: readonly Command[]): readonly Command[] =>
  commands.length > 1 && isOnlyHandedOn(commands.at(-1)!) ? commands.slice(0, -1) : commands;
const isOnlyHandedOn = ({ words, joined }: Command): boolean =>
  (joined === ";" || joined === "\n") &&
  words[0] === "exit" &&
  (words.length === 1 || (words.length === 2 && words[1] === "$?"));

/** The commands whose exit code can be that of the line. */
function canEndTheLine(commands: readonly Command[]): readonly Command[] {
  let [stopsAtFailure, pipesFail] = [false, false];
  for (const { words } of commands) {
    if (words[0] !== "set") continue;
    for (const [at, word] of words.entries()) {
      const [, sign, flags] = regExpExec(/^([-+])([a-zA-Z]+)$/u, word) ?? [];
      if (sign === undefined || flags === undefined) continue;
      if (flags.includes("e")) stopsAtFailure = sign === "-";
      if (flags.endsWith("o") && words[at + 1] === "pipefail") pipesFail = sign === "-";
      if (flags.endsWith("o") && words[at + 1] === "errexit") stopsAtFailure = sign === "-";
    }
  }
  const able: Command[] = [];
  for (let at = commands.length - 1; at >= 0; ) {
    let first = at;
    while (first > 0 && commands[first]!.joined === "|") first -= 1;
    able.push(...(pipesFail ? commands.slice(first, at + 1) : [commands[at]!]));
    const { joined } = commands[first]!;
    at = first - 1;
    if (joined === "&&") continue;
    if (!stopsAtFailure || joined === "&") break;
    // What stands in front of `||` may fail, also under `set -e`.
    while (joined === "||" && at > 0 && ["|", "||", "&&"].includes(commands[at]!.joined)) at -= 1;
    if (joined === "||") at -= 1;
  }
  return able;
}

/** These say their name when something is wrong: `cd: shop: No such file or directory`, `cat: a.txt: Permission denied`. */
const SAYS_ITS_NAME =
  /^(?:cd|pushd|ls|cat|head|tail|wc|file|stat|du|df|od|xxd|sort|uniq|cut|tr|sed|awk|tee|cp|mv|mkdir|rm|rmdir|chmod|touch|ln|date|basename|dirname|realpath|readlink)$/u;

const ENDS_WELL = /^(?:echo|printf|true|:|pwd|set|export|shopt|umask|sleep)$/u;

/** Whether this command of the line has worked for sure, so that the code is another one's. */
function hasWorked({ words, writes, isUnheard }: Command, printed: string | undefined): boolean {
  if (writes) return false;
  const program = nameOf(words[0]!);
  if (regExpTest(ENDS_WELL, program)) return true;
  return (
    printed !== undefined &&
    !isUnheard &&
    regExpTest(SAYS_ITS_NAME, program) &&
    !endsByItself(program, words) &&
    !printed.includes(`${program}: `)
  );
}

/** What stands in front of the command that is meant, with its own options: `sudo -u www`, `timeout 60`, `A=1`. */
const IN_FRONT = /^(?:sudo|doas|env|time|timeout|gtimeout|nice|ionice|stdbuf|nohup|exec|builtin)$/u;
const SETS_A_VALUE = /^[A-Za-z_]\w*\+?=/u;

function withoutFront(words: readonly string[]): readonly string[] {
  let from = 0;
  while (from < words.length - 1) {
    const word = words[from]!;
    if (regExpTest(SETS_A_VALUE, word)) from += 1;
    else if (regExpTest(IN_FRONT, nameOf(word))) {
      from += 1;
      while (from < words.length - 1 && regExpTest(/^(?:-|\d)/u, words[from]!))
        from += regExpTest(/^-[ugnkshcSpoe]$/u, words[from]!) ? 2 : 1;
    } else break;
  }
  return words.slice(from);
}

const nameOf = (word: string): string =>
  word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1).replace(/\.exe$/iu, "");

/** They show what is there. */
const LOOKS_THERE = /^(?:ls|cat|stat|head|tail|file|readlink|realpath)$/u;

/** What this code says when it is that of one command. */
function endOfCommand(
  { words, isSilent, isPiped }: Command,
  code: number,
  printed: string | undefined,
): Answer | "failed" | "unclear" {
  const own = withoutFront(words);
  const answer = answerOf(own);
  // `ls Makefile 2>/dev/null` only asks whether it is there. A search says 2 for a file that is missing.
  if (isSilent && answer === undefined && regExpTest(LOOKS_THERE, nameOf(own[0] ?? "")))
    return isPiped ? "unclear" : "is not so";
  if (code !== 1) return isSilent && answer === "found nothing" ? "unclear" : "failed";
  if (answer !== undefined) return answer;
  const program = nameOf(own[0] ?? "");
  // The code of `files=$(grep -l x *)` is that of the command inside.
  if (regExpTest(SETS_A_VALUE, own[0] ?? ""))
    return regExpTest(NAMES_ONE, own[0]!) ? "unclear" : "failed";
  // `! grep -q x a.txt` ends with 1 when the command went well.
  if (program === "!") return "is not so";
  if (regExpTest(/^(?:ba|z|da|k)?sh$/u, program)) {
    const at = own.findIndex((word) => regExpTest(/^-[a-z]*c$/u, word));
    if (at > 0 && own[at + 1] !== undefined) {
      const stopsAtFailure = own.slice(1, at + 1).some((word) => regExpTest(/^-[a-z]*e/u, word));
      const inside = `${stopsAtFailure ? "set -e\n" : ""}${own[at + 1]!}`;
      const end = endByCode(inside, code, printed);
      const lost = lostEnds(inside);
      if (end === "well") return "failed";
      return end !== "failed" && (lost.programs || lost.looks) ? "unclear" : end;
    }
  }
  // `ssh host grep x a.txt`, `find . -exec grep x {} +`: its code can be that of the one it starts.
  const starts = regExpTest(
    /^(?:ssh|docker|podman|kubectl|wsl|xargs|find|parallel|watch|uv|npx|lsof|fuser)$/u,
    program,
  );
  const isOpen = regExpTest(/^(?:lsof|fuser)$/u, program) || holdsAnswer(own.slice(1));
  return starts && isOpen ? "unclear" : "failed";
}

/** So many words of a command are looked at. */
const MOST_WORDS = 200;
/** Whether one of the words begins such a command: `then grep x a.txt`, `ssh host "grep x a.txt"`. */
const holdsAnswer = (words: readonly string[]): boolean =>
  words
    .slice(0, MOST_WORDS)
    .some(
      (word, at) =>
        answerOf(words.slice(at, at + MOST_WORDS)) !== undefined || regExpTest(NAMES_ONE, word),
    );

const SEARCHES =
  /^(?:[efz]?grep|bzgrep|xzgrep|rg|ag|ack|pgrep|pkill|pidof|which|type|locate|findstr|where)$/u;
const COMPARES = /^(?:z?diff|cmp|zcmp|colordiff|sdiff)$/u;
const CHECKS = /^(?:test|\[|\[\[|expr)$/u;
const NAMES_ONE =
  /(?:^|[\s;&|(){!`"'/])(?:[efz]?grep|rg|ag|ack|pgrep|pidof|which|findstr|z?diff|cmp|test|\[\[?)(?=[\s;"')]|$)/u;

/** The answer that code 1 of this command is; undefined for a command that fails with it. */
function answerOf(words: readonly string[]): Answer | undefined {
  const program = nameOf(words[0] ?? "");
  const has = (option: RegExp): boolean =>
    words.some((word, at) => at > 0 && regExpTest(option, word));
  if (regExpTest(SEARCHES, program)) return "found nothing";
  if (regExpTest(COMPARES, program)) return "is different";
  if (regExpTest(CHECKS, program)) return "is not so";
  if (program === "command") return has(/^-[pvV]+$/u) ? "found nothing" : undefined;
  if (program === "jq")
    return has(/^(?:-[a-zA-Z]*e[a-zA-Z]*|--exit-status)$/u) ? "is not so" : undefined;
  if (regExpTest(/^(?:nc|ncat|netcat)$/u, program))
    return has(/^-[a-zA-Z]*z/u) ? "is not so" : undefined;
  if (program === "kill") return words[1] === "-0" ? "is not so" : undefined;
  return program === "git" ? answerOfGit(words) : undefined;
}

function answerOfGit(words: readonly string[]): Answer | undefined {
  let at = 1;
  while (at < words.length && words[at]!.startsWith("-"))
    at += regExpTest(/^-[Cc]$/u, words[at]!) ? 2 : 1;
  const options = new Set(words.slice(at + 1));
  const has = (...names: readonly string[]): boolean => names.some((name) => options.has(name));
  switch (words[at]) {
    case "grep":
    case "check-ignore":
    case "show-ref":
      return "found nothing";
    case "diff":
    case "diff-index":
    case "diff-files":
    case "diff-tree":
      return has("--exit-code", "--quiet", "--no-index") ? "is different" : undefined;
    case "merge-base":
      return has("--is-ancestor") ? "is not so" : undefined;
    case "config":
      return has("--get", "--get-all", "--get-regexp", "get") ? "found nothing" : undefined;
    case "rev-parse":
      return has("--verify") && has("-q", "--quiet") ? "found nothing" : undefined;
    default:
      return undefined;
  }
}

/** These end the plain name of a file behind `>`. */
const BEGINS_A_PART = new Set(['"', "'", "`", "$"]);
const STOPS = new Set([" ", "\t", "\n", "\r", ";", "|", "&", "<", ">", "(", ")", ...BEGINS_A_PART]);
const NO_FILES = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"]);

/**
 * The commands of a line with their words, as a shell of the `sh` family splits them. The text of a here-document is no command.
 * Undefined where it is not clear which commands there are: an open quote, brackets around commands.
 */
function commandsOf(line: string): readonly Command[] | undefined {
  const commands: Command[] = [];
  const documents: { readonly of: number; readonly end: string; readonly isIndented: boolean }[] =
    [];
  const texts = new Map<number, string>();
  let words: string[] = [];
  let [word, joined] = ["", ""];
  let [isWord, writes, isMute, isSilent, isTogether] = [false, false, false, false, false];
  const endWord = (): void => {
    if (isWord) words.push(word);
    [word, isWord] = ["", false];
  };
  let from = 0;
  const endCommand = (next: string, to: number): void => {
    endWord();
    if (words.length > 0) {
      const isPiped = next === "|";
      const isUnheard = isSilent || (isPiped && isTogether);
      const ends = { isSilent, isMute, isTogether, isPiped, isUnheard };
      commands.push({ words, joined, writes, ...ends, from, to });
      joined = next;
    } else if (joined === "" || joined === ";" || joined === "\n") joined = next;
    words = [];
    [writes, isMute, isSilent, isTogether] = [false, false, false, false];
  };
  const add = (text: string): void => {
    word += text;
    isWord = true;
  };
  for (let at = 0; at < line.length; at += 1) {
    const sign = line[at]!;
    const next = line[at + 1];
    if (sign === "\\") {
      at += 1;
      if (next !== "\n" && next !== undefined) add(next);
    } else if (sign === "'") {
      const end = line.indexOf("'", at + 1);
      if (end < 0) return undefined;
      add(line.slice(at + 1, end));
      at = end;
    } else if (sign === '"' || sign === "`" || (sign === "$" && next === "(")) {
      const end = endOfPart(line, at);
      if (end === undefined) return undefined;
      add(
        sign === '"'
          ? line.slice(at + 1, end).replace(/\\(["\\$`])/gu, "$1")
          : line.slice(at, end + 1),
      );
      at = end;
    } else if (sign === "\n") {
      endCommand("\n", at);
      for (const document of documents.splice(0)) {
        const begin = at + 1;
        at = behindDocument(line, at, document);
        texts.set(document.of, (texts.get(document.of) ?? "") + line.slice(begin, at));
      }
      from = at + 1;
    } else if (sign === " " || sign === "\t" || sign === "\r") endWord();
    else if (sign === "#" && !isWord) {
      const end = line.indexOf("\n", at);
      at = (end < 0 ? line.length : end) - 1;
    } else if (sign === "<" && next === "<" && line[at + 2] !== "<") {
      endWord();
      const [all, dash, , quoted, plain] =
        regExpExec(
          /^<<(-?)[ \t]*(?:(["'])(.*?)\2|\\?([^\s;|&<>()]+))/u,
          line.slice(at, at + 200),
        ) ?? [];
      if (all === undefined) return undefined;
      documents.push({ of: commands.length, end: quoted ?? plain ?? "", isIndented: dash === "-" });
      at += all.length - 1;
    } else if (sign === ">" || sign === "<" || (sign === "&" && next === ">")) {
      // Where something is written to or read from is no word of the command: `2>&1`, `> out.txt`, `&> all.log`, `<<< text`.
      const number =
        sign === "&" ? "&" : word.length === 1 && word >= "0" && word <= "9" ? word : "1";
      if (number === word) [word, isWord] = ["", false];
      endWord();
      let end = sign === "&" ? at + 1 : at;
      while (line[end] === line[at + (sign === "&" ? 1 : 0)] && end < at + 3) end += 1;
      if (line[end] === "|" || (sign === "<" && line[end] === ">")) end += 1;
      while (line[end] === " " || line[end] === "\t") end += 1;
      const begin = end;
      if (line[end] === "&") end += 1;
      while (end < line.length && !STOPS.has(line[end]!)) end += 1;
      const to = line.slice(begin, end);
      if (sign !== "<" && !to.startsWith("&") && !NO_FILES.has(to)) writes = true;
      if (number === "2" && to === "&1") isTogether = true;
      const isNowhere = sign !== "<" && (to === "/dev/null" || to === "&-");
      if (isNowhere && number !== "2") isMute = true;
      if ((isNowhere && number !== "1") || (number === "2" && to === "&1" && isMute))
        isSilent = true;
      at = end - 1;
      // A name in quotes or a variable goes on behind it.
      if (BEGINS_A_PART.has(line[at + 1] ?? "")) {
        const behind = endOfWord(line, at + 1);
        if (behind === undefined) return undefined;
        at = behind - 1;
      }
    } else if (sign === ";" || sign === "|" || sign === "&") {
      const isTwice = next === sign && sign !== ";";
      if (sign === ";" && next === ";") return undefined; // the end of a branch of `case`
      if (sign === "|" && next === "&") isTogether = true;
      endCommand(isTwice ? sign + sign : sign, at);
      if (isTwice || (sign === "|" && next === "&")) at += 1;
      from = at + 1;
    } else if (sign === "(" || sign === ")") return undefined;
    else add(sign);
  }
  endCommand("", line.length);
  return texts.size === 0
    ? commands
    : commands.map((each, at) => (texts.has(at) ? { ...each, text: texts.get(at)! } : each));
}

/** Where a part in double quotes, in backticks or in `$( )` ends that begins at `from`; undefined when it does not. */
function endOfPart(line: string, from: number): number | undefined {
  const open: string[] = [];
  for (let at = from; at < line.length; at += 1) {
    const sign = line[at]!;
    const inside = open.at(-1);
    if (sign === "\\") at += 1;
    else if (inside !== undefined && sign === inside) {
      open.pop();
      if (open.length === 0) return at;
    } else if (sign === "$" && line[at + 1] === "(") {
      open.push(")");
      at += 1;
    } else if (sign === '"' || sign === "`") open.push(sign);
    else if (inside === ")" && sign === "(") open.push(")");
    else if (inside === ")" && sign === "'") {
      at = line.indexOf("'", at + 1);
      if (at < 0) return undefined;
    }
  }
  return undefined;
}

/** Where a word ends that begins at `from`, with its quotes. */
function endOfWord(line: string, from: number): number | undefined {
  let at = from;
  while (at < line.length && (BEGINS_A_PART.has(line[at]!) || !STOPS.has(line[at]!))) {
    const sign = line[at]!;
    const isPart = sign === '"' || sign === "`" || (sign === "$" && line[at + 1] === "(");
    const end = sign === "'" ? line.indexOf("'", at + 1) : isPart ? endOfPart(line, at) : at;
    if (end === undefined || end < 0) return undefined;
    at = end + 1;
  }
  return at;
}

/** The last sign of a here-document that begins behind the line break at `from`, or of the text when nothing ends it. */
function behindDocument(
  line: string,
  from: number,
  { end, isIndented }: { readonly end: string; readonly isIndented: boolean },
): number {
  for (let at = from + 1; at < line.length; ) {
    const stop = line.indexOf("\n", at);
    const row = line.slice(at, stop < 0 ? line.length : stop).replace(/\r$/u, "");
    if ((isIndented ? row.replace(/^\t+/u, "") : row) === end) return stop < 0 ? line.length : stop;
    if (stop < 0) return line.length;
    at = stop + 1;
  }
  return line.length;
}
