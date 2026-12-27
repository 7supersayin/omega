/**
 * What Omega stores in the open folder by itself: saved chats, long outputs, what teams did. A search that reads them finds every search
 * before it, and what it finds is stored again, so each one is longer than all the others together. They are left out when a line starts,
 * of a search with `grep` or `rg`, of `git grep --no-index`, and of a `find` that hands its files to one. Nothing else in the line
 * changes, nothing is decided here, and what people keep in `.omega` themselves is found as before.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { planTerminalExecCommand, type LocalSandbox, type SandboxRunCommand } from "@omega/core";
import { regExpReplace, regExpTest } from "../own-fields.js";
import { grepLeavesOut } from "./grep-leaves-out.js";
import type { LineChange } from "./looking-commands.js";
import { withReplacedParts, type PlainCommand } from "./plain-command-line.js";
import { searchesOf, type Search } from "./searches.js";

interface Store {
  /** What its name begins with. A line that names such a place itself is about it and searches it. */
  readonly begins: string;
  /** Where it stands, as `rg`, `git grep` and `find` take it. A name such as `chat-memory.json` can be a file of the project elsewhere. */
  readonly place: string;
  readonly isFolder: boolean;
  /** Its last name, the only one that `grep` looks at; none where a project can well have a file of that name. */
  readonly forGrep?: string;
  /** For `grep` it is left out only where the open folder has it: the name is less rare. */
  readonly ifThere?: true;
}
/** No name stands in full: the sandbox refuses a line that names this folder. */
const IN_OMEGA = ".omeg[a]/";
const TEAM_RUN = `run-${"[0-9]".repeat(15)}-*.jsonl*`;
const STORES: readonly Store[] = [
  { begins: ".tool-output", place: ".tool-output", isFolder: true, forGrep: ".tool-output" },
  {
    begins: "chat-sessions.v2",
    place: `${IN_OMEGA}chat-sessions.v2`,
    isFolder: true,
    forGrep: "chat-sessions.v2",
  },
  {
    begins: "society-copies",
    place: `${IN_OMEGA}society-copies`,
    isFolder: true,
    forGrep: "society-copies",
    ifThere: true,
  },
  {
    begins: "background-recovery",
    place: `${IN_OMEGA}background-recovery`,
    isFolder: true,
    forGrep: "background-recovery",
    ifThere: true,
  },
  { begins: "chat-sessions.json", place: `${IN_OMEGA}chat-sessions.json*`, isFolder: false },
  { begins: "chat-memory.json", place: `${IN_OMEGA}chat-memory.json*`, isFolder: false },
  {
    begins: "run-00",
    place: `${IN_OMEGA}societies/*/${TEAM_RUN}`,
    isFolder: false,
    forGrep: TEAM_RUN,
  },
];

/** Whether a word, or the value of an option such as `--include=…`, can be a place in this store. */
const isIn = (word: string, { begins }: Store): boolean =>
  word.split(/^-[\w-]+=|[\\/]/u).some((part) => part.startsWith(begins));

/** The stores to pass over, for a command with these words: none when one of them is a place in a store, and never one that is asked for. */
const leftOut = (stores: readonly Store[], words: readonly string[]): readonly Store[] =>
  words.some((one) => !regExpTest(/^-|\*/u, one) && stores.some((store) => isIn(one, store)))
    ? []
    : stores.filter((store) => !words.some((one) => isIn(one, store)));

/**
 * What Omega puts into `line`, so that its searches pass over its own stores. `root`: the open folder; a copy for a member of a team lies in
 * such a store itself. `grepCan`: the `grep` of this computer knows how to leave files out.
 */
export function withoutOwnStores(line: string, root = "", grepCan = true): readonly LineChange[] {
  if (!regExpTest(/\b(?:[ef]?grep|rg)\b/u, line)) return [];
  const around = root.split(/[\\/]/u);
  const stores = STORES.filter(({ begins }) => !around.includes(begins));
  // `{}` of `find -exec` is a plain word, and the reader knows no brackets.
  const { commands, searches } = searchesOf(line.replaceAll("{}", "__"));
  return [
    ...searches.flatMap((one) => (one.name === "rg" || grepCan ? inSearch(one, stores, root) : [])),
    ...commands.flatMap((command, at) => [
      ...inGitGrep(command, stores),
      ...inFind(line, command, commands.slice(at + 1), stores),
    ]),
  ];
}

const put = (at: number, words: readonly string[]): readonly LineChange[] =>
  words.length === 0 ? [] : [{ start: at, end: at, text: ` ${words.join(" ")}` }];

function inSearch(search: Search, stores: readonly Store[], root: string): readonly LineChange[] {
  // `grep price *`: the shell names no file with a dot in front.
  if (search.isShallow) return [];
  const { name, places, takesHidden, end } = search;
  const isHidden = (place: string): boolean => regExpTest(/(?:^|\/)\.[^./]/u, place);
  if (name === "rg" && !takesHidden && places?.some(isHidden) === false) return [];
  // Any word can name a place, or the files that are asked for, but the first one that is no option: it is what is searched for.
  const words = search.command.words.map(({ text }) => text);
  const at = words.findIndex((one) => regExpTest(/^(?:.*\/)?(?:[ef]?grep|rg)$/u, one)) + 1;
  const pattern = words.findIndex((one, i) => i >= at && !one.startsWith("-"));
  const named = words.filter((_, i) => i !== pattern);
  const left = leftOut(stores, named);
  if (name === "rg")
    return put(
      end,
      left.map(({ place }) => `--iglob '!**/${place}'`),
    );
  return put(
    end,
    left.flatMap(({ forGrep, ifThere, isFolder }) =>
      forGrep === undefined || (ifThere && !existsSync(path.join(root, ".omega", forGrep)))
        ? []
        : [`'--exclude${isFolder ? "-dir" : ""}=${forGrep}'`],
    ),
  );
}

