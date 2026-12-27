/**
 * Whether the name of a script of the project says that it puts something out: `npm run deploy`, `make release`,
 * `node publish.js`. far-acts.ts knows the commands themselves and far-scripts.ts reads what a script runs; a script whose text
 * says nothing (`node deploy.mjs`) is only known by its name. Such a line asks each time, also in a trusted folder; exactly this
 * line can be allowed for the chat. Every question here has to be worth it: only a name that begins with the word counts, and
 * what stands behind a program of the person's own (`node cli.js release`) never does.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { commandsWrittenIn } from "@omega/core";
import { regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
import { type ApprovalRule, matchApprovalRule } from "./approval-rules.js";
import { isKnownProgram, programOf } from "./far-acts.js";
import {
  BEFORE,
  commandsOfScripts,
  NAMES_PACKAGES,
  OTHER_NAMES,
  PACKAGES,
  SHELL_FILE,
  SHELLS,
  TARGETS,
  TASKS,
} from "./far-scripts.js";
import { commandMatchesApprovedPrefix } from "./operator-state.js";
import { foldersOfLine } from "./other-computer.js";
import type { CardYes } from "./types.js";

const listOf = (words: string): ReadonlySet<string> => new Set(words.split(" "));
/** Words that a name begins with when it puts something out. */
const OUT = listOf("deploy release publish");
/**
 * `deploy:status`, `release:check` and `release-notes` only look, `release:build` and `deploy:local` stay here. `deploy:test` and
 * `deploy:preview` put something out.
 */
const PUTS_NOTHING_OUT = listOf(
  "check checks verify validate lint status list logs log history diff info help plan dry dryrun notes note changelog build local localhost",
);
/** `release:build-and-push` does both. */
const JOINS = listOf("and then n");
/** `deploy.test.js` is a test. */
const TESTS = listOf("test tests spec specs e2e");
/** Options that say that the line only looks, as in far-acts.ts. */
const LOOKS = /^(?:--help|-h|--version|--dry-?run|--dry|--list|--check|--plan)$/u;
/** Folders of tests. */
const TEST_FOLDER = /(?:^|[\\/])(?:tests?|specs?|__tests__|e2e|fixtures?|mocks?|__mocks__)[\\/]/iu;
/** Options that take the word behind them. */
const TAKES_NEXT =
  /^(?:-[CwFf]|--(?:prefix|cwd|dir|directory|workspace|filter|file|makefile|justfile|working-directory|taskfile))$/u;
/** These print what they would do. */
const ONLY_PRINTS: ReadonlyMap<string, RegExp> = new Map([
  ["just", /^(?:-n|--dry-run|-l|--list|--summary|-s|--show|--dump|--evaluate|--version|--help)$/u],
  ["task", /^(?:-n|--dry|-l|-a|--list(?:-all)?|--summary|--status|--version|--help)$/u],
]);
const MAKES = listOf("make gmake");
const INTERPRETERS = listOf("node tsx ts-node python python2 python3 py ruby perl php deno bun");
/** Options of an interpreter that load the file behind them first. */
const LOADS = /^(?:-r|--require|--import|--loader|--experimental-loader|--env-file)$/u;
/** Behind these stands a text or a check, and no file is started: `node -e`, `python3 -c`, `php -l`. */
const STARTS_NOTHING = /^(?:-[a-z]*[ecpnl]|--(?:eval|print|test|check))$/u;
/** Programs that run the tasks of a file by name. */
const NAMED_TASKS = listOf("rake gulp grunt invoke inv fab mage doit");
/** `uv run deploy.py`, `poetry run python deploy.py`, `go run ./cmd/deploy`. */
const RUNS_BEHIND = listOf("uv poetry pipenv pdm hatch rye go");
/** Files that start a tool with words of its own; far-acts.ts knows those. */
const WRAPPERS = listOf("gradlew mvnw mvnd rebar3 configure");
const RUNS_NAMED = listOf("run run-script");
/** Commands of the package managers themselves, behind which no script is named. */
const OWN_VERBS =
  /^(?:|publish|exec|dlx|x|create|init|ci|link|unlink|why|patch|store|cache|audit|version|prune|dedupe|rebuild|update|upgrade|up|import|set|global|fetch|pack|login|logout|workspaces?)$/u;
const SETTING = /^[A-Za-z_]\w*=/u;

