/**
 * Whether the name of what a line starts says that something leaves this computer: `npm run deploy`, `make release`,
 * `./run.sh --deploy production`. far-acts.ts knows the commands themselves and far-scripts.ts reads what a script runs; a
 * script whose text says nothing (`node deploy.mjs`) is only known by its name. Read are the scripts, targets and tasks of a
 * project and its own files. Such a line asks each time, also in a trusted folder; exactly this line can be allowed for the chat.
 * Every question here has to be worth it: tests, builds and what only looks never ask, and a program of the person's own may
 * use words such as `push` for whatever it does.
 */
import { commandsWrittenIn } from "@omega/core";
import { regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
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
import type { CardYes } from "./types.js";

const listOf = (words: string): ReadonlySet<string> => new Set(words.split(" "));
/** Words that say that something goes out, wherever they stand. */
const OUT = listOf(
  "deploy undeploy redeploy deployment publish unpublish release promote rollback rollout",
);
/** These say it only as the name of a script, target or task: `node todo.js push milk` and `python3 ship.py` are something else. */
const OUT_IN_SCRIPTS = listOf("push upload ship");
/** Only together with something that others use: `migrate:prod`, and not `build:prod`. */
const LIVE = listOf("prod production");
/** What tests, builds or looks. A name with one of them is no act, but for `test-and-deploy` and `deploy:test`. */
const TESTS = listOf(
  "test tests tester testing spec specs e2e unit jest vitest pytest unittest mocha ava tap playwright cypress coverage lint linter eslint biome ruff typecheck types tsc check checks checker verify validate format fmt prettier search find grep mock mocks fixture fixtures stub",
);
const BUILDS = listOf(
  "build builds builder rebuild compile bundle assemble package pack dist start run serve server dev watch preview up install ci deps config docs doc storybook analyze generate gen clean prune",
);
const READS = listOf(
  "status list ls log logs notes note changelog history info help show view diff plan dry dryrun local localhost",
);
/** A database of this computer is changed with these every day; with `prod` it is another one. */
const DATABASE = listOf(
  "db database migrate migration migrations schema prisma drizzle knex typeorm sequelize",
);
/** `build-and-push` does both. */
const JOINS = listOf("and then n");
/** Options that say that the line only looks, as in far-acts.ts. */
const LOOKS = /^(?:--help|-h|--version|--dry-?run|--dry|--list|--check|--plan)$/u;
/** Folders of tests. */
const TEST_FOLDER = /(?:^|[\\/])(?:tests?|specs?|__tests__|e2e|fixtures?|mocks?|__mocks__)[\\/]/iu;
/** Options that take the word behind them. */
const TAKES_NEXT =
  /^(?:-[CwFf]|--(?:prefix|cwd|dir|directory|workspace|filter|file|makefile|justfile|working-directory|taskfile))$/u;
/** These print what they would do. */
const MAKE_PRINTS =
  /^(?:-n|--just-print|--dry-run|--recon|-q|--question|-p|--print-data-base|--version|--help)$/u;
const ONLY_PRINTS: ReadonlyMap<string, RegExp> = new Map([
  ["make", MAKE_PRINTS],
  ["gmake", MAKE_PRINTS],
  ["just", /^(?:-n|--dry-run|-l|--list|--summary|-s|--show|--dump|--evaluate|--version|--help)$/u],
  ["task", /^(?:-n|--dry|-l|-a|--list(?:-all)?|--summary|--status|--version|--help)$/u],
]);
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
/** A setting that says how a program works here: `NODE_ENV=production npm run build`. */
const HOW_IT_WORKS = /^(?:NODE|BABEL|RAILS|RACK|FLASK|DJANGO|MIX)_ENV=/u;
const SETTING = /^[A-Za-z_]\w*=/u;

/** `deployProd`, `release-it` and `e2e` in small words. */
const partsOf = (word: string): readonly string[] =>
  word
    .split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/u)
    .flatMap((part) => (TESTS.has(part.toLowerCase()) ? [part] : part.split(/\d+/u)))
    .map((part) => part.toLowerCase())
    .filter((part) => part !== "");
const has = (parts: readonly string[], list: ReadonlySet<string>): boolean =>
  parts.some((part) => list.has(part));

/** A script, target or task, or a file: what a file is called says less. */
interface Name {
  readonly word: string;
  readonly isFile: boolean;
}

/** The word of a name that says it, or undefined. */
function saidByName({ word, isFile }: Name): string | undefined {
  const parts = partsOf(isFile ? nameOfFile(word) : word);
  const isAct = (part: string): boolean => OUT.has(part) || (!isFile && OUT_IN_SCRIPTS.has(part));
  const at = parts.findIndex(isAct);
  const isLive = has(parts, LIVE);
  if (at < 0) {
    // `make prod` alone can be anything.
    if (
      !isLive ||
      isFile ||
      parts.length < 2 ||
      has(parts, TESTS) ||
      has(parts, BUILDS) ||
      has(parts, READS)
    )
      return undefined;
    return parts.find((part) => LIVE.has(part));
  }
  const act = parts[at]!;
  const other = [...parts.slice(0, at), ...parts.slice(at + 1)];
  if (has(parts, JOINS)) return act;
  if (has(other, READS)) return undefined;
  // `deploy:test` puts it on the computer for tests; `test:deploy`, `release:check` and `deploy.test.js` are tests.
  if (has(other, TESTS))
    return !isFile &&
      act === "deploy" &&
      has(parts.slice(at + 1), TESTS) &&
      !isCheck(parts.slice(at + 1))
      ? act
      : undefined;
  // `build:release` and `deploy:build` build; `build:push` sends the image away.
  if (has(other, BUILDS) && !OUT_IN_SCRIPTS.has(act) && act !== "publish") return undefined;
  if ((act === "push" || act === "rollback") && has(other, DATABASE) && !isLive) return undefined;
  return act;
}
const CHECKS = listOf("lint check checks verify validate mock mocks types coverage format");
const isCheck = (parts: readonly string[]): boolean => has(parts, CHECKS);

