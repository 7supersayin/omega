/**
 * Whether the name of what a line starts says that something leaves this computer: `npm run deploy`, `make release`,
 * `./run.sh --deploy production`. far-acts.ts knows the commands themselves and far-scripts.ts reads what a script runs; a
 * script whose text says nothing (`node deploy.mjs`) is only known by its name. Read are the scripts, targets and tasks of a
 * project and its own files. Such a line asks each time, also in a trusted folder; exactly this line can be allowed for the chat.
 */
import { commandsWrittenIn } from "@omega/core";
import { regExpReplace, regExpTest } from "../own-fields.js";
import type { CardYes } from "./types.js";
import { isKnownProgram, programOf } from "./far-acts.js";
import {
  BEFORE,
  commandsOfScripts,
  NAMES_PACKAGES,
  OTHER_NAMES,
  PACKAGES,
  SHELLS,
  SHELL_FILE,
  TARGETS,
  TASKS,
} from "./far-scripts.js";

const listOf = (words: string): ReadonlySet<string> => new Set(words.split(" "));
/** Words that say that something goes out. */
const OUT = listOf(
  "deploy undeploy redeploy deployment publish unpublish release ship upload push promote rollback rollout",
);
/** Only together with a place that others use: `migrate:prod` and not `build:prod`. */
const LIVE = listOf("prod production");
/** What looks at the thing behind it, or in front of it: `deploy:status`, `release-notes`. */
const READS = listOf(
  "status list ls log logs notes note changelog history info help show view diff plan dry dryrun local localhost",
);
/** What tests or looks for something: the words behind it are names of tests and texts. */
const TESTS = listOf(
  "test tests spec specs e2e unit jest vitest pytest unittest mocha ava playwright cypress lint eslint typecheck tsc check verify validate format prettier search find grep mock",
);
/** What works here: a build for production is a build. */
const WORKS_HERE = listOf(
  "build builds compile bundle assemble package dist start serve server dev watch preview install ci deps config docs doc storybook analyze generate gen types clean",
);
/** `test-and-deploy` does both. */
const JOINS = listOf("and then n");
/** Options that take the word behind them. */
const TAKES_NEXT =
  /^(?:-[CwFf]|--(?:prefix|cwd|dir|directory|workspace|filter|file|makefile|justfile|working-directory|taskfile))$/u;
/** These print what they would do. */
const ONLY_PRINTS: ReadonlyMap<string, RegExp> = new Map([
  [
    "make",
    /^(?:-n|--just-print|--dry-run|--recon|-q|--question|-p|--print-data-base|--version|--help)$/u,
  ],
  [
    "gmake",
    /^(?:-n|--just-print|--dry-run|--recon|-q|--question|-p|--print-data-base|--version|--help)$/u,
  ],
  ["just", /^(?:-n|--dry-run|-l|--list|--summary|-s|--show|--dump|--evaluate|--version|--help)$/u],
  ["task", /^(?:-n|--dry|-l|-a|--list(?:-all)?|--summary|--status|--version|--help)$/u],
]);
const INTERPRETERS = listOf("node tsx ts-node python python2 python3 py ruby perl php deno bun");
/** Files that start a tool with words of its own; far-acts.ts knows those. */
const WRAPPERS = listOf("gradlew mvnw mvnd rebar3 configure");
/** Options of an interpreter that load the file behind them first. */
const LOADS = /^(?:-r|--require|--import|--loader|--experimental-loader|--env-file)$/u;
const RUNS_NAMED = listOf("run run-script");

/** `deployProd` and `release-it` in small words. `prepublishOnly` and `predeploy` run before it and build; `postpublish` goes on with it. */
const partsOf = (word: string): readonly string[] =>
  word
    .split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/u)
    .map((part) => part.toLowerCase())
    .filter((part) => part !== "")
    .map((part) => (part.startsWith("post") && OUT.has(part.slice(4)) ? part.slice(4) : part));

const has = (parts: readonly string[], list: ReadonlySet<string>): boolean =>
  parts.some((part) => list.has(part));