/** `deployProd` and `release-it` in small words. */
const partsOf = (word: string): readonly string[] =>
  word
    .split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/u)
    .map((part) => part.toLowerCase())
    .filter((part) => part !== "");
const has = (parts: readonly string[], list: ReadonlySet<string>): boolean =>
  parts.some((part) => list.has(part));

/** A script, target or task, or a file. */
interface Name {
  readonly word: string;
  readonly isFile: boolean;
}

/** The word that a name begins with, or undefined. */
function saidByName({ word, isFile }: Name): string | undefined {
  const parts = partsOf(isFile ? nameOfFile(word) : word);
  const [first = ""] = parts;
  if (!OUT.has(first) || (isFile && has(parts, TESTS))) return undefined;
  if (has(parts, PUTS_NOTHING_OUT) && !has(parts, JOINS)) return undefined;
  return first;
}

/** What one command starts, and the words that go to it. */
interface Started {
  readonly names: readonly Name[];
  readonly words: readonly string[];
}
const scripts = (words: readonly string[]): readonly Name[] =>
  words.map((word) => ({ word, isFile: false }));
const aFile = (word: string, words: readonly string[]): Started | undefined =>
  regExpTest(TEST_FOLDER, word) ? undefined : { names: [{ word, isFile: true }], words };

const withoutPlaces = (words: readonly string[]): readonly string[] =>
  words.filter(
    (word, at) => !regExpTest(TAKES_NEXT, word) && !regExpTest(TAKES_NEXT, words[at - 1] ?? ""),
  );
const nameOfFile = (word: string): string =>
  regExpReplace(word.split(/[\\/]/u).at(-1) ?? word, /\.[A-Za-z0-9]{1,5}$/u, "");
const isPlain = (word: string): boolean => !word.startsWith("-") && !word.includes("=");

