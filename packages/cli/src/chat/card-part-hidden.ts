/** Whether a card for a yes hides more than the value of a secret. The card then says so, and its mark stands on No. */
import { regExpExec, regExpMatchAll, regExpTest, regExpTester } from "../own-fields.js";
import { redactApprovalTextWithCount } from "./sensitive-text-redaction.js";

/** Signs in the middle of a word at which a shell, or a program that is given the text, can end it. */
const JOINT = new RegExp(
  [
    // A quote can stand between the sign and the word: `;"npm" test`.
    String.raw`(?:[;|&]|\$\(|\x60|\\[nr])(?=["']{0,9}[^\s"'\x60)\]};,|&])`,
    String.raw`[<>]\(`,
    String.raw`(?<=[^\s"'=<>])(?:>>|[<>])(?=["']{0,9}[^\s"'\x60)\]};,|&<>])`,
    String.raw`(?<=[^\s"'\x60=:(,[{;|&<>])\$[\w{@*]`,
    String.raw`\{[^\s{}"'\x60,]+(?:,[^\s{}"'\x60,]+)+\}`,
  ].join("|"),
  "g",
);

const LETTERS = 3;

/**
 * {@link redactApprovalTextWithCount} for a card: `hidesPart` when the card has to say so, with its mark on No. The text of
 * an edit is only written: `isRun` is false there.
 */
export function redactForCard(
  value: string,
  isRun = true,
): {
  readonly text: string;
  readonly maskedSpans: number;
  readonly hidesPart: boolean;
} {
  const { text, maskedSpans } = redactApprovalTextWithCount(value);
  return { text, maskedSpans, hidesPart: isRun && hidesAPart(value, text) };
}

/** `after` is what a mask made of `before`. */
export function hidesAPart(before: string, after: string): boolean {
  return before !== after && (isJointGone(before, after) || runsHidden(before, after));
}

/** Each sign is looked for with the letters behind it. In `after` a mark can stand in place of the letters. */
function isJointGone(before: string, after: string): boolean {
  const left = new Map<string, number>();
  let gone = 0;
  for (const { 0: sign, index } of regExpMatchAll(before, JOINT)) {
    const key = before.slice(index, index + sign.length + LETTERS);
    left.set(key, (left.get(key) ?? 0) + 1);
    gone += 1;
  }
  if (gone === 0) return false;
  let marked = 0;
  for (const { 0: sign, index } of regExpMatchAll(after, JOINT)) {
    const key = after.slice(index, index + sign.length + LETTERS);
    const count = left.get(key) ?? 0;
    if (count > 0) {
      left.set(key, count - 1);
      gone -= 1;
    } else if (key.includes("[") || key.includes("=")) marked += 1;
  }
  return gone > marked;
}