/** The word of a name that says it, or undefined. */
function saidByName(parts: readonly string[]): string | undefined {
  const at = parts.findIndex((part) => OUT.has(part));
  if (at >= 0) {
    const before = parts.slice(0, at);
    const word = parts[at]!;
    const isApart =
      !has(before, JOINS) &&
      (has(before, TESTS) || (word === "release" && has(before, WORKS_HERE)));
    // In `build-release-and-push` the second word counts.
    if (isApart) return saidByName(parts.slice(at + 1));
    return has(parts.slice(at + 1), READS) || has(before, READS) ? undefined : word;
  }
  return has(parts, TESTS) || has(parts, WORKS_HERE) || has(parts, READS)
    ? undefined
    : parts.find((part) => LIVE.has(part));
}

/** The same for the words behind a script: options, settings and plain words, no paths and no names of files. */
function saidByWords(words: readonly string[], name: readonly string[]): string | undefined {
  if (has(name, TESTS)) return undefined;
  const isBuilt = has(name, WORKS_HERE);
  const plain = words.filter((word) => !word.startsWith("-"));
  if (READS.has((plain[0] ?? "").toLowerCase())) return undefined;
  for (const word of words) {
    if (!regExpTest(/^-{0,2}[A-Za-z][\w:-]{0,60}(?:=[\w:-]{0,60})?$/u, word)) continue;
    const [key = "", value = ""] = regExpReplace(word, /^-+/u, "").split("=");
    const parts = partsOf(key);
    // `--release` builds, `--no-deploy` and `--skip-publish` leave it out.
    const out =
      word === "--release" || regExpTest(/^(?:no|skip|without|dont)(?:-|$)/iu, key)
        ? undefined
        : parts.find((part) => OUT.has(part));
    const behind = plain[plain.indexOf(word) + 1] ?? "";
    if (
      out !== undefined &&
      !has(parts, READS) &&
      !(plain.includes(word) && READS.has(behind.toLowerCase()))
    )
      return out;
    if (isBuilt) continue;
    const live = [...parts, ...partsOf(value)].find((part) => LIVE.has(part));
    if (live !== undefined) return live;
  }
  return undefined;
}

/** What one command starts: its names, and the words that go to it. */
interface Started {
  readonly names: readonly string[];
  readonly words: readonly string[];
}

const withoutPlaces = (words: readonly string[]): readonly string[] =>
  words.filter(
    (word, at) => !regExpTest(TAKES_NEXT, word) && !regExpTest(TAKES_NEXT, words[at - 1] ?? ""),
  );
const nameOfFile = (word: string): string =>
  regExpReplace(word.split(/[\\/]/u).at(-1) ?? word, /\.[A-Za-z0-9]{1,5}$/u, "");

