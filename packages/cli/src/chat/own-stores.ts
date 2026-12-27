/**
 * What Omega stores in the open folder by itself: saved chats, long outputs, what teams did. A search that reads them finds every search
 * before it, and what it finds is stored again, so each one is longer than all the others together. They are left out when a line starts,
 * of a search with `grep` or `rg`, of `git grep --no-index`, and of a `find` that hands its files to one. Nothing else in the line
 * changes, nothing is decided here, and what people keep in `.omega` themselves is found as before.
 */
import path from "node:path";
import { planTerminalExecCommand, type LocalSandbox, type SandboxRunCommand } from "@omega/core";
import { regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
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
  /** Its last name, the only one that `grep` looks at; none where a project can well have a file or folder of that name. */
  readonly forGrep?: string;
  /** Parent folder under `.omega` whose name explicitly targets this store (e.g. `.omega/societies/crew`). */
  readonly parent?: string;
  /** Canonical name used to test explicit store globs such as `chat-*`, `.tool*`, or `*sessions.json`. */
  readonly sample: string;
}
/** No name stands in full: the sandbox refuses a line that names this folder. */
const IN_OMEGA = ".omeg[a]/";
const TEAM_RUN = `run-${"[0-9]".repeat(15)}-*.jsonl*`;
const STORES: readonly Store[] = [
  {
    begins: ".tool-output",
    place: ".tool-output",
    isFolder: true,
    forGrep: ".tool-output",
    sample: ".tool-output",
  },
  {
    begins: "chat-sessions.v2",
    place: `${IN_OMEGA}chat-sessions.v2`,
    isFolder: true,
    forGrep: "chat-sessions.v2",
    sample: "chat-sessions.v2",
  },
  {
    begins: "society-copies",
    place: `${IN_OMEGA}society-copies`,
    isFolder: true,
    sample: "society-copies",
  },
  {
    begins: "background-recovery",
    place: `${IN_OMEGA}background-recovery`,
    isFolder: true,
    sample: "background-recovery",
  },
  {
    begins: "chat-sessions.json",
    place: `${IN_OMEGA}chat-sessions.json*`,
    isFolder: false,
    sample: "chat-sessions.json",
  },
  {
    begins: "chat-memory.json",
    place: `${IN_OMEGA}chat-memory.json*`,
    isFolder: false,
    sample: "chat-memory.json",
  },
  {
    begins: "run-00",
    place: `${IN_OMEGA}societies/*/${TEAM_RUN}`,
    isFolder: false,
    forGrep: TEAM_RUN,
    parent: "societies",
    sample: `run-00${"0".repeat(13)}-0.jsonl`,
  },
];