/** `git grep` passes over what git ignores, but for these two. */
const TAKES_IGNORED = /^--no-(?:index|exclude-standard)$/u;

function inGitGrep({ words }: PlainCommand, stores: readonly Store[]): readonly LineChange[] {
  const verb = words.findIndex(({ text }) => text === "grep");
  const isGit =
    words[0].text === "git" && words.slice(1, verb).every(({ text }) => text === "--no-pager");
  const rest = words.slice(verb + 1);
  if (!isGit || verb < 1 || !rest.some(({ text }) => regExpTest(TAKES_IGNORED, text))) return [];
  const named = rest.map(({ text }) => text);
  return put(
    words.at(-1)!.end,
    leftOut(stores, named).map(
      ({ place, isFolder }) => `':(exclude,glob)**/${place}${isFolder ? "/**" : ""}'`,
    ),
  );
}

/** Programs that print what they read in the files they get. */
const PRINTS = /^(?:[ef]?grep|rg|cat|head|tail|wc|awk)$/u;
/** Options of `find` that stand for the whole search. In front of them no test may stand. */
const FOR_ALL = /^-(?:maxdepth|mindepth|xdev|mount|depth|d|daystart|follow|noleaf|warn|nowarn)$/u;
/** `find` changes something, or its output is no list of names. */
const DOES_MORE = /^-(?:delete|ok|okdir|fprint0?|fprintf|fls)$/u;

function inFind(
  line: string,
  { words }: PlainCommand,
  after: readonly PlainCommand[],
  stores: readonly Store[],
): readonly LineChange[] {
  if (words[0].text !== "find") return [];
  // `\(` as it stands in the line: the reader has another sign for it.
  const said = words.map(({ start, end }) => regExpReplace(line.slice(start, end), /["'\\]/gu, ""));
  let at = 1;
  while (regExpTest(/^-(?:[HLP]|O\d)$/u, said[at] ?? "")) at += 1;
  while (said[at] !== undefined && !regExpTest(/^(?:-.|[(!]$)/u, said[at]!)) at += 1;
  while (regExpTest(FOR_ALL, said[at] ?? "")) at += regExpTest(/^-m\w+depth$/u, said[at]!) ? 2 : 1;
  if (words[at - 1] === undefined) return [];
  const started: string[] = [];
  let depth = 0;
  for (let i = at; i < said.length; i += 1) {
    const one = said[i]!;
    if (one === "(") depth += 1;
    else if (one === ")") depth -= 1;
    // `-name a -o -name b`: what stands in front counts for the first of the two only.
    else if (depth === 0 && regExpTest(/^(?:-o|-or|,)$/u, one)) return [];
    else if (regExpTest(DOES_MORE, one)) return [];
    else if (regExpTest(/^-exec(?:dir)?$/u, one)) {
      started.push(said[i + 1] ?? "");
      while (said[i] !== undefined && said[i] !== ";" && said[i] !== "+") i += 1;
    }
  }
  const reads = started.length > 0 ? started.every(isReader) : goesToReader(after);
  if (!reads) return [];
  return put(
    words[at - 1]!.end,
    leftOut(stores, said).map(
      ({ place, isFolder }) => `! -path '*/${place}${isFolder ? "/*" : ""}'`,
    ),
  );
}
const isReader = (program: string): boolean => regExpTest(PRINTS, program);

/** Whether the names that `find` prints go to `xargs grep` or its like further down the pipe. */
function goesToReader(after: readonly PlainCommand[]): boolean {
  for (const { words, afterPipe } of after) {
    if (!afterPipe) return false;
    if (words[0].text !== "xargs") continue;
    let at = 1;
    while (words[at]?.text.startsWith("-") === true)
      at += regExpTest(/^-[nPILdsE]$/u, words[at]!.text) ? 2 : 1;
    return isReader(words[at]?.text ?? "");
  }
  return false;
}

const SHELL = /(?:^|[\\/])(?:ba|z|da|k)?sh(?:\.exe)?$/iu;
/** A word as the shell takes it, whatever stands in it. */
const quoted = (word: string): string =>
  regExpTest(/^[\w./:=@%+-]+$/u, word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** `command` as it starts: its searches pass over the stores of Omega. */
export async function passingOverOwnStores<T extends SandboxRunCommand>(
  command: T,
  root: string,
): Promise<T> {
  const { args = [] } = command;
  const isLine = regExpTest(SHELL, command.command) && regExpTest(/^-\w*c$/u, args.at(-2) ?? "");
  const line = isLine ? args.at(-1)! : [command.command, ...args].map(quoted).join(" ");
  if (withoutOwnStores(line, root).length === 0) return command;
  const changed = withReplacedParts(line, withoutOwnStores(line, root, await grepLeavesOut()));
  if (isLine) return { ...command, args: [...args.slice(0, -1), changed] };
  const plan = planTerminalExecCommand(changed, [], "linux");
  return plan.kind === "argv" && plan.argv[0] !== undefined
    ? { ...command, command: plan.argv[0], args: plan.argv.slice(1) }
    : command;
}

/** `sandbox`, whose commands pass over the stores of Omega. */
export function searchingNoOwnStores<T extends LocalSandbox>(sandbox: T, root: string): T {
  const run = sandbox.run.bind(sandbox);
  sandbox.run = async (command) => run(await passingOverOwnStores(command, root));
  return sandbox;
}