function startedBy(command: string): Started | undefined {
  const all = command.split(/[\s'"`;|&()<>{}]+/u).filter((word) => word !== "");
  let start = all.findIndex((word) => !regExpTest(/^[A-Za-z_]\w*=/u, word));
  if (start < 0) return undefined;
  while (BEFORE.has(programOf(all[start] ?? "")))
    start = all.findIndex(
      (word, at) => at > start && !regExpTest(/^(?:-|[A-Za-z_]\w*=|\d)/u, word),
    );
  if (start < 0) return undefined;
  const written = all[start]!;
  const program = programOf(written);
  const rest = withoutPlaces(all.slice(start + 1));
  const prints = ONLY_PRINTS.get(program);
  if (prints !== undefined && rest.some((word) => regExpTest(prints, word))) return undefined;
  if (TARGETS.has(program) || TASKS.has(program)) {
    const own =
      (program === "deno" && rest[0] === "task") ||
      (program === "composer" && RUNS_NAMED.has(rest[0] ?? ""))
        ? rest.slice(1)
        : rest;
    if (program === "deno" && own === rest) return ofFile(own, ["run"]);
    if (program === "composer" && NAMES_PACKAGES.has(own[0] ?? "")) return undefined;
    return {
      names: own.filter((word) => !word.startsWith("-") && !word.includes("=")),
      words: own.filter((word) => word.includes("=")),
    };
  }
  if (PACKAGES.has(program)) return ofPackages(program, rest);
  if (SHELLS.has(program) || INTERPRETERS.has(program)) return ofFile(rest, []);
  const isOwnFile = regExpTest(/[\\/]/u, written) || regExpTest(SHELL_FILE, written);
  if (!isOwnFile || isKnownProgram(program) || WRAPPERS.has(program)) return undefined;
  // `TARGET=production ./run.sh`; NODE_ENV says how a program works here.
  const settings = all
    .slice(0, start)
    .filter((word) => regExpTest(/^(?!NODE_ENV=|BABEL_ENV=)[A-Za-z_]\w*=/u, word));
  return { names: [nameOfFile(written)], words: [...rest, ...settings] };
}

/** `node scripts/deploy.js production`; behind `-e` and `-c` stands a program and no file. */
function ofFile(all: readonly string[], verbs: readonly string[]): Started | undefined {
  // `node -r dotenv/config deploy.js`
  const words = all.filter(
    (word, at) => !regExpTest(LOADS, word) && !regExpTest(LOADS, all[at - 1] ?? ""),
  );
  const at = words.findIndex((word) => !word.startsWith("-") && !verbs.includes(word));
  if (
    at < 0 ||
    words
      .slice(0, at)
      .some((word) => regExpTest(/^(?:-\w*[ecpn]|--(?:eval|print|test|check))$/u, word))
  )
    return undefined;
  return { names: [nameOfFile(words[at]!)], words: words.slice(at + 1) };
}

function ofPackages(program: string, rest: readonly string[]): Started | undefined {
  const plain = rest.filter((word) => !word.startsWith("-"));
  if (!regExpTest(/^(?:npm|pnpm|yarn|bun)$/u, program)) {
    // `run-s build deploy`, `concurrently npm:deploy`, `nx run web:deploy`, `turbo run deploy`
    const own = rest.slice(0, rest.indexOf("--") < 0 ? undefined : rest.indexOf("--"));
    return {
      names: own
        .filter((word) => !word.startsWith("-"))
        .map((word) => regExpReplace(word, /^(?:npm|pnpm|yarn|bun):/u, "")),
      words: [],
    };
  }
  const verb = OTHER_NAMES[plain[0] ?? ""] ?? plain[0] ?? "";
  const isRun = RUNS_NAMED.has(verb);
  // `npm publish` is a command of npm; `yarn publish` too, and far-acts.ts knows both.
  if (
    !isRun &&
    (program === "npm"
      ? !regExpTest(/^(?:test|start|stop|restart)$/u, verb)
      : NAMES_PACKAGES.has(verb) ||
        regExpTest(
          /^(?:publish|exec|dlx|x|create|init|ci|link|unlink|why|patch|store|cache|audit|version)$/u,
          verb,
        ))
  )
    return undefined;
  const name = isRun ? plain[1] : verb;
  if (name === undefined) return undefined;
  if (program === "bun" && regExpTest(/[\\/]|\.[cm]?[jt]sx?$/u, name)) return ofFile(rest, ["run"]);
  return { names: [name], words: rest.slice(rest.indexOf(name) + 1) };
}

/** The word that says that a command puts something out, for the sentence on its card. */
function saysItGoesOut(commands: readonly string[]): string | undefined {
  for (const command of commands) {
    const started = startedBy(command);
    if (started === undefined) continue;
    const names = started.names.map(partsOf);
    const found =
      names.map(saidByName).find((word) => word !== undefined) ??
      saidByWords(started.words, names[0] ?? []);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The sentence for the card, as it stands there in a folder that is not trusted. */
export const goesOutInWords = (word: string): string =>
  regExpTest(/^(?:un)?publish$|^release$|^upload$|^push$|^ship$/u, word)
    ? `this publishes something (${word})`
    : `this can change things outside this computer (${word})`;

/** Of the scripts that a script starts only a plain name of these counts: a build that uploads its maps stays a build. */
const NAMES_INSIDE = listOf("deploy publish release ship promote rollback");

/** The word in a line, or in the name of a script that one of its scripts starts: `npm run ci` runs `npm run deploy`. */
export function wordThatGoesOut(line: string, cwd: string): string | undefined {
  // The commands come without their settings, so a line that begins with one is read as it stands too.
  const first = regExpTest(/^\s*[A-Za-z_]\w*=/u, line) ? [line.split(/[;&|\n]/u)[0]!] : [];
  const own = saysItGoesOut([...commandsWrittenIn(line).commands, ...first]);
  if (own !== undefined) return own;
  for (const command of commandsOfScripts(line, cwd)) {
    const names = startedBy(command)?.names.map(partsOf) ?? [];
    const found = names
      .map(saidByName)
      .find((word) => word !== undefined && NAMES_INSIDE.has(word));
    if (found !== undefined) return found;
  }
  return undefined;
}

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