const HIDDEN_NAME =
  /(?<![\w$])([A-Za-z_]\w*)\s{0,4}\+?=\s{0,4}["']?[^\s;|&"'`]{0,200}?\[redacted[^\][]{0,60}\]/gi;
/** A name or an option that says itself that its value is run: `…_PASSWORD_COMMAND`, `--password-command`. */
const hidesProgram = regExpTester(
  /(?:(?<![\w-])--[\w-]*(?:command|cmd|helper|hook|program|script)\s{1,4}|(?:command|cmd|helper|hook|program|script|vault[_-]password[_-]file)["']?\s{0,4}[=:]\s{0,4})["']?\[redacted/i,
);
const NAME = /[A-Za-z_]\w*/g;
/** What makes a name a value: `$NAME`, `${NAME`, `$env:NAME`, `%NAME%`, `!NAME!`. */
const SIGN = /(?:\$(?:env:)?\{?|%|!)$/i;
const SET_NAME = /(?<![^\s;|&(])([A-Za-z_]\w*)\+?=/g;

/** `$(…)` without a quote or a bracket in it, and the parts of a word: in quotes, behind a backslash, or as it stands. */
const INNER = String.raw`\$\([^()"'\x60]*\)|\$(?![('"])`;
const WORD = String.raw`(?:'[^']*'|"(?:[^"\\$\x60]|\\[^]|${INNER})*"|\\[^]|${INNER}|[^\s"'\\$\x60;|&()<>])+`;
const TOKEN = new RegExp(
  String.raw`(?:[ \t]|\\\r?\n|\r(?=\n))+|(?<![^ \t\n;|&(])(#[^\n]*)|(${WORD})|(\d?(?:<<<|>[>|]?|<(?![<(]))(?!\()(?:&[\d-]?)?|&>>?)|([;|&()\n]+)|([^])`,
  "g",
);

interface Command {
  readonly words: readonly string[];
  /** Which word names the program, and its name without a folder of the system. */
  readonly first: number;
  readonly program: string;
  /** What it prints goes straight to the next one. */
  readonly isPiping: boolean;
}

const withoutQuotes = (word: string): string =>
  word.replaceAll(
    /'([^']*)'|"((?:[^"\\]|\\[^])*)"|\\([^])/g,
    (_, asItIs?: string, inQuotes?: string, sign?: string) =>
      asItIs ?? inQuotes?.replaceAll(/\\([^])/g, bare) ?? bare("", sign!),
  );
/** What stands behind a backslash; a line that goes on in the next one has nothing there. */
const bare = (_: string, sign: string): string => (sign === "\n" ? "" : sign);

/** The commands of `line`, their words without quotes; undefined where this cannot say where they end. */
function commandsOf(line: string): readonly Command[] | undefined {
  const commands: Command[] = [];
  let words: string[] = [];
  for (const [, note, word, arrow, end, other] of regExpMatchAll(`${line}\n`, TOKEN)) {
    if (other !== undefined || (end !== undefined && regExpTest(/\(\s*\)/, end))) return undefined;
    // Only a shell leaves a note out: what stands in it is looked at as well.
    if (note !== undefined && regExpTest(/[$%!]/, note)) return undefined;
    if (word !== undefined) words.push(withoutQuotes(word));
    else if (arrow !== undefined) words.push(arrow);
    else if (end !== undefined) {
      if (words.length > 0)
        commands.push({ words, ...programOf(words), isPiping: regExpTest(/^\|&?\s*$/, end) });
      words = [];
    }
  }
  return commands;
}

/** Output that goes on to a file or to another program. */
const goesOn = regExpTester(
  /(?<![|>])\|(?!\|)|>(?!>?\s{0,9}(?:&\s{0,9}[\d-]|\/dev\/(?:null|stdout|stderr|tty)(?![\w/])))/,
);

/** Whether `line` does more with a value that `shown` hides than to give it to a program that takes a login. */
function runsHidden(line: string, shown: string): boolean {
  if (hidesProgram(shown)) return true;
  const names = new Set(regExpMatchAll(shown, HIDDEN_NAME).map(([, name]) => name!));
  if (names.size === 0) return false;
  // `$_` is the last word of the command before.
  names.add("_");
  const commands = commandsOf(line);
  const variables = new Set<string>();
  const texts = commands?.flatMap(({ program, words }) =>
    PRINTS.has(program) || LOGIN_LETTERS.has(program) ? [] : words,
  );
  for (const text of texts ?? [line])
    for (const [, name] of regExpMatchAll(text, SET_NAME))
      if (names.has(name!)) variables.add(name!);
  if (commands === undefined) {
    const text = line.replaceAll(/\\\r?\n/g, "");
    if (variables.size > 0 && (listsInText(text) || makesNames(text))) return true;
    return regExpMatchAll(text, NAME).some(({ 0: name, index }) => {
      if (!names.has(name)) return false;
      const behind = text.slice(index + name.length, index + name.length + 9);
      return (
        regExpTest(SIGN, text.slice(Math.max(0, index - 6), index)) ||
        (variables.has(name) && !regExpTest(/^\s*\+?[=:]/, behind))
      );
    });
  }
  const isSeen = !goesOn(line);
  if (variables.size > 0) {
    if (
      commands.some(({ words }) =>
        words.some((word) => (isText(word) || word.includes("${!")) && makesNames(word)),
      )
    )
      return true;
    if ((!isSeen || line.includes("$(")) && commands.some(listsVariables)) return true;
  }
  // A value can stand in front of the command that gave its name.
  for (let round = 0, known = 0; known < names.size; round += 1) {
    known = names.size;
    if (
      round > 3 ||
      !commands.every((one, at) => isKnown(one, commands[at + 1], isSeen, names, variables))
    )
      return true;
  }
  return false;
}

/** Words in front of a program. */
const IN_FRONT = new Set(
  "if then elif else while until do ! { sudo time nohup nice command builtin exec".split(" "),
);
const SETS = new Set(["export", "local", "readonly", "declare", "typeset", "set", "unset"]);
const COMPARES = new Set(["[", "[[", "test"]);
const PRINTS = new Set(["echo", "printf"]);
/** What they get can give another word a new meaning. */
const CHANGES = new Set(["eval", "alias", "function"]);
/** Programs that take a login behind an option of one letter, and those that take it in `name=value` or `--name value`. */
const LOGIN_LETTERS = new Map(
  Object.entries({
    curl: "uUHb",
    wget: "U",
    sshpass: "p",
    psql: "U",
    mysql: "up",
    mysqldump: "up",
    mariadb: "up",
    "redis-cli": "au",
    twine: "up",
  }),
);
const TAKES_FIELD = new Set([
  ...LOGIN_LETTERS.keys(),
  ..."docker podman kubectl helm gh glab npm pnpm yarn aws gcloud az".split(" "),
]);
const TAKES_ADDRESS = new Set([...TAKES_FIELD, "git"]);
const takesLogin = regExpTester(
  /(?:token|secret|(?<!ask)pass(?:word|wd|phrase)?|pwd|key|auth(?:orization)?|credential|user(?:name)?|login)s?(?:[_-]?(?:\d+|id))?$/i,
);
const FIELD = /(?:^|[^\w-])["']?([\w-]+)["']?[:=]\s*(?:[A-Za-z]+\s+)?$/;
/** `-u`, and `-su`: the letters in front take no value. */
const LETTERS_OF_OPTION = /^-[sSfkLvig]*([A-Za-z])$/;
const isTextOption = regExpTester(/^--(?:proxy-)?(?:header|cookie)$/);
const isNameOption = regExpTester(/^(?:-e|--env|--build-arg|--secret)(?:=|$)/);
/** Options whose value is run or read as a text of commands. */
const runsItsValue = regExpTester(
  /^(?:-[A-Za-z]*[ceK]|--?(?:config|command|execute|eval|call)$)|entrypoint|command|exec|pager|editor|askpass|alias|scripts?[.[]/i,
);

const setsName = regExpTester(/^[A-Za-z_]\w*\+?=/);
/** `./curl` is another program than `/usr/bin/curl`. */
const withoutFolder = (word: string): string => word.replace(/^\/(?:usr\/(?:local\/)?)?bin\//, "");

/** The program of a command, and which word names it. */
function programOf(words: readonly string[]): Pick<Command, "first" | "program"> {
  let first = 0;
  while (first < words.length && (IN_FRONT.has(words[first]!) || setsName(words[first]!)))
    first += 1;
  return { first, program: withoutFolder(words[first] ?? "") };
}

const ALWAYS_LISTS = new Set(["env", "printenv"]);
const LISTS = new Set(["set", "export", "declare", "typeset"]);
/** In a text of commands, where one of them can begin. */
const BEGIN = String.raw`(?:^|[;|&({\n"'\x60])\s{0,9}(?:(?:if|then|elif|else|while|until|do|!|sudo|time|nohup|nice|command|builtin|exec|env|timeout|setsid|-\S{1,40}|\d\S{0,9}|\w+=\S{0,99})\s{1,9}){0,6}`;
const listsInText = regExpTester(
  new RegExp(
    String.raw`${BEGIN}(?:set|(?:env|printenv)(?:\s{1,9}(?:-\w+|\w+=\S{0,99})){0,5}|(?:export|declare|typeset)(?:\s{1,9}-\w+){0,3})\s{0,9}(?:$|[;|&)>\n"'\x60])|/environ(?!\w)`,
  ),
);
/** The name of a variable is put together there, or another word gets a new meaning. */
const makesNames = regExpTester(
  new RegExp(String.raw`${BEGIN}(?:eval|alias|function)(?![\w-])|\$\{!`),
);
/** A word that holds more than one: a text of commands, or an ordinary text. */
const isText = regExpTester(/[\s;|&(]/);

/** Whether a command prints all variables at once, also behind another program: `timeout 2 env`. */
function listsVariables({ words, program }: Command): boolean {
  const arrow = words.findIndex((word) => regExpTest(/^(?:\d?[<>]|&>)/, word));
  const end = arrow < 0 ? words.length : arrow;
  // The last word that is no option, no value of one and no `NAME=value`.
  let at = end - 1;
  let sets = false;
  for (; at >= 0; at -= 1) {
    const isSet = setsName(words[at]!);
    sets ||= isSet;
    if (!isSet && !words[at]!.startsWith("-") && !regExpTest(/^-[uC]$/, words[at - 1] ?? "")) break;
  }
  const name = withoutFolder(words[at] ?? "");
  const lists =
    ALWAYS_LISTS.has(name) || (LISTS.has(name) && !sets && (name !== "set" || at === end - 1));
  return (
    (lists && !PRINTS.has(program)) ||
    words.some((word) => word.endsWith("/environ") || (isText(word) && listsInText(word)))
  );
}

/** Whether a command signs in somewhere: `docker login`, `gh auth login`. */
function signsIn({ words, first, program }: Command): boolean {
  const at = regExpTest(/^(?:auth|registry)$/, words[first + 1] ?? "") ? first + 2 : first + 1;
  return TAKES_FIELD.has(program) && words[at] === "login";
}

/** Whether each hidden value of `command`, and each name of one, stands where it is known to do nothing else. */
function isKnown(
  command: Command,
  next: Command | undefined,
  isSeen: boolean,
  names: Set<string>,
  variables: Set<string>,
): boolean {
  const { words, first, program, isPiping } = command;
  if (CHANGES.has(program) && variables.size > 0) return false;
  const isLogin = signsIn(command);
  // `[[ -n $A && -n $B ]]`: the second half begins with its sign.
  const isComparing = COMPARES.has(program) || (first === 0 && regExpTest(/^-[nz]$/, program));
  return words.every((word, at) => {
    // What stands in `$(…)` goes to another command.
    const isInner = word.includes("$(");
    return regExpMatchAll(word, NAME).every(({ 0: name, index }) => {
      if (!names.has(name)) return true;
      const before = word.slice(Math.max(0, index - 200), index);
      const option = words[at - 1] ?? "";
      const sign = regExpExec(SIGN, before)?.[0];
      if (sign === undefined) {
        const isSet = regExpTest(/^\+?=/, word.slice(index + name.length, index + name.length + 2));
        return (
          !variables.has(name) ||
          (isSet && regExpTest(/(?:^|[\s;|&(])$/, before)) ||
          (!isInner &&
            ((SETS.has(program) && word === name) ||
              isComparing ||
              (PRINTS.has(program) && isSeen) ||
              (TAKES_FIELD.has(program) && (isNameOption(option) || isNameOption(word)))))
        );
      }
      if (isInner) return false;
      const value = before.slice(0, -sign.length);
      if (at < first || SETS.has(program)) {
        // PowerShell: `$env:NAME = "…"`. Under a name that takes no login a program can run it by itself, as with `EDITOR`.
        const other = index > 200 ? undefined : regExpExec(/^([A-Za-z_]\w*)\+?=$/, value)?.[1];
        if (other === undefined || !takesLogin(other)) return false;
        names.add(other);
        variables.add(other);
        return true;
      }
      if (at === first)
        return (
          sign.toLowerCase() === "$env:" &&
          value === "" &&
          regExpTest(/^\s*=/, word.slice(index + name.length) + (words[at + 1] ?? ""))
        );
      if (isComparing)
        return (
          regExpTest(/^(?:-[nz]|[!=]?=)$/, option) || regExpTest(/^[!=]?=$/, words[at + 1] ?? "")
        );
      if (PRINTS.has(program))
        return (
          !words[first + 1]!.startsWith("-v") &&
          (isSeen || (isPiping && next !== undefined && signsIn(next)))
        );
      if (runsItsValue(value)) return false;
      const field = regExpExec(FIELD, value)?.[1];
      if (runsItsValue(option) && !(option === "-e" && field !== undefined)) return false;
      if (regExpTest(/:\/\/[\w.%+-]*:?$/, value))
        return (
          TAKES_ADDRESS.has(program) &&
          regExpTest(/^\}?@/, word.slice(index + name.length, index + name.length + 2))
        );
      if (field !== undefined && TAKES_FIELD.has(program) && takesLogin(field)) return true;
      if (isLogin && option === "<<<") return true;
      if (value === "" && option.startsWith("--") && TAKES_FIELD.has(program) && takesLogin(option))
        return true;
      if (isTextOption(option)) return program === "curl" && field !== undefined;
      const letters = isLogin ? "up" : (LOGIN_LETTERS.get(program) ?? "");
      const letter = regExpExec(
        LETTERS_OF_OPTION,
        value === "" || field !== undefined ? option : value,
      )?.[1];
      return letter !== undefined && letters.includes(letter);
    });
  });
}