function startedBy(command: string): Started | undefined {
  const all = command.split(/[\s'"`;|&()<>{}]+/u).filter((word) => word !== "");
  let start = all.findIndex((word) => !regExpTest(SETTING, word));
  while (BEFORE.has(programOf(all[start] ?? "")) || all[start] === "watch")
    start = all.findIndex(
      (word, at) => at > start && !regExpTest(/^-|^\d/u, word) && !regExpTest(SETTING, word),
    );
  if (start < 0) return undefined;
  return ofProgram(all[start]!, all.slice(start + 1));
}

function ofProgram(written: string, behind: readonly string[]): Started | undefined {
  const program = programOf(written);
  const rest = withoutPlaces(behind);
  const prints = ONLY_PRINTS.get(program);
  if (prints !== undefined && rest.some((word) => regExpTest(prints, word))) return undefined;
  if (RUNS_BEHIND.has(program)) {
    const at = rest.findIndex((word) => !word.startsWith("-"));
    if (rest[at] !== "run") return undefined;
    const own = rest.slice(at + 1).filter((word, index) => index > 0 || !word.startsWith("-"));
    const first = own[0] ?? "";
    if (INTERPRETERS.has(programOf(first))) return ofProgram(first, own.slice(1));
    return regExpTest(/[\\/]|\.\w+$/u, first)
      ? aFile(first, own.slice(1))
      : { names: scripts(own.slice(0, 1)), words: own.slice(1) };
  }
  if (TARGETS.has(program) || TASKS.has(program) || NAMED_TASKS.has(program)) {
    if (program === "deno" && rest[0] !== "task") return ofFile(rest, ["run"]);
    // `make release` alone: `make build release` and `make -C build release` build.
    if (
      MAKES.has(program) &&
      (behind.some((word) => word.startsWith("-")) || rest.filter(isPlain).length > 1)
    )
      return undefined;
    const own =
      program === "deno" || (program === "composer" && RUNS_NAMED.has(rest[0] ?? ""))
        ? rest.slice(1)
        : rest;
    if (program === "composer" && NAMES_PACKAGES.has(own[0] ?? "")) return undefined;
    // `just deploy production` starts one; `make release/app` makes a file.
    const names = own
      .filter(isPlain)
      .slice(0, 1)
      .filter((word) => !word.includes("/"));
    return { names: scripts(names), words: own.filter((word) => !isPlain(word)) };
  }
  if (program === "bundle" && rest[0] === "exec") return ofProgram(rest[1] ?? "", rest.slice(2));
  if (PACKAGES.has(program)) return ofPackages(program, rest);
  if (SHELLS.has(program) || INTERPRETERS.has(program)) return ofFile(rest, []);
  const isOwnFile = regExpTest(/[\\/]/u, written) || regExpTest(SHELL_FILE, written);
  if (!isOwnFile || isKnownProgram(program) || WRAPPERS.has(program)) return undefined;
  return aFile(written, rest);
}

/** `node -r dotenv/config scripts/deploy.js production`, `python3 -m scripts.release`. */
function ofFile(all: readonly string[], verbs: readonly string[]): Started | undefined {
  const words = all.filter(
    (word, at) => !regExpTest(LOADS, word) && !regExpTest(LOADS, all[at - 1] ?? ""),
  );
  const at = words.findIndex((word) => !word.startsWith("-") && !verbs.includes(word));
  const options = words.slice(0, Math.max(at, 0));
  if (at < 0 || options.some((word) => regExpTest(STARTS_NOTHING, word))) return undefined;
  const isModule = options.includes("-m");
  return aFile(isModule ? words[at]!.split(".").at(-1)! : words[at]!, words.slice(at + 1));
}

function ofPackages(program: string, rest: readonly string[]): Started | undefined {
  if (!regExpTest(/^(?:npm|pnpm|yarn|bun)$/u, program)) {
    const end = rest.indexOf("--");
    const before = end < 0 ? rest : rest.slice(0, end);
    const own = before.filter(isPlain);
    if (program === "nx" || program === "lerna") {
      // `nx run web:deploy:production`, `nx deploy web`, `nx affected -t deploy`: behind the task stand projects.
      const at = before.findIndex((word) => regExpTest(/^(?:-t|--targets?)$/u, word));
      const named = before
        .map((word) => regExpExec(/^--targets?=(.+)$/u, word)?.[1])
        .find((word) => word !== undefined);
      const task = at >= 0 ? before[at + 1] : (named ?? own.find((word) => !RUNS_NAMED.has(word)));
      return task === undefined
        ? undefined
        : { names: scripts([task.split(":")[1] ?? task]), words: [] };
    }
    // `run-s build deploy`, `concurrently npm:deploy`, `turbo run deploy`
    const names = own.map((word) => regExpReplace(word, /^(?:npm|pnpm|yarn|bun):/u, ""));
    return { names: scripts(names.filter((word) => !RUNS_NAMED.has(word))), words: [] };
  }
  const plain = rest.filter(isPlain);
  // `yarn workspace web deploy`, `yarn workspaces foreach run deploy`
  if (plain[0] === "workspace")
    return ofPackages(program, rest.slice(rest.indexOf(plain[1] ?? "") + 1));
  const written = plain[0] ?? "";
  const verb = Object.hasOwn(OTHER_NAMES, written) ? OTHER_NAMES[written]! : written;
  const run = plain.findIndex((word) => RUNS_NAMED.has(word));
  const isRun = RUNS_NAMED.has(verb) || (verb === "workspaces" && run > 0);
  if (!isRun && program === "npm" && !regExpTest(/^(?:test|start|stop|restart)$/u, verb))
    return undefined;
  if (!isRun && (NAMES_PACKAGES.has(verb) || regExpTest(OWN_VERBS, verb))) return undefined;
  const name = isRun ? plain[Math.max(run, 0) + 1] : verb;
  if (name === undefined) return undefined;
  const words = rest.slice(rest.indexOf(name) + 1);
  if (program === "bun" && regExpTest(/[\\/]|\.[cm]?[jt]sx?$/u, name)) return aFile(name, words);
  // npm keeps what stands in front of `--` for itself: `npm run deploy --dry-run` deploys.
  const own =
    program === "npm"
      ? words.slice(words.indexOf("--") < 0 ? words.length : words.indexOf("--"))
      : words;
  return { names: scripts([name]), words: own };
}

/** How a script says that it knows such an option. */
const KNOWS: readonly (readonly [option: RegExp, text: RegExp])[] = [
  [/^--dry/u, /dry[-_]?run|--dry\b/iu],
  [/^(?:--help|-h)$/u, /--help|-h\b|\busage\b|argparse|commander|yargs|\bclick\b/iu],
  [/^--version$/u, /--version|argparse|commander|yargs/iu],
  [/^--list$/u, /--list\b/u],
  [/^--check$/u, /--check\b/u],
  [/^--plan$/u, /--plan\b/u],
];
const LARGEST_READ = 200_000;

/** `npm run deploy -- --dry-run`, `yarn deploy --dry-run`: the script of this folder gets what stands behind its name. */
const HANDS_ON =
  /^\s*(?:npm\s+run(?:-script)?\s+(\S+)\s+--|(?:pnpm|yarn|bun)\s+(?:run\s+)?(\S+))\s/u;

/** Whether the text of a file is seen to say it. A pipe or a device says that it is empty, and never ends. */
function speaksOf(file: string, said: RegExp): boolean {
  try {
    const state = statSync(file);
    return (
      state.isFile() && state.size <= LARGEST_READ && regExpTest(said, readFileSync(file, "utf8"))
    );
  } catch {
    return false;
  }
}

/**
 * `./deploy.sh --dry-run` puts nothing out when the script knows that option, and that is only so where its text is seen to say
 * it: every other script would run for real. It has to be sure which file gets the option: a script of package.json is one
 * command, nothing names another folder, and each file that can be meant says it.
 */
function onlyLooks({ names, words }: Started, command: string, line: string, cwd: string): boolean {
  const option = words.find((word) => regExpTest(LOOKS, word));
  const said = KNOWS.find(([one]) => option !== undefined && regExpTest(one, option))?.[1];
  const [name] = names;
  if (said === undefined || name === undefined) return false;
  if (command.split(/\s+/u).some((word) => regExpTest(TAKES_NEXT, word.split("=")[0] ?? "")))
    return false;
  let file: Name | undefined = name;
  if (!name.isFile) {
    const handed = regExpExec(HANDS_ON, command);
    const started = commandsOfScripts(line, cwd);
    if ((handed?.[1] ?? handed?.[2]) !== name.word || started.length !== 1) return false;
    file = startedBy(started[0] ?? "")?.names[0];
  }
  if (file?.isFile !== true || regExpTest(/^[\\/]{2}/u, file.word)) return false;
  const { word } = file;
  const meant = [cwd, ...foldersOfLine(line, cwd)]
    .map((folder) => path.resolve(folder, word))
    .filter((one) => existsSync(one));
  return meant.length > 0 && meant.every((one) => speaksOf(one, said));
}

/**
 * The word that the name of a script in this line begins with, when that says that it puts something out. A command that the
 * person allowed is passed over.
 */
export function wordThatGoesOut(
  line: string,
  cwd: string,
  isAllowed: (command: string) => boolean = () => false,
): string | undefined {
  for (const command of commandsWrittenIn(line).commands) {
    const started = startedBy(command);
    if (started === undefined) continue;
    const found = started.names.map(saidByName).find((word) => word !== undefined);
    if (found !== undefined && !onlyLooks(started, command, line, cwd) && !isAllowed(command))
      return found;
  }
  return undefined;
}

/** What the person allowed in the chat, with `/approve` and with "always". */
export interface AllowedByPerson {
  readonly prefixes: () => readonly string[];
  readonly rules: () => readonly ApprovalRule[];
}

/**
 * The same for the lines of a call, less what the person said yes to before: `/approve npm run` covers `npm run deploy`, and an
 * "always" that was saved covers exactly its line.
 */
export function wordToAskAbout(
  lines: readonly (string | undefined)[],
  cwd: string,
  allowed: AllowedByPerson | undefined,
): string | undefined {
  const isAllowed = (command: string): boolean =>
    allowed?.prefixes().some((prefix) => commandMatchesApprovedPrefix(command, prefix)) === true;
  for (const line of lines) {
    const word = line === undefined ? undefined : wordThatGoesOut(line, cwd, isAllowed);
    if (word !== undefined && matchApprovalRule(allowed?.rules() ?? [], line!) === undefined)
      return word;
  }
  return undefined;
}

/** The sentence for the card, as it stands there in a folder that is not trusted. */
export const goesOutInWords = (word: string): string =>
  word !== "deploy"
    ? `this publishes something (${word})`
    : `this can change things outside this computer (${word})`;

/** What a line does, without the answers that its scripts would have. */
export const withoutAnswers = ({
  always: _always,
  because: _because,
  again: _again,
  brief: _brief,
  note: _note,
  chatFirst: _chatFirst,
  alsoAfter: _alsoAfter,
  lasting: _lasting,
  ...card
}: CardYes): CardYes => card;
