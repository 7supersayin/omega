/**
 * shell-line-code-variables.ts — whether a line gives a program that looks harmless the power to start or load something the line
 * does not show: `PATH=./x:$PATH git status`, `HOME=x git log`. A program that runs the folder's own code anyway (`node`, `npm`,
 * `make`, `./x`) gains nothing by such a variable. A folder of the project in front of `PATH` is different: there `npm` itself
 * can be a file of the project, so every program is judged. `node_modules/.bin` is where a project keeps its installed tools.
 */
import { regExpExec, regExpMatchAll, regExpTest } from "./own-fields.js";
import { parseShellEvents, type ShellEvent } from "./shell-line-commands.js";
import {
  isSpent,
  lexShellLine,
  type ShellPart,
  type ShellSearch,
  type ShellToken,
  type ShellWord,
} from "./shell-line-lexer.js";
import { assignmentTargets, collectFunctionNames } from "./shell-line-variables.js";
import {
  COMMAND_WRAPPERS,
  isShellProgram,
  scanShellInvocation,
  scanWrapper,
  shellProgramName,
} from "./shell-line-wrappers.js";
import { eventsWrittenOut, scriptTokens } from "./worker-command-segments.js";

/** How `$PATH` and any other expansion stand in the text of a word: neither can be written in a line. */
const KEPT_PATH = "\0";
const UNKNOWN = "\u0001";
const FOLDER_NOW = "\u0002"; // `$PWD`
/** The output of a command, or a variable that the line writes a value for: not known here, and taken as not empty. */
const FILLED = "\u0003";
/** An expansion, by the text between its braces, that is never empty and by itself no folder of the project. */
const NEVER_EMPTY = /^\w+(?:\[[^\]]*\])?:(?:\?|[-=]["']?(?:[/~]|\$(?:\w+|\{\w+\})\/)[^:]*$)|^PATH[#%/]/;

/** Programs that start nothing by themselves. */
const PLAIN_PROGRAM =
  /^(?:awk|basename|cat|chmod|column|comm|cp|curl|cut|date|df|diff|dirname|du|e?grep|fd|fgrep|file|find|head|id|jq|ln|ls|mkdir|mv|od|paste|printenv|ps|readlink|realpath|rg|rm|rmdir|sed|seq|sleep|sort|stat|tail|tar|tee|touch|tr|tree|uname|uniq|unzip|wc|wget|which|whoami|xxd|yq|zip)$/;
/** Programs that look up in variables what to start or load: a pager, an editor, a file of settings. */
const STEERED_PROGRAM =
  /^(?:aws|az|bat|crontab|delta|docker|gcloud|gh|git|helm|hg|journalctl|kubectl|less|man|more|mysql|psql|ssh|svn|systemctl)$/;

/** Commands that run the project's own code, or a tool with the project's settings. `npm ls` and `tsc --version` do not. */
const PROJECT_RUN =
  /^(?:(?:npm|pnpm|yarn|bun|cargo|go|uv) (?:t|test|start|run|exec|ci|install|i|build|lint|typecheck|check|clippy|dev)|(?:node|tsx|python[\d.]*) (?:-m )?[^-]|(?:npx|make|pytest|tsc|eslint|prettier|biome|jest|vitest|mocha|vite|next|mypy|tox)(?![^ ])(?! -v$)|(?:\.\/)?[\w@.-]+\/)/;
const ONLY_INFORMS = / (?:-h|-V|--help|--version)(?: |$)|(?:^|\/)\.\.\//;

/** The folders of programs that a system or its package manager owns. */
const SYSTEM_FOLDER = String.raw`(?:(?:/usr(?:/local)?|/opt/homebrew)?/s?bin|/snap/bin)`;
/** For which programs a line's variables decide what starts: a sum of the numbers below. */
type Reach = number;
const PLAIN = 1;
const STEERED = 2;
const PYTHON = 4;
/** A `PATH` whose other folders are the project's own, for every program: once the project's code ran with it, it gives nothing more. */
const PROJECT_PATH = 8;
/** A `PATH` that finds the project's own files first: any name may start one of them. */
const ANY_NAME = 16;
/** Names the shell answers itself, without looking in `PATH`. */
const SHELL_BUILTIN =
  /^(?:alias|bg|bind|break|builtin|caller|cd|command|compgen|complete|compopt|continue|declare|dirs|disown|echo|enable|eval|exec|exit|export|false|fc|fg|getopts|hash|help|history|jobs|kill|let|local|logout|mapfile|popd|printf|pushd|pwd|read|readarray|readonly|return|set|shift|shopt|source|suspend|test|times|trap|true|type|typeset|ulimit|umask|unalias|unset|wait)$/;
const LOOKED_UP = /^[\w.+@-]*[\w+@-][\w.+@-]*$/;
const REACHES: readonly (readonly [Reach, RegExp])[] = [
  [PLAIN, PLAIN_PROGRAM],
  [STEERED, STEERED_PROGRAM],
  [PYTHON, /^(?:aws|az|gcloud)$/],
  [PROJECT_PATH, PLAIN_PROGRAM],
  [PROJECT_PATH, STEERED_PROGRAM],
];
interface CodeVariables {
  readonly names: RegExp;
  readonly reach: Reach;
  /** Values that start nothing. */
  readonly harmless?: RegExp;
}
const CODE_VARIABLES: readonly CodeVariables[] = [
  {
    names: /^PATH$/,
    harmless: new RegExp(
      `^(?:${SYSTEM_FOLDER}|${KEPT_PATH})(?::(?:${SYSTEM_FOLDER}|${KEPT_PATH}))*$`,
    ),
    reach: PLAIN | STEERED,
  },
  {
    names: /^(?:LD_.*|DYLD_.*|GCONV_PATH|BASH_ENV|BASH_FUNC_.*|EXECIGNORE)$/,
    reach: PLAIN | STEERED,
  },
  { names: /^(?:HOME|XDG_CONFIG_(?:HOME|DIRS))$/, reach: STEERED },
  { names: /^SHELL$/, reach: STEERED, harmless: new RegExp(`^${SYSTEM_FOLDER}/\\w+$`) },
  {
    names: /^GIT_(?:DIR|COMMON_DIR|EXEC_PATH|TEMPLATE_DIR|CONFIG\w*)$/,
    reach: STEERED,
    harmless: /^(?:1|\/dev\/null)$/,
  },
  {
    names:
      /^(?:(?:\w+_)?(?:PAGER|EDITOR)|MANPAGER|VISUAL|FCEDIT|GIT_(?:SSH|SSH_COMMAND|EXTERNAL_DIFF|PROXY_COMMAND)|(?:GIT|SSH)_ASKPASS)$/,
    reach: STEERED,
    harmless: /^(?:cat|less|more|vim?|nano|true|false|:)?$/,
  },
  { names: /^LESS$/, reach: STEERED, harmless: /^[- FKMQRSXciqs]*$/ },
  { names: /^(?:LESSOPEN|LESSCLOSE|LESSKEY\w*|LESSEDIT|MANOPT)$/, reach: STEERED, harmless: /^$/ },
  { names: /^(?:\w+_)?BROWSER$/, reach: STEERED, harmless: /^[\w:-]*$/ },
  { names: /^PYTHON(?:PATH|HOME|USERBASE|PYCACHEPREFIX)$/, reach: PYTHON },
];
const PROJECT_FOLDER = String.raw`(?:${FOLDER_NOW}|(?:${FOLDER_NOW}/|\./)?(?!\.\.)[\w@.-]+(?:/(?!\.\.)[\w@.-]+)*/?)`;
const PROJECT_PATHS = new RegExp(
  `^(?:${SYSTEM_FOLDER}|${KEPT_PATH}|${PROJECT_FOLDER})(?::(?:${SYSTEM_FOLDER}|${KEPT_PATH}|${PROJECT_FOLDER}))*$`,
);
const IN_PROJECT = new RegExp(`^${PROJECT_FOLDER}$`);
/** A folder of a `PATH` below the one the line runs in; an empty one is that folder itself. */
const PROJECT_ENTRY = new RegExp(`^(?:$|[^/~${KEPT_PATH}${UNKNOWN}${FILLED}])`);
const INSTALLED_TOOLS = new RegExp(
  `^(?:${FOLDER_NOW}/|\\./)?(?:(?!\\.\\.)[\\w@.-]+/)*node_modules/\\.bin/?$`,
);
/** Whether a `PATH` looks in a folder of the project before the ones it had, in either reading of its value. */
const findsProjectFirst = (value: string): boolean =>
  looksInProjectFirst(value) || looksInProjectFirst(value.replaceAll(UNKNOWN, ""));

function looksInProjectFirst(value: string): boolean {
  const entries = value.split(":");
  const kept = entries.indexOf(KEPT_PATH);
  return (kept < 0 ? entries : entries.slice(0, kept)).some(
    (entry) => regExpTest(PROJECT_ENTRY, entry) && !regExpTest(INSTALLED_TOOLS, entry),
  );
}
const SETS = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?(\+?)=(.*)$/s;
const EXEC_ACTION = /^-(?:exec|ok)(?:dir)?$/;
/** `env -S TEXT`: `env` splits the text into words itself. */
const SPLIT_OPTION = /^(?:-\w*S|--split-string=?)(.*)$/s;
/** Shells inside shells (`bash -c`, `$(…)`) read before the rest counts as unknown. */
const MAX_DEPTH = 8;

const joined = (reaches: readonly Reach[]): Reach => reaches.reduce((all, reach) => all | reach, 0);

/** How far a variable reaches that is set to `value`, or to something unknown. */
function reachOf(name: string, value?: string): Reach {
  const variable = CODE_VARIABLES.find(({ names }) => regExpTest(names, name));
  const isHarmless =
    value !== undefined && variable?.harmless !== undefined && regExpTest(variable.harmless, value);
  if (variable === undefined || isHarmless) return 0;
  if (name !== "PATH") return variable.reach;
  const any = value === undefined || findsProjectFirst(value) ? ANY_NAME : 0;
  return (
    any | (value !== undefined && regExpTest(PROJECT_PATHS, value) ? PROJECT_PATH : variable.reach)
  );
}

/** How far a word reaches when it is a setting (`NAME=value`); undefined when it is none. */
function settingReach(text: string): Reach | undefined {
  const [, name, plus, value] = regExpExec(SETS, text) ?? [];
  if (name === undefined) return undefined;
  return reachOf(name, plus === "+" && name === "PATH" ? `${KEPT_PATH}${value}` : value);
}

const textOf = (word: ShellWord): string =>
  word.parts
    .map((part) =>
      part.kind === "text"
        ? part.text
        : part.kind === "complex-param" && !regExpTest(NEVER_EMPTY, part.text)
          ? UNKNOWN
          : part.kind !== "param"
            ? FILLED
            : part.name === "PATH"
              ? KEPT_PATH
              : part.name === "PWD"
                ? FOLDER_NOW
                : UNKNOWN,
    )
    .join("");

const IN_SYSTEM_FOLDER = new RegExp(`^(?:${SYSTEM_FOLDER}/)?[^/]+$`);
/** The name of a program the system has; a path of another folder stays as it is, for it names what it starts. */
const programName = (word: string): string =>
  regExpTest(IN_SYSTEM_FOLDER, word) ? shellProgramName(word) : word;

const bodiesOf = (part: ShellPart): readonly (readonly ShellToken[])[] =>
  part.kind === "command-sub" || part.kind === "process-sub"
    ? [part.body]
    : part.kind === "arith" || part.kind === "complex-param"
      ? part.nested
      : [];

type ShellCommand = Extract<ShellEvent, { kind: "command" }>;

/** What reading the texts of a line may cost: a count of its own, so that they take nothing from the other checks of the line. */
interface Budget {
  left: number;
  readonly search: ShellSearch;
}
/** What a line writes for its variables. */
interface Values {
  readonly words: ReadonlyMap<string, readonly ShellWord[]>;
  /** The texts of each variable, worked out once for each depth. */
  readonly texts: Map<string, readonly string[]>;
  /** What reading a text as commands gave: a loop or a script gives the same text many times. */
  readonly lines: Map<string, boolean>;
  readonly reaches: Map<string, Reach>;
  /** What may still be read of the texts in the line; undefined where such texts are not followed. */
  readonly budget?: Budget;
}
const MAX_READINGS = 20_000;
/** What reading a text as commands costs, beside its length. */
const TEXT_READINGS = 10;
const LONGEST_TEXT = 1_000_000;
const newValues = (budget?: Budget): Values => ({
  words: new Map(),
  texts: new Map(),
  lines: new Map(),
  reaches: new Map(),
  ...(budget !== undefined ? { budget } : {}),
});
/** Takes what a text costs; false when nothing is left for it. */
function mayRead({ budget }: Values, cost: number): boolean {
  if (budget === undefined) return true;
  budget.left -= cost;
  return budget.left > 0;
}
const DECLARES = /^(?:export|declare|typeset|readonly|local)$/;
/** Texts one word is read as at most, and variables in the values of variables followed. */
const MAX_TEXTS = 64;
const MAX_VALUE_DEPTH = 4;

function valuesOf(events: readonly ShellEvent[], outer: Values): Values {
  const added = new Map<string, ShellWord[]>();
  const add = (name: string, word: ShellWord): void => {
    const known = added.get(name);
    if (known === undefined) added.set(name, [...(outer.words.get(name) ?? []), word]);
    else known.push(word);
  };
  for (const event of outer.budget === undefined ? [] : events) {
    if (event.kind === "for") for (const word of event.words ?? []) add(event.name, word);
    if (event.kind !== "command") continue;
    const declares = event.words.some((word) => regExpTest(DECLARES, textOf(word)));
    for (const word of [...event.assignments, ...(declares ? event.words : [])]) {
      const [first, ...rest] = word.parts;
      const [, name, , value] = first?.kind === "text" ? (regExpExec(SETS, first.text) ?? []) : [];
      if (name !== undefined && name !== "PATH")
        add(name, { kind: "word", parts: [{ kind: "text", text: value!, quoted: true }, ...rest] });
    }
  }
  // The functions of a line decide what its settings reach, so that answer is not taken over.
  if (added.size === 0) return { ...outer, reaches: new Map() };
  return { ...outer, ...newValues(outer.budget), words: new Map([...outer.words, ...added]) };
}

/** The texts the line writes for a variable. */
function textsOfVariable(name: string, values: Values, depth: number): readonly string[] {
  const words = values.words.get(name);
  if (words === undefined || depth > MAX_VALUE_DEPTH) return [];
  const key = `${depth} ${name}`;
  const known = values.texts.get(key);
  if (known !== undefined) return known;
  const each = words.map((word) => textsOf(word, values, depth, name));
  const texts = new Set<string>();
  // One text of each value first, so that a value of many texts hides no other.
  for (let at = 0; at < MAX_TEXTS && texts.size < MAX_TEXTS; at += 1)
    for (const own of each) if (at < own.length && texts.size < MAX_TEXTS) texts.add(own[at]!);
  const found = [...texts];
  values.texts.set(key, found);
  return found;
}

/**
 * The texts a word may have with the values the line writes; the first one leaves its variables unknown. In the value of
 * the variable `own`, that variable may still be empty.
 */
function textsOf(word: ShellWord, values: Values, depth = 0, own?: string): string[] {
  let readings: ReadonlyMap<string, string>[] = [new Map()];
  for (const name of new Set(word.parts.map((part) => (part.kind === "param" ? part.name : "")))) {
    if (readings.length >= MAX_TEXTS) break;
    // A variable has one value in a word, however often it stands there.
    const filled = textsOfVariable(name, values, depth + 1).flatMap((text) =>
      readings.map((reading) => new Map(reading).set(name, text)),
    );
    readings = [...readings, ...filled].slice(0, MAX_TEXTS);
  }
  const plain = word.parts.map((part) => {
    const text = textOf({ kind: "word", parts: [part] });
    const isWritten = part.kind === "param" && part.name !== own && values.words.has(part.name);
    return isWritten && text === UNKNOWN ? FILLED : text;
  });
  return readings.flatMap((reading) => {
    if (reading.size === 0) return [plain.join("")];
    const pieces = word.parts.map(
      (part, index) =>
        (part.kind === "param" ? reading.get(part.name) : undefined) ?? plain[index]!,
    );
    const length = pieces.reduce((sum, piece) => sum + piece.length, 0);
    const cost = length > LONGEST_TEXT ? MAX_READINGS : length / 1_000;
    return mayRead(values, cost) ? [pieces.join("")] : [];
  });
}

/** How far a word reaches as a setting, also when a variable of the line holds the name, the value or all of it. */
const wordReach = (word: ShellWord, values: Values): Reach =>
  joined(textsOf(word, values).map((text) => settingReach(text) ?? 0));

const prefixReach = (event: ShellCommand, values: Values): Reach =>
  joined(event.assignments.map((word) => wordReach(word, values)));

/** The texts a command is given as its input on the line. */
const inputsOf = (event: ShellCommand, values: Values): string[] =>
  (values.budget === undefined ? [] : event.redirects).flatMap(({ op, target, heredoc }) =>
    heredoc !== undefined
      ? textsOf({ kind: "word", parts: heredoc }, values)
      : op === "<<<" && target !== undefined
        ? textsOf(target, values)
        : [],
  );
const SOURCES = /^(?:source|\.)$/;
/** A file that is the input of the command itself. */
const ITS_INPUT = /^(?:-|\/dev\/stdin|(?:\/dev|\/proc\/\w+)\/fd\/\d+)$/;

/** A command's words, and once more for each value of a variable among them. */
function commandsOf(event: ShellCommand, values: Values): string[][] {
  const words = event.words.map(textOf);
  const commands = [words];
  for (const [index, word] of event.words.entries()) {
    const isSplit = word.parts.some((part) => part.kind === "param" && !part.quoted);
    for (const text of textsOf(word, values).slice(1)) {
      if (commands.length > MAX_TEXTS) return commands;
      const own = isSplit ? text.split(/\s+/) : [text];
      commands.push([...words.slice(0, index), ...own, ...words.slice(index + 1)]);
    }
  }
  return commands;
}
/** The tokens of a line or a text in it; undefined when they cost too much. */
function tokensOf(line: string, { budget }: Values): readonly ShellToken[] | undefined {
  if (budget === undefined) return scriptTokens(line);
  const { tokens } = lexShellLine(line, false, false, undefined, budget.search);
  if (!isSpent(budget.search)) return tokens;
  budget.left = 0;
  return undefined;
}

/** How far the settings reach that an event leaves for the commands after it. */
function lastingReach(
  event: ShellEvent,
  functions: ReadonlySet<string>,
  values: Values,
  depth = 0,
): Reach {
  if (event.kind === "for") return reachOf(event.name);
  if (event.kind !== "command") return 0;
  const words = event.words.map(textOf);
  while (words[0] === "command" || words[0] === "builtin") words.shift();
  // A setting before a function's name counts for the commands in the function.
  if (event.words.length === 0 || functions.has(words[0] ?? "")) return prefixReach(event, values);
  const isSourced = regExpTest(SOURCES, words[0] ?? "");
  if (words[0] === "eval" || isSourced) {
    if (depth > MAX_DEPTH) return PLAIN | STEERED;
    const lines = isSourced
      ? regExpTest(ITS_INPUT, words[1] ?? "")
        ? inputsOf(event, values)
        : []
      : [words.slice(1).join(" ")];
    return joined(lines.map((line) => textReach(line, functions, values, depth + 1)));
  }
  const { targets, aliases } = assignmentTargets({ ...event, assignments: [] }, false);
  // Without another variable a program starts as usual; without `PATH` the shell looks in the folder it is in.
  const removes = words.includes("unset");
  return joined([
    ...targets
      .filter(({ name }) => !removes || name === "PATH")
      .map(({ name, word }) => (word === undefined ? reachOf(name) : wordReach(word, values))),
    ...aliases.map((name) => reachOf(name)),
    // The names above are only those the line writes there.
    ...(regExpTest(DECLARES, words[0] ?? "")
      ? event.words.map((word) => wordReach(word, values))
      : []),
  ]);
}

/** How far the settings reach that a text leaves which the shell reads as commands of its own. */
function textReach(
  line: string,
  functions: ReadonlySet<string>,
  values: Values,
  depth: number,
): Reach {
  const key = `${depth} ${line}`;
  const known = values.reaches.get(key);
  if (known !== undefined) return known;
  if (!mayRead(values, TEXT_READINGS + line.length / 10)) return 0;
  const tokens = tokensOf(line, values);
  if (tokens === undefined) return values.budget === undefined ? PLAIN | STEERED : 0;
  const reach = joined(
    eventsWrittenOut(parseShellEvents(tokens)).map((each) =>
      lastingReach(each, functions, values, depth),
    ),
  );
  values.reaches.set(key, reach);
  return reach;
}

/** Whether `line` starts a program that looks harmless with a variable that makes it start or load something else. */
export function hidesStartedCode(line: string): boolean {
  const budget: Budget = { left: MAX_READINGS, search: { signs: 0 } };
  if (readsLine(line, 0, 0, newValues(budget))) return true;
  // Too much to follow: the answer without the texts, and a question where the line writes such a name at all.
  return budget.left <= 0 && (writesReachingName(line) || readsLine(line, 0, 0, newValues()));
}

/** Whether a line has the name of such a variable, other than to read it (`$HOME`). */
const writesReachingName = (line: string): boolean =>
  regExpMatchAll(line, /(?<![\w$]|\$\{)[A-Za-z_]\w*/g).some(([name]) =>
    CODE_VARIABLES.some(({ names }) => regExpTest(names, name)),
  );

/** `given`: how far the variables reach that the shell which runs the line has. */
function readsLine(line: string, given: Reach, depth: number, values: Values): boolean {
  if (depth > MAX_DEPTH) return true;
  const key = `${depth} ${given} ${line}`;
  const known = values.lines.get(key);
  if (known !== undefined) return known;
  // The line itself is read whatever its length.
  if (depth > 0 && !mayRead(values, TEXT_READINGS + line.length / 10)) return false;
  const tokens = tokensOf(line, values);
  if (tokens === undefined) return values.budget === undefined;
  const hides = readsTokens(tokens, given, depth, collectFunctionNames(line), values);
  values.lines.set(key, hides);
  return hides;
}

function readsTokens(
  tokens: readonly ShellToken[],
  given: Reach,
  depth: number,
  functions: ReadonlySet<string>,
  outer: Values,
): boolean {
  if (depth > MAX_DEPTH) return true;
  const events = eventsWrittenOut(parseShellEvents(tokens));
  const values = valuesOf(events, outer);
  const left = events.map((event) => lastingReach(event, functions, values));
  // A loop runs its first command again after its last, and a function when it is called: there, every setting of the line counts.
  const all = joined([given, ...left]);
  let lasting = given;
  let folders = given & PROJECT_PATH;
  let exported = false;
  let ran = false; // the project's code, in the commands this one is joined to
  return events.some((event, index) => {
    const repeats = functions.size > 0 || (event.kind === "command" && event.inLoop);
    ran = ran && !repeats && event.kind === "command" && event.joined;
    const reach = repeats ? all : ran ? lasting & ~PROJECT_PATH : lasting;
    const command = event.kind === "command" ? event.words.map(textOf) : [];
    const reached: boolean =
      event.kind === "command" && (event.reached || (event.joined && exported));
    if (event.kind === "command" && !repeats && runsProject(command)) {
      ran = true;
      if (reached) lasting &= ~PROJECT_PATH;
    }
    // `export NAME=value` cannot fail, so `export NAME=value && npm test` surely comes to `npm test`.
    exported =
      reached &&
      command[0] === "export" &&
      command.slice(1).every((word) => regExpTest(SETS, word));
    lasting = joined([lasting, left[index]!]);
    folders |= left[index]! & PROJECT_PATH;
    if ((left[index]! & PROJECT_PATH) !== 0) ran = false;
    // In another folder, a relative `PATH` names other programs.
    const moves = regExpTest(
      /^(?:(?:command|builtin) )?(?:cd|pushd|popd|eval)(?: |$)/,
      command.join(" "),
    );
    if (
      moves &&
      !(
        command.length === 2 &&
        regExpTest(/^[^-]/, command[1]!) &&
        regExpTest(IN_PROJECT, command[1]!)
      )
    ) {
      ran = false;
      lasting |= folders;
    }
    if (event.kind === "arith")
      return event.nested.some((body) => readsTokens(body, reach, depth + 1, functions, values));
    const words = [...(event.words ?? []), ...(event.kind === "command" ? event.assignments : [])];
    const parts = words
      .flatMap((word) => word.parts)
      .concat(
        event.kind === "command"
          ? event.redirects.flatMap(({ heredoc, target }) => heredoc ?? target?.parts ?? [])
          : [],
      );
    return (
      parts
        .flatMap(bodiesOf)
        .some((body) => readsTokens(body, reach, depth + 1, functions, values)) ||
      (event.kind === "command" && startsHidden(event, reach, depth, values))
    );
  });
}

/** Whether a command, itself or after `timeout 60` and the like, runs the project's own code. */
function runsProject(words: readonly string[]): boolean {
  let start = 0;
  let name = programName(words[0] ?? "");
  while (Object.hasOwn(COMMAND_WRAPPERS, name)) {
    const { program, uncertain } = scanWrapper(COMMAND_WRAPPERS[name]!, words, start + 1);
    if (program < 0 || uncertain) return false;
    start = program;
    name = programName(words[start]!);
  }
  const line = [name, ...words.slice(start + 1)].join(" ");
  return regExpTest(PROJECT_RUN, line) && !regExpTest(ONLY_INFORMS, line);
}

/** Whether a command starts such a program with any of the values the line gives its variables. */
function startsHidden(event: ShellCommand, given: Reach, depth: number, values: Values): boolean {
  const reach = joined([given, prefixReach(event, values)]);
  let texts: string[] | undefined;
  const inputs = (): string[] => (texts ??= inputsOf(event, values));
  return commandsOf(event, values).some((words) =>
    startsHiddenCode(words, reach, depth, values, inputs),
  );
}

/** Whether a command starts such a program, itself or through programs that start another (`env`, `timeout 5`, `find -exec`). */
function startsHiddenCode(
  words: readonly string[],
  given: Reach,
  depth: number,
  values: Values,
  inputs: () => readonly string[],
): boolean {
  let reach = given;
  let wrapper = "";
  let starts = true; // the next word that is no option or setting is a program
  for (const [index, word] of words.entries()) {
    if (!starts) {
      starts = regExpTest(EXEC_ACTION, word);
      continue;
    }
    const split = wrapper === "env" ? regExpExec(SPLIT_OPTION, word) : null;
    if (split !== null)
      return readsLine(
        ["env", split[1], ...words.slice(index + 1)].join(" "),
        reach,
        depth + 1,
        values,
      );
    if (wrapper === "command" && regExpTest(/^-\w*[vV]/, word)) return false; // it prints where a program is
    const set = index === 0 ? undefined : settingReach(word);
    if (set !== undefined) reach = joined([reach, set]);
    if (set !== undefined || (index > 0 && regExpTest(/^(?:-|\d)/, word))) continue;
    const name = programName(word);
    const wraps = Object.hasOwn(COMMAND_WRAPPERS, name);
    if (REACHES.some(([one, programs]) => (reach & one) !== 0 && regExpTest(programs, name)))
      return true;
    if ((reach & ANY_NAME) !== 0 && regExpTest(LOOKED_UP, word) && !regExpTest(SHELL_BUILTIN, word))
      return true;
    if (wraps && index === words.length - 1) return (reach & (PLAIN | PROJECT_PATH)) !== 0;
    if (name === "eval")
      return readsLine(words.slice(index + 1).join(" "), reach, depth + 1, values);
    if (regExpTest(SOURCES, name) && regExpTest(ITS_INPUT, words[index + 1] ?? ""))
      return inputs().some((text) => readsLine(text, reach, depth + 1, values));
    if (isShellProgram(name)) {
      const { inlineCommand, command, script: file, stdin } = scanShellInvocation(words, index + 1);
      const script = inlineCommand ?? (command === undefined ? undefined : words[command]);
      const lines = stdin || regExpTest(ITS_INPUT, words[file ?? -1] ?? "") ? inputs() : [];
      return (script === undefined ? lines : [script]).some((text) =>
        readsLine(text, reach, depth + 1, values),
      );
    }
    if (wraps) wrapper = name;
    // What follows an option may be its value (`nice -n 5`, `env -u NAME`): the word after it is looked at too.
    starts = wraps || words[index - 1]?.startsWith("-") === true;
  }
  return false;
}