/** Remove shell quotes and backslash escapes from a raw word slice without erasing `$VAR`. */
function unquote(raw: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote === "") {
      if (ch === "\x27" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === "\\" && i + 1 < raw.length) {
        i += 1;
        out += raw[i]!;
        continue;
      }
    } else if (ch === quote) {
      quote = "";
      continue;
    } else if (
      quote === '"' &&
      ch === "\\" &&
      i + 1 < raw.length &&
      regExpTest(/["\\$`]/u, raw[i + 1]!)
    ) {
      i += 1;
      out += raw[i]!;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Expand simple `$VAR` / `${VAR}` / `$PWD` references using variables tracked earlier in the line. */
function expandVars(word: string, vars: ReadonlyMap<string, string>, cwd: string): string {
  if (!word.includes("$")) return word;
  return regExpReplace(word, /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/gu, (whole, braced, bare) => {
    const name = String(braced || bare);
    if (name === "PWD") return cwd || whole;
    return vars.get(name) ?? whole;
  });
}

/** Split a path segment that may contain brace choices like `{chat-sessions.v2,agents}`. */
const braceChoices = (segment: string): readonly string[] => {
  const m = regExpExec(/^([^{}]*)\{([^{}]+)\}([^{}]*)$/u, segment);
  return m === null ? [segment] : m[2]!.split(",").map((one) => `${m[1]!}${one}${m[3]!}`);
};

/** Whether a glob segment specifically targets a store (at least 4 literal stem chars outside wildcards and file extension). */
function globMatchesStore(part: string, store: Store): boolean {
  if (!regExpTest(/[*?[]/u, part)) return false;
  const stem = regExpReplace(part, /\.[A-Za-z0-9]+$/u, "");
  const literalLen = regExpReplace(stem, /\[[^\]]*\]|[*?[]/gu, "").length;
  if (literalLen < 4) return false;
  const escaped = regExpReplace(
    regExpReplace(part, /\*+/gu, "*"),
    /[.+^${}()|\\]/gu,
    (ch) => `\\${ch}`,
  )
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  let matcher: RegExp;
  try {
    matcher = new RegExp(`^${escaped}$`, "u");
  } catch {
    return false;
  }
  return (
    regExpTest(matcher, store.sample) ||
    (store.parent !== undefined && regExpTest(matcher, store.parent))
  );
}

/** Whether a word literally names a place inside `store` (including `.omega/societies/...`). */
function isLiteralIn(word: string, store: Store, cwdInOmega = false): boolean {
  const cleaned = regExpReplace(word, /^-[\w-]+=/u, "");
  const parts = cleaned.split(/[\\/]/u);
  for (let i = 0; i < parts.length; i += 1) {
    const prevIsOmega = parts[i - 1] === ".omega" || (i === 0 && cwdInOmega);
    for (const part of braceChoices(parts[i]!)) {
      if (part.startsWith(store.begins)) return true;
      if (store.parent !== undefined && part === store.parent && prevIsOmega) return true;
    }
  }
  return false;
}

/** Whether a word or glob filter targets `store`. */
function matchesStore(word: string, store: Store, cwdInOmega = false): boolean {
  if (isLiteralIn(word, store, cwdInOmega)) return true;
  const cleaned = regExpReplace(word, /^-[\w-]+=/u, "");
  return cleaned
    .split(/[\\/]/u)
    .flatMap(braceChoices)
    .some((part) => globMatchesStore(part, store));
}

/** The stores to pass over, given path operands, filter patterns, and whether cwd is already inside a store. */
function leftOut(
  stores: readonly Store[],
  places: readonly string[],
  filters: readonly string[],
  cwdInStore: boolean,
  cwdInOmega: boolean,
): readonly Store[] {
  if (cwdInStore) return [];
  if (
    places.some(
      (one) =>
        one !== "" &&
        !regExpTest(/^-|[*?[]/u, one) &&
        stores.some((store) => isLiteralIn(one, store, cwdInOmega)),
    )
  )
    return [];
  const all = [...places, ...filters];
  return stores.filter((store) => !all.some((one) => matchesStore(one, store, cwdInOmega)));
}

/** Track simple `VAR=VALUE`, `export VAR=VALUE`, and `cd`/`pushd` state across sequential commands. */
function updateShellState(
  line: string,
  command: PlainCommand,
  vars: Map<string, string>,
  cwd: string,
): string {
  const rawWords = command.words.map(({ start, end }) => line.slice(start, end));
  if (rawWords.length === 1) {
    const assign = regExpExec(/^([A-Za-z_]\w*)=(.*)$/su, rawWords[0]!);
    if (assign !== null) {
      vars.set(assign[1]!, expandVars(unquote(assign[2]!), vars, cwd));
      return cwd;
    }
  }
  if (rawWords[0] === "export" && rawWords.length >= 2) {
    for (const item of rawWords.slice(1)) {
      const assign = regExpExec(/^([A-Za-z_]\w*)=(.*)$/su, item);
      if (assign !== null) vars.set(assign[1]!, expandVars(unquote(assign[2]!), vars, cwd));
    }
    return cwd;
  }
  const prog = unquote(rawWords[0] ?? "");
  if ((prog === "cd" || prog === "pushd") && rawWords.length >= 2) {
    const args = rawWords.slice(1).map((w) => expandVars(unquote(w), vars, cwd));
    const target = args.find((a) => !a.startsWith("-") || a === "-");
    if (target !== undefined && target !== "-" && !regExpTest(/[$*?[]/u, target)) {
      return cwd === "" ? target : path.resolve(cwd, target);
    }
  }
  return cwd;
}

function commandVars(
  command: PlainCommand,
  base: ReadonlyMap<string, string>,
  cwd: string,
): ReadonlyMap<string, string> {
  if (command.variables.length === 0) return base;
  const local = new Map(base);
  for (const item of command.variables) {
    const assign = regExpExec(/^([A-Za-z_]\w*)=(.*)$/su, item);
    if (assign !== null) local.set(assign[1]!, expandVars(unquote(assign[2]!), local, cwd));
  }
  return local;
}

function cwdStoreFlags(
  root: string,
  cwd: string,
  stores: readonly Store[],
): { readonly inStore: boolean; readonly inOmega: boolean } {
  if (cwd === "") return { inStore: false, inOmega: false };
  const rel = root === "" ? cwd : path.relative(root, cwd);
  const parts = rel.split(/[\\/]/u);
  const inOmega = parts.at(-1) === ".omega";
  if (rel === "" || rel.startsWith("..")) return { inStore: false, inOmega };
  return {
    inStore: stores.some((store) => isLiteralIn(rel, store, false)),
    inOmega,
  };
}

/**
 * What Omega puts into `line`, so that its searches pass over its own stores. `root`: the open folder; a copy for a member of a team lies in
 * such a store itself. `grepCan`: the `grep` of this computer knows how to leave files out. `startCwd`: the working directory the line starts in.
 */
export function withoutOwnStores(
  line: string,
  root = "",
  grepCan = true,
  startCwd = root,
): readonly LineChange[] {
  if (!regExpTest(/\b(?:[ef]?grep|rg)\b/u, line)) return [];
  const around = root.split(/[\\/]/u);
  const stores = STORES.filter(({ begins }) => !around.includes(begins));
  // `{}` of `find -exec` is a plain word, and the reader knows no brackets.
  const { commands, searches } = searchesOf(line.replaceAll("{}", "__"));
  const searchByCmd = new Map<PlainCommand, Search>(searches.map((one) => [one.command, one]));
  const vars = new Map<string, string>();
  let cwd = startCwd;
  const changes: LineChange[] = [];
  for (let at = 0; at < commands.length; at += 1) {
    const command = commands[at]!;
    const localVars = commandVars(command, vars, cwd);
    const { inStore, inOmega } = cwdStoreFlags(root, cwd, stores);
    const search = searchByCmd.get(command);
    if (search !== undefined && (search.name === "rg" || grepCan)) {
      changes.push(...inSearch(search, stores, cwd, localVars, inStore, inOmega));
    }
    changes.push(...inGitGrep(line, command, stores, cwd, localVars, inStore, inOmega));
    changes.push(
      ...inFind(line, command, commands.slice(at + 1), stores, cwd, localVars, inStore, inOmega),
    );
    cwd = updateShellState(line, command, vars, cwd);
  }
  return changes;
}

const put = (at: number, words: readonly string[]): readonly LineChange[] =>
  words.length === 0 ? [] : [{ start: at, end: at, text: ` ${words.join(" ")}` }];

function inSearch(
  search: Search,
  stores: readonly Store[],
  cwd: string,
  vars: ReadonlyMap<string, string>,
  cwdInStore: boolean,
  cwdInOmega: boolean,
): readonly LineChange[] {
  // `grep price *`: the shell names no file with a dot in front.
  if (search.isShallow) return [];
  const { name, takesHidden, end } = search;
  const expandedPlaces = search.rawPlaces.map((one) => expandVars(one, vars, cwd));
  const expandedFilters = search.optionValues.map((one) => expandVars(one, vars, cwd));
  const isHidden = (place: string): boolean => regExpTest(/(?:^|\/)\.[^./]/u, place);
  const isKnownPlaces =
    search.places !== undefined || expandedPlaces.every((one) => !regExpTest(/[$*?[]/u, one));
  if (name === "rg" && !takesHidden && isKnownPlaces && !expandedPlaces.some(isHidden)) return [];
  const left = leftOut(stores, expandedPlaces, expandedFilters, cwdInStore, cwdInOmega);
  if (name === "rg")
    return put(
      end,
      left.map(({ place }) => `--iglob \x27!**/${place}\x27`),
    );
  return put(
    end,
    left.flatMap(({ forGrep, isFolder }) =>
      forGrep === undefined ? [] : [`\x27--exclude${isFolder ? "-dir" : ""}=${forGrep}\x27`],
    ),
  );
}

/** `git grep` passes over what git ignores, but for these two. */
const TAKES_IGNORED = /^--no-(?:index|exclude-standard)$/u;

function inGitGrep(
  line: string,
  { words }: PlainCommand,
  stores: readonly Store[],
  cwd: string,
  vars: ReadonlyMap<string, string>,
  cwdInStore: boolean,
  cwdInOmega: boolean,
): readonly LineChange[] {
  const verb = words.findIndex(({ text }) => text === "grep");
  const isGit =
    words[0].text === "git" && words.slice(1, verb).every(({ text }) => text === "--no-pager");
  const rest = words.slice(verb + 1);
  if (!isGit || verb < 1 || !rest.some(({ text }) => regExpTest(TAKES_IGNORED, text))) return [];
  const named = rest.map(({ start, end }) =>
    expandVars(unquote(line.slice(start, end)), vars, cwd),
  );
  const left = leftOut(stores, named, [], cwdInStore, cwdInOmega);
  if (left.length === 0) return [];
  const specs = left.map(
    ({ place, isFolder }) => `\x27:(exclude,glob)**/${place}${isFolder ? "/**" : ""}\x27`,
  );
  return put(words.at(-1)!.end, specs);
}

/** Programs that print what they read in the files they get. */
const PRINTS = /^(?:[ef]?grep|rg|cat|head|tail|wc|awk)$/u;
/** Pre-path options of GNU and BSD/macOS `find` that take no argument. */
const FIND_PRE_FLAG = /^-(?:[HLPEXsx]|O\d)$/u;
/** Pre-path options of GNU (`-D <debugopts>`) and BSD/macOS (`-f <path>`) `find` that take one argument. */
const FIND_PRE_TAKES = /^-[Df]$/u;
/** Options of `find` that stand for the whole search. In front of them no test may stand. */
const FOR_ALL =
  /^-(?:maxdepth|mindepth|xdev|mount|depth|d|daystart|follow|noleaf|warn|nowarn|ignore_readdir_race|noignore_readdir_race|regextype)$/u;
/** `find` changes something, reads paths from a file, or its output is no list of names. */
const DOES_MORE = /^-(?:delete|ok|okdir|fprint0?|fprintf|fls|files0-from)$/u;
/** Predicates of `find` whose argument is a name or path pattern. */
const FIND_FILTER = /^-(?:i?(?:name|path|wholename))$/u;

function inFind(
  line: string,
  { words }: PlainCommand,
  after: readonly PlainCommand[],
  stores: readonly Store[],
  cwd: string,
  vars: ReadonlyMap<string, string>,
  cwdInStore: boolean,
  cwdInOmega: boolean,
): readonly LineChange[] {
  if (words[0].text !== "find") return [];
  // `\(` as it stands in the line: the reader has another sign for it.
  const said = words.map(({ start, end }) => unquote(line.slice(start, end)));
  let at = 1;
  while (said[at] !== undefined) {
    if (regExpTest(FIND_PRE_FLAG, said[at]!)) {
      at += 1;
    } else if (regExpTest(FIND_PRE_TAKES, said[at]!)) {
      if (said[at + 1] === undefined) return [];
      at += 2;
    } else {
      break;
    }
  }
  const pathsStart = at;
  while (said[at] !== undefined && !regExpTest(/^(?:-.|[(!]$)/u, said[at]!)) at += 1;
  const startPaths = said.slice(pathsStart, at).map((one) => expandVars(one, vars, cwd));
  while (said[at] !== undefined && regExpTest(FOR_ALL, said[at]!)) {
    const opt = said[at]!;
    if (regExpTest(/^-(?:maxdepth|mindepth|regextype)$/u, opt)) {
      if (said[at + 1] === undefined) return [];
      at += 2;
    } else if (opt === "-depth" && regExpTest(/^[+-]?\d+$/u, said[at + 1] ?? "")) {
      // macOS / BSD `find . -depth 1 ...` takes a numeric argument; GNU `-depth` stands alone.
      at += 2;
    } else {
      at += 1;
    }
  }
  if (words[at - 1] === undefined) return [];
  const started: string[] = [];
  const filters: string[] = [];
  let depth = 0;
  for (let i = at; i < said.length; i += 1) {
    const one = said[i]!;
    if (one === "(") depth += 1;
    else if (one === ")") depth -= 1;
    // `-name a -o -name b`: what stands in front counts for the first of the two only.
    else if (depth === 0 && regExpTest(/^(?:-o|-or|,)$/u, one)) return [];
    else if (regExpTest(DOES_MORE, one)) return [];
    else if (regExpTest(FIND_FILTER, one) && said[i + 1] !== undefined) {
      filters.push(expandVars(said[i + 1]!, vars, cwd));
      i += 1;
    } else if (regExpTest(/^-exec(?:dir)?$/u, one)) {
      started.push(said[i + 1] ?? "");
      while (said[i] !== undefined && said[i] !== ";" && said[i] !== "+") i += 1;
    }
  }
  const reads = started.length > 0 ? started.every(isReader) : goesToReader(after);
  if (!reads) return [];
  const left = leftOut(stores, startPaths, filters, cwdInStore, cwdInOmega);
  const startsAtOmega = startPaths.some((one) => one === ".omega" || one.startsWith(".omega/"));
  return put(
    words[at - 1]!.end,
    left.flatMap(({ place, isFolder }) => {
      const suffix = isFolder ? "/*" : "";
      const entries = [`! -path \x27*/${place}${suffix}\x27`];
      if (startsAtOmega && place.startsWith(IN_OMEGA))
        entries.push(`! -path \x27${place}${suffix}\x27`);
      return entries;
    }),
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
  regExpTest(/^[\w./:=@%+-]+$/u, word)
    ? word
    : `\x27${word.replaceAll("\x27", `\x27\\\x27\x27`)}\x27`;

/** `command` as it starts: its searches pass over the stores of Omega. */
export async function passingOverOwnStores<T extends SandboxRunCommand>(
  command: T,
  root: string,
): Promise<T> {
  const { args = [] } = command;
  const isLine = regExpTest(SHELL, command.command) && regExpTest(/^-\w*c$/u, args.at(-2) ?? "");
  const line = isLine ? args.at(-1)! : [command.command, ...args].map(quoted).join(" ");
  const startCwd = command.cwd === undefined ? root : path.resolve(root, command.cwd);
  if (withoutOwnStores(line, root, true, startCwd).length === 0) return command;
  const changed = withReplacedParts(
    line,
    withoutOwnStores(line, root, await grepLeavesOut(), startCwd),
  );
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