/** The same for the words behind a script: options, settings and plain words, no paths and no names of files. */
function saidByWords(words: readonly string[], name: Name): string | undefined {
  const parts = partsOf(name.isFile ? nameOfFile(name.word) : name.word);
  if (has(parts, TESTS)) return undefined;
  const plain = words.filter((word) => !word.startsWith("-") && !word.includes("="));
  if (READS.has((plain[0] ?? "").toLowerCase())) return undefined;
  for (const word of words) {
    if (!regExpTest(/^-{0,2}[A-Za-z][\w:-]{0,60}(?:=[\w:-]{0,60})?$/u, word)) continue;
    const [key = "", value = ""] = regExpReplace(word, /^-+/u, "").split("=");
    const own = partsOf(key);
    const act = own.find((part) => OUT.has(part));
    // `--release` builds, `--no-deploy` and `--skip-publish` leave it out, `deploy status` looks.
    const isOut =
      act !== undefined &&
      word !== "--release" &&
      !regExpTest(/^(?:no|skip|without|dont)(?:-|$)/iu, key) &&
      !has(own, READS) &&
      !has(own, TESTS) &&
      !(act === "rollback" && has([...own, ...parts], DATABASE)) &&
      !(plain.includes(word) && READS.has((plain[plain.indexOf(word) + 1] ?? "").toLowerCase()));
    if (isOut) return act;
    // `node server.js production` and `./start.sh production` work here.
    if (
      has(parts, BUILDS) ||
      (name.isFile && !has(parts, DATABASE) && !regExpTest(SHELL_FILE, name.word))
    )
      continue;
    // `ENV=prod` names a place, `PROD=1` is a switch of the build.
    const live = [...(isPlain(word) || word.startsWith("-") ? own : []), ...partsOf(value)].find(
      (part) => LIVE.has(part),
    );
    if (live !== undefined) return live;
  }
  return undefined;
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
  const started = ofProgram(all[start]!, all.slice(start + 1));
  if (started === undefined || started.words.some((word) => regExpTest(LOOKS, word)))
    return undefined;
  // `STAGE=prod npm run migrate`
  const settings = all
    .slice(0, start)
    .filter((word) => regExpTest(SETTING, word) && !regExpTest(HOW_IT_WORKS, word));
  return { ...started, words: [...started.words, ...settings] };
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
    const own =
      program === "deno" || (program === "composer" && RUNS_NAMED.has(rest[0] ?? ""))
        ? rest.slice(1)
        : rest;
    if (program === "composer" && NAMES_PACKAGES.has(own[0] ?? "")) return undefined;
    // The words behind `just deploy` are names too, `make apply ENV=prod` has a setting.
    // `make release/app` makes a file.
    const names = own.filter((word) => isPlain(word) && !word.includes("/"));
    return { names: scripts(names), words: own.filter((word) => !isPlain(word)) };
  }
  if (program === "bundle" && rest[0] === "exec") return ofProgram(rest[1] ?? "", rest.slice(2));
  if (program === "cargo") {
    // `cargo run --bin deploy`, `cargo xtask release`
    const at = rest[0] === "run" ? rest.indexOf("--bin") : rest[0] === "xtask" ? 0 : -1;
    const name = at < 0 ? undefined : rest[at + 1];
    return name === undefined ? undefined : { names: scripts([name]), words: rest.slice(at + 2) };
  }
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
      // `nx run web:deploy`, `nx deploy web`, `nx affected -t deploy`: behind the task stand projects.
      const at = before.findIndex((word) => regExpTest(/^(?:-t|--targets?)$/u, word));
      const named = before
        .map((word) => regExpExec(/^--targets?=(.+)$/u, word)?.[1])
        .find((word) => word !== undefined);
      const task = at >= 0 ? before[at + 1] : (named ?? own.find((word) => !RUNS_NAMED.has(word)));
      return task === undefined
        ? undefined
        : { names: scripts([task.split(":").slice(-2).at(-1)!]), words: [] };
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

/** Of the scripts that a script starts only a plain name of these counts: a build that uploads its maps stays a build. */
const NAMES_INSIDE = listOf("deploy publish release promote rollback");

/**
 * The word in a line that says that it puts something out, or in the name of a script that one of its scripts starts:
 * `npm run ci` runs `npm run deploy`.
 */
export function wordThatGoesOut(line: string, cwd: string): string | undefined {
  // The commands come without their settings, so a part that begins with one is read as it stands too.
  const withSettings = line
    .split(/&&|\|\||[;|&\n]/u)
    .filter((part) => regExpTest(/^\s*[A-Za-z_]\w*=/u, part));
  for (const command of [...commandsWrittenIn(line).commands, ...withSettings]) {
    const started = startedBy(command);
    if (started === undefined) continue;
    const { names, words } = started;
    const found =
      names.map(saidByName).find((word) => word !== undefined) ??
      (names[0] === undefined ? undefined : saidByWords(words, names[0]));
    if (found !== undefined) return found;
  }
  for (const command of commandsOfScripts(line, cwd)) {
    const found = startedBy(command)
      ?.names.map(saidByName)
      .find((word) => word !== undefined && NAMES_INSIDE.has(word));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The sentence for the card, as it stands there in a folder that is not trusted. */
export const goesOutInWords = (word: string): string =>
  regExpTest(/^(?:(?:un)?publish|release|upload|push|ship)$/u, word)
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
