/**
 * What Omega stores in the open folder by itself: saved chats, long outputs, what teams did. A search that reads them finds every search
 * before it, and what it finds is stored again, so each one is longer than all the others together. They are left out when a line starts,
 * of a search with `grep` or `rg`, of `git grep --no-index`, and of a `find` that hands its files to one. Symlink operands pointing
 * into those stores are omitted alongside other targets (keeping filename prefixes when one remains), nothing is decided here, and what
 * people keep in `.omega` themselves is found as before. A line in `bash -c '…'` and the body of a plain loop are read like the line itself.
 */
import { type Dirent, existsSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { planTerminalExecCommand, type LocalSandbox, type SandboxRunCommand } from "@omega/core";
import { regExpExec, regExpMatchAll, regExpReplace, regExpTest } from "../own-fields.js";
import { grepLeavesOut } from "./grep-leaves-out.js";
import type { LineChange } from "./looking-commands.js";
import { withReplacedParts, type PlainCommand } from "./plain-command-line.js";
import { programOf, searchesOf, type Search } from "./searches.js";

interface Store {
  /** What its name begins with. A line that names such a place itself is about it and searches it. */
  readonly begins: string;
  /** Where it stands, as `rg`, `git grep` and `find` take it. A name such as `chat-memory.json` can be a file of the project elsewhere. */
  readonly place: string;
  readonly isFolder: boolean;
  /** Its last name, the only one that `grep` looks at; none where a project can well have a file or folder of that name ({@link onlyOurs}). */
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

const singleQuoted = (value: string): string =>
  `\x27${value.replaceAll("\x27", `\x27\\\x27\x27`)}\x27`;

const maskOmega = (value: string): string => value.replaceAll(".omega", ".omeg[a]");

/** Memoized canonical path resolver walking up to the nearest existing realpath ancestor when needed. */
class PathResolver {
  private readonly cache = new Map<string, string>();

  canonical(target: string): string {
    if (target === "") return "";
    const resolved = path.resolve(target);
    const hit = this.cache.get(resolved);
    if (hit !== undefined) return hit;
    const missing: string[] = [];
    let cursor = resolved;
    let result = resolved;
    while (true) {
      const cached = this.cache.get(cursor);
      if (cached !== undefined) {
        result = missing.length === 0 ? cached : path.join(cached, ...missing.reverse());
        break;
      }
      try {
        const real = realpathSync(cursor);
        this.cache.set(cursor, real);
        result = missing.length === 0 ? real : path.join(real, ...missing.reverse());
        break;
      } catch {
        const parent = path.dirname(cursor);
        if (parent === cursor) {
          result = resolved;
          break;
        }
        missing.push(path.basename(cursor));
        cursor = parent;
      }
    }
    this.cache.set(resolved, result);
    return result;
  }

  resolveTarget(base: string, target: string): string | undefined {
    if (target === "" || target.startsWith("-") || regExpTest(/[$*?[\]{}]/u, target)) {
      return undefined;
    }
    if (path.isAbsolute(target)) return this.canonical(target);
    if (base === "") return undefined;
    return this.canonical(path.resolve(base, target));
  }
}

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

/** Collapse lexical `.` and `..` segments before checking whether a path names a store. */
function normalizeLexical(word: string): string {
  const cleaned = regExpReplace(word, /^-[\w-]+=/u, "");
  if (cleaned === "") return "";
  const normalized = path.posix.normalize(cleaned.replaceAll("\\", "/"));
  return normalized === "." ? "" : normalized;
}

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
  const cleaned = normalizeLexical(word);
  if (cleaned === "") return false;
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
  const cleaned = normalizeLexical(word);
  return cleaned
    .split(/[\\/]/u)
    .flatMap(braceChoices)
    .some((part) => globMatchesStore(part, store));
}

/** Whether a canonical target path actually lies inside `store` on disk (anchored at `.omega` for `.omega/...` stores). */
function isCanonicalInStore(canonicalTarget: string, canonicalRoot: string, store: Store): boolean {
  const scoped =
    canonicalRoot === ""
      ? canonicalTarget
      : (() => {
          const rel = path.relative(canonicalRoot, canonicalTarget);
          if (rel === "") return "";
          return !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : canonicalTarget;
        })();
  if (scoped === "") return false;
  const parts = scoped.split(/[\\/]/u);
  if (!store.place.startsWith(IN_OMEGA)) {
    return parts.some((part) => part === store.begins);
  }
  for (let i = 1; i < parts.length; i += 1) {
    if (parts[i - 1] !== ".omega") continue;
    const part = parts[i]!;
    if (store.parent !== undefined) {
      if (part === store.parent) return true;
    } else if (store.isFolder) {
      if (part === store.begins) return true;
    } else if (part.startsWith(store.begins)) {
      return true;
    }
  }
  return false;
}

const isCanonicalOmega = (canonicalTarget: string): boolean =>
  canonicalTarget !== "" && path.basename(canonicalTarget) === ".omega";

function isInsideCanonicalOmega(canonicalTarget: string): boolean {
  if (canonicalTarget === "") return false;
  return canonicalTarget.split(/[\\/]/u).includes(".omega");
}

function relToRoot(root: string, canonicalRoot: string, target: string): string {
  if (root === "" && canonicalRoot === "") return target;
  if (root !== "") {
    const rel = path.relative(root, target);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return rel;
  }
  if (canonicalRoot !== "" && canonicalRoot !== root) {
    return path.relative(canonicalRoot, target);
  }
  return root === "" ? target : path.relative(root, target);
}

interface CwdState {
  readonly logical: string;
  readonly real: string;
  readonly prevLogical?: string;
  readonly prevReal?: string;
}

interface CwdFlags {
  readonly explicitInStore: boolean;
  readonly explicitStores: readonly Store[];
  readonly aliasInStore: boolean;
  readonly inOmega: boolean;
}

interface ClassifiedPlace {
  readonly place: string;
  readonly isGlob: boolean;
  readonly realTarget?: string;
  readonly explicitStores: readonly Store[];
  readonly storeAlias: boolean;
  readonly omegaTarget: boolean;
  readonly inOmega: boolean;
}

function cwdStoreFlags(
  root: string,
  canonicalRoot: string,
  cwd: CwdState,
  stores: readonly Store[],
): CwdFlags {
  if (cwd.real === "" && cwd.logical === "") {
    return { explicitInStore: false, explicitStores: [], aliasInStore: false, inOmega: false };
  }
  const realTarget = cwd.real || cwd.logical;
  const inOmega = isCanonicalOmega(realTarget);
  const realStores = stores.filter((store) => isCanonicalInStore(realTarget, canonicalRoot, store));
  if (realStores.length === 0) {
    return { explicitInStore: false, explicitStores: [], aliasInStore: false, inOmega };
  }
  const logicalRel = relToRoot(root, canonicalRoot, cwd.logical);
  const explicitStores = realStores.filter((store) => isLiteralIn(logicalRel, store, false));
  const explicitInStore = explicitStores.length > 0;
  return {
    explicitInStore,
    explicitStores,
    aliasInStore: !explicitInStore,
    inOmega,
  };
}

function classifyPlaces(
  places: readonly string[],
  stores: readonly Store[],
  cwd: CwdState,
  cwdFlags: CwdFlags,
  canonicalRoot: string,
  resolver: PathResolver,
): readonly ClassifiedPlace[] {
  const base = cwd.real || cwd.logical;
  return places.map((place) => {
    const isFlag = place === "" || place.startsWith("-");
    const isGlob = !isFlag && regExpTest(/[*?[\]{}]/u, place);
    const realTarget = isFlag || isGlob ? undefined : resolver.resolveTarget(base, place);
    const realStores =
      realTarget === undefined
        ? []
        : stores.filter((store) => isCanonicalInStore(realTarget, canonicalRoot, store));
    const literalStores =
      isFlag || isGlob ? [] : stores.filter((store) => isLiteralIn(place, store, cwdFlags.inOmega));
    const explicitStores =
      realTarget === undefined
        ? literalStores
        : literalStores.filter((store) => realStores.includes(store));
    const withinExplicitCwd =
      cwdFlags.explicitInStore &&
      realTarget !== undefined &&
      base !== "" &&
      (realTarget === base || realTarget.startsWith(base + path.sep));
    const coveredByExplicit = (store: Store): boolean =>
      explicitStores.includes(store) ||
      (withinExplicitCwd && cwdFlags.explicitStores.includes(store));
    const storeAlias =
      realStores.length > 0 && realStores.some((store) => !coveredByExplicit(store));
    const omegaTarget = realTarget !== undefined && isCanonicalOmega(realTarget);
    const inOmega = omegaTarget || (realTarget !== undefined && isInsideCanonicalOmega(realTarget));
    return {
      place,
      isGlob,
      ...(realTarget === undefined ? {} : { realTarget }),
      explicitStores,
      storeAlias,
      omegaTarget,
      inOmega,
    };
  });
}

/** The stores to pass over, given classified path operands, filter patterns, and canonical cwd flags. */
function leftOut(
  stores: readonly Store[],
  classified: readonly ClassifiedPlace[],
  filters: readonly string[],
  cwdFlags: CwdFlags,
): readonly Store[] {
  const hasAlias = classified.some((one) => one.storeAlias) || cwdFlags.aliasInStore;
  if (cwdFlags.explicitInStore && !hasAlias) return [];
  if (!hasAlias && classified.some((one) => one.explicitStores.length > 0)) return [];
  const explicit = new Set<Store>();
  for (const one of classified) {
    for (const store of one.explicitStores) explicit.add(store);
  }
  const matchables = [
    ...filters,
    ...classified
      .filter((one) => one.isGlob || (one.realTarget === undefined && !one.storeAlias))
      .map((one) => one.place),
  ];
  return stores.filter(
    (store) =>
      !explicit.has(store) && !matchables.some((one) => matchesStore(one, store, cwdFlags.inOmega)),
  );
}

/** Track simple `VAR=VALUE`, `export VAR=VALUE`, and `cd`/`pushd` state across sequential commands. */
function updateShellState(
  line: string,
  command: PlainCommand,
  vars: Map<string, string>,
  cwd: CwdState,
  resolver: PathResolver,
): CwdState {
  const rawWords = command.words.map(({ start, end }) => line.slice(start, end));
  if (rawWords.length === 1) {
    const assign = regExpExec(/^([A-Za-z_]\w*)=(.*)$/su, rawWords[0]!);
    if (assign !== null) {
      vars.set(assign[1]!, expandVars(unquote(assign[2]!), vars, cwd.logical));
      return cwd;
    }
  }
  if (rawWords[0] === "export" && rawWords.length >= 2) {
    for (const item of rawWords.slice(1)) {
      const assign = regExpExec(/^([A-Za-z_]\w*)=(.*)$/su, item);
      if (assign !== null) {
        vars.set(assign[1]!, expandVars(unquote(assign[2]!), vars, cwd.logical));
      }
    }
    return cwd;
  }
  const prog = unquote(rawWords[0] ?? "");
  if ((prog === "cd" || prog === "pushd") && rawWords.length >= 2) {
    const args = rawWords.slice(1).map((w) => expandVars(unquote(w), vars, cwd.logical));
    let physical = false;
    let target: string | undefined;
    let afterDashDash = false;
    for (const arg of args) {
      if (!afterDashDash && arg === "--") {
        afterDashDash = true;
        continue;
      }
      if (!afterDashDash && arg.startsWith("-") && arg !== "-") {
        if (arg.includes("P")) physical = true;
        if (arg.includes("L")) physical = false;
        continue;
      }
      target = arg;
      break;
    }
    if (target === "-" && cwd.prevLogical !== undefined && cwd.prevReal !== undefined) {
      return {
        logical: cwd.prevLogical,
        real: cwd.prevReal,
        prevLogical: cwd.logical,
        prevReal: cwd.real,
      };
    }
    if (target !== undefined && target !== "-" && !regExpTest(/[$*?[]/u, target)) {
      const base = physical ? cwd.real || cwd.logical : cwd.logical;
      const nextLogicalRaw = base === "" ? target : path.resolve(base, target);
      const nextReal =
        base === "" && !path.isAbsolute(target)
          ? nextLogicalRaw
          : resolver.canonical(nextLogicalRaw);
      return {
        logical: physical ? nextReal : nextLogicalRaw,
        real: nextReal,
        prevLogical: cwd.logical,
        prevReal: cwd.real,
      };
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
  const resolver = new PathResolver();
  const canonicalRoot = root === "" ? "" : resolver.canonical(root);
  const around = (canonicalRoot || root).split(/[\\/]/u);
  const stores = STORES.filter(({ begins }) => !around.includes(begins));
  const reading: Reading = { root, canonicalRoot, grepCan, resolver, stores, vars: new Map() };
  const cwd: CwdState = {
    logical: startCwd,
    real: startCwd === "" ? "" : resolver.canonical(startCwd),
  };
  return readLine(reading, line, cwd);
}

/** What stays the same while a line is read, and the variables it has set so far. */
interface Reading {
  readonly root: string;
  readonly canonicalRoot: string;
  readonly grepCan: boolean;
  readonly resolver: PathResolver;
  readonly stores: readonly Store[];
  readonly vars: Map<string, string>;
  /** See {@link onlyOurs}; looked up once, and only where a `grep` needs it. */
  ours?: ReadonlySet<Store>;
}
interface Read {
  readonly changes: readonly LineChange[];
  readonly cwd: CwdState;
}

const moved = (changes: readonly LineChange[], by: number): readonly LineChange[] =>
  changes.map(({ start, end, text }) => ({ start: start + by, end: end + by, text }));

/** So many loops of a line, and so many commands in the list of one, are read; what stands behind them stays as it is written. */
const MAX_LOOPS = 20;

/** A line with its loops. Nothing is changed around a loop that the reader cannot follow up to its place. */
function readLine(
  reading: Reading,
  line: string,
  from: CwdState,
  loopsLeft = MAX_LOOPS,
): readonly LineChange[] {
  const loop = loopsLeft === 0 ? undefined : loopIn(line);
  if (loop === undefined) return readCommands(reading, line, from, false).changes;
  // `:` stands in the place of the loop, so that what is in front of it and behind it are lines of their own.
  const front = `${loop.before}:`;
  const goesElsewhere = regExpTest(/\b(?:cd|pushd|popd)\b/u, loop.body);
  if (goesElsewhere || searchesOf(front).commands.length === 0) return [];
  const isRead = readsWhatItIsGiven(loop);
  const { changes: before, cwd } = readCommands(reading, front, from, loop.isPiped && isRead);
  const changes = [...before];
  const isLeft = namesAStore(expandVars(unquote(loop.list), reading.vars, cwd.logical));
  for (const { at, text } of loop.lists)
    changes.push(...moved(readCommands(reading, text, cwd, isRead).changes, at));
  reading.vars.delete(loop.name);
  if (!isLeft)
    changes.push(...moved(readCommands(reading, loop.plainBody, cwd, false).changes, loop.bodyAt));
  const after = readLine(reading, `:${loop.after}`, cwd, loopsLeft - 1);
  return [...changes, ...moved(after, loop.afterAt - 1)];
}

/** Whether the words that a loop goes through name a store, so that its searches are about that store. */
const namesAStore = (list: string): boolean =>
  list
    .split(/[\s()]+/u)
    .some(
      (word) =>
        word.includes(".omega") ||
        STORES.some((store) => word.includes(store.begins) || matchesStore(word, store)),
    );

/** `namesAreRead`: what the last command prints goes to a program that reads these files. */
function readCommands(reading: Reading, line: string, from: CwdState, namesAreRead: boolean): Read {
  const { root, canonicalRoot, grepCan, resolver, stores, vars } = reading;
  // `{}` of `find -exec` is a plain word, and the reader knows no brackets.
  const { commands, searches } = searchesOf(line.replaceAll("{}", "__"));
  const searchByCmd = new Map<PlainCommand, Search>(searches.map((one) => [one.command, one]));
  let cwd = from;
  const changes: LineChange[] = [];
  for (let at = 0; at < commands.length; at += 1) {
    const command = commands[at]!;
    const localVars = commandVars(command, vars, cwd.logical);
    const flags = cwdStoreFlags(root, canonicalRoot, cwd, stores);
    const search = searchByCmd.get(command);
    if (search !== undefined && (search.name === "rg" || grepCan)) {
      const isOurs = (store: Store): boolean =>
        (reading.ours ??= onlyOurs(canonicalRoot, stores)).has(store);
      changes.push(
        ...inSearch(line, search, stores, cwd, flags, localVars, canonicalRoot, resolver, isOurs),
      );
    }
    changes.push(
      ...inGitGrep(line, command, stores, cwd, flags, localVars, canonicalRoot, resolver),
    );
    changes.push(
      ...inFind(
        line,
        command,
        commands.slice(at + 1),
        stores,
        cwd,
        flags,
        localVars,
        canonicalRoot,
        resolver,
        namesAreRead,
      ),
    );
    changes.push(...inShell(reading, line, command, cwd));
    cwd = updateShellState(line, command, vars, cwd, resolver);
  }
  return { changes, cwd };
}

/** `bash -c '…'`: what stands there is a line of its own. One with something for the outer shell to fill in is not read. */
function inShell(
  reading: Reading,
  line: string,
  command: PlainCommand,
  cwd: CwdState,
): readonly LineChange[] {
  const [program, ...words] = programOf(command.words);
  if (program === undefined || !regExpTest(SHELL, program.text)) return [];
  const at = words.findIndex(({ text }) => !regExpTest(/^-[a-z]+$/u, text) || text.endsWith("c"));
  const script = words[at + 1];
  if (at < 0 || script === undefined || !regExpTest(/^-[a-z]*c$/u, words[at]!.text)) return [];
  const written = line.slice(script.start, script.end);
  if (!regExpTest(/^(?:'[^']*'|"[^"$`\\]*")$/u, written)) return [];
  const text = written.slice(1, -1);
  const changes = readLine({ ...reading, vars: new Map() }, text, cwd);
  if (changes.length === 0) return [];
  return [
    { start: script.start, end: script.end, text: singleQuoted(withReplacedParts(text, changes)) },
  ];
}

interface Loop {
  /** What stands in front of the loop, and behind it. */
  readonly before: string;
  readonly after: string;
  readonly afterAt: number;
  /** `find … | while read -r f; do`: the names come through the pipe. */
  readonly isPiped: boolean;
  readonly name: string;
  readonly list: string;
  /** Each `$(…)` of the list, and where it stands. */
  readonly lists: readonly { readonly at: number; readonly text: string }[];
  readonly body: string;
  /** The body with blanks for `if`, `then` and the like. */
  readonly plainBody: string;
  readonly bodyAt: number;
}

/**
 * `line` with `_` for what stands in quotes or behind a `\`, and blanks for a comment; every other sign stays in its place. Undefined
 * where a quote stays open or has a command in it, and with a here-document: its lines are text, whatever they look like.
 */
function withoutQuoted(line: string): string | undefined {
  let out = "";
  for (let at = 0; at < line.length; at = out.length) {
    const sign = line[at]!;
    if (sign === "`" || line.startsWith("<<", at)) return undefined;
    if (sign === "#" && (at === 0 || regExpTest(/[\s;&|]/u, line[at - 1]!))) {
      const end = line.indexOf("\n", at);
      out += " ".repeat((end < 0 ? line.length : end) - at);
      continue;
    }
    if (sign === "\\") {
      out += "_".repeat(Math.min(2, line.length - at));
      continue;
    }
    const isAnsi = sign === "$" && line[at + 1] === "'";
    if (sign !== "'" && sign !== '"' && !isAnsi) {
      out += sign;
      continue;
    }
    const opens = isAnsi ? "$'" : sign;
    const quote = opens.at(-1)!;
    let end = at + opens.length;
    for (; end < line.length && line[end] !== quote; end += 1) {
      if (line[end] === "\\" && opens !== "'") end += 1;
      else if (quote === '"' && (line[end] === "`" || line.startsWith("$(", end))) return undefined;
    }
    if (end >= line.length) return undefined;
    out += `${opens}${"_".repeat(end - at - opens.length)}${quote}`;
  }
  return out;
}

/** Whether a command can begin at `at`: only blanks stand between it and the end of the one before. */
function beginsCommand(plain: string, at: number): boolean {
  let before = at - 1;
  while (plain[before] === " " || plain[before] === "\t") before -= 1;
  return before < 0 || regExpTest(/[;\n&|]/u, plain[before]!);
}

const LOOP_BEGINS =
  /^(?:for[ \t]+([A-Za-z_]\w*)[ \t]+in[ \t]|while[ \t]+(?:IFS=\S*[ \t]+)?read[ \t]+(?:-(?:r|r?d[ \t]*(?:''|""|\$'_*'))[ \t]+)*([A-Za-z_]\w*)(?=[ \t]*[;\n]))/u;

/** The first loop of a line, where it is a plain one: a `for` over words, or `| while read NAME`. None with another loop in it. */
function loopIn(line: string): Loop | undefined {
  if (!regExpTest(/\bdone\b/u, line)) return undefined;
  const plain = withoutQuoted(line);
  if (plain === undefined) return undefined;
  const index = regExpMatchAll(plain, /(?<![^\s;&|])(?:for|while|until)(?=\s)/gu).find((word) =>
    beginsCommand(plain, word.index),
  )?.index;
  const head = index === undefined ? null : regExpExec(LOOP_BEGINS, plain.slice(index));
  if (index === undefined || head === null) return undefined;
  const listAt = index + head[0].length;
  const listEnd = listAt + (regExpExec(/[;\n]/u, plain.slice(listAt))?.index ?? 0);
  const opening = regExpExec(/^[;\n]\s*do(?=\s)/u, plain.slice(listEnd));
  if (opening === null) return undefined;
  const bodyAt = listEnd + opening[0].length;
  const end = regExpMatchAll(plain, /(?<![\w-])done(?![\w-])/gu).find(
    (word) => word.index >= bodyAt && beginsCommand(plain, word.index),
  )?.index;
  if (end === undefined) return undefined;
  const plainBody = plain.slice(bodyAt, end);
  if (regExpTest(/\b(?:for|while|until|case|select|function)\b/u, plainBody)) return undefined;
  const isPiped = head[2] !== undefined;
  if (isPiped !== regExpTest(/(?:^|[^|])\|$/u, plain.slice(0, index).trimEnd())) return undefined;
  const lists = commandsIn(plain.slice(listAt, listEnd));
  if (lists === undefined) return undefined;
  return {
    before: line.slice(0, index),
    after: line.slice(end + "done".length),
    afterAt: end + "done".length,
    isPiped,
    name: head[1] ?? head[2]!,
    list: line.slice(listAt, listEnd),
    lists: lists.map(([from, to]) => ({
      at: listAt + from,
      text: line.slice(listAt + from, listAt + to),
    })),
    body: line.slice(bodyAt, end),
    plainBody: withoutGrammar(line.slice(bodyAt, end), plainBody),
    bodyAt,
  };
}

/** Where the text of each `$(…)` of a list begins and ends. Undefined where one stands in another, with other brackets, and with very many. */
function commandsIn(plainList: string): readonly (readonly [number, number])[] | undefined {
  const found: [number, number][] = [];
  let at = 0;
  for (;;) {
    const opens = plainList.indexOf("(", at);
    const isClosedFirst = plainList.slice(at, opens < 0 ? undefined : opens).includes(")");
    if (isClosedFirst || regExpTest(/[<>]/u, plainList.slice(at, opens < 0 ? undefined : opens)))
      return undefined;
    if (opens < 0) return found;
    if (found.length === MAX_LOOPS) return undefined;
    const closes = plainList.indexOf(")", opens);
    if (plainList[opens - 1] !== "$" || closes < 0) return undefined;
    if (plainList.slice(opens + 1, closes).includes("(")) return undefined;
    found.push([opens + 1, closes]);
    at = closes + 1;
  }
}

/** `body` with blanks for `if`, `then`, `else` and `!` where they stand in front of a command, and `:` for `fi`. */
function withoutGrammar(body: string, plain: string): string {
  let out = "";
  let last: number | undefined;
  for (const { 0: word, index } of regExpMatchAll(
    plain,
    /(?<![^\s;&|])(?:if|then|elif|else|fi|!)(?![^\s;&|])/gu,
  )) {
    // `then if`: the second one stands behind a word that is no command.
    const isBehindOne = last !== undefined && plain.slice(last, index).trim() === "";
    if (!isBehindOne && !beginsCommand(plain, index)) continue;
    out += body.slice(out.length, index) + (word === "fi" ? ": " : " ".repeat(word.length));
    last = index + word.length;
  }
  return out + body.slice(out.length);
}

/** Programs that do nothing with a file whose name they get. */
const ONLY_NAMES = /^(?:echo|printf|test|\[|basename|dirname|:)$/u;
/** Whether the loop gives its names only to programs that print what they read there, and to at least one. Not through `echo $f | xargs rm`. */
function readsWhatItIsGiven({ name, plainBody, after }: Loop): boolean {
  const names = new RegExp(`\\$(?:\\{${name}\\}|${name}(?!\\w))`, "u");
  if (!regExpTest(names, plainBody) || regExpTest(/`|\$\(/u, plainBody)) return false;
  if (regExpTest(/^\s*\|/u, after) && regExpTest(/\bxargs\b/u, after)) return false;
  const { commands } = searchesOf(plainBody);
  let reads = false;
  for (const [at, command] of commands.entries()) {
    const text = ({ start, end }: { readonly start: number; readonly end: number }): string =>
      plainBody.slice(start, end);
    if (command.output !== undefined && regExpTest(names, text(command.output))) return false;
    if (!command.words.some((word) => regExpTest(names, text(word)))) continue;
    const program = programOf(command.words)[0]?.text ?? "";
    if (isReader(program)) reads = true;
    else if (!regExpTest(ONLY_NAMES, program) || commands[at + 1]?.afterPipe === true) return false;
  }
  return reads;
}

/** So many files and folders of a project are looked through for a name of its own. */
const MAX_LOOKED_THROUGH = 20_000;
/**
 * The stores that `grep` may leave out by their last name although a project can have such a name, because this one has none: only the store
 * itself, in `.omega`, is called so (`.git` and `node_modules` are not looked through). Nothing is looked through where Omega has not made
 * such a store, and none is left out in a project too large to look through.
 */
function onlyOurs(canonicalRoot: string, stores: readonly Store[]): ReadonlySet<Store> {
  const own = path.join(canonicalRoot, ".omega");
  const last = ({ place }: Store): string =>
    regExpReplace(place.slice(IN_OMEGA.length), /\*$/u, "");
  let inStore: readonly string[] = [];
  try {
    if (canonicalRoot !== "" && existsSync(own)) inStore = readdirSync(own);
  } catch {
    // nothing is known of it, so nothing is left out
  }
  const left = new Set(
    stores.filter(
      (store) =>
        store.forGrep === undefined &&
        inStore.some((name) =>
          store.isFolder ? name === last(store) : name.startsWith(last(store)),
        ),
    ),
  );
  const folders = left.size === 0 ? [] : [canonicalRoot];
  let looked = 0;
  for (let folder = folders.pop(); folder !== undefined && left.size > 0; folder = folders.pop()) {
    let entries: readonly Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      continue; // `grep` cannot read it either
    }
    looked += entries.length;
    if (looked > MAX_LOOKED_THROUGH) return new Set();
    for (const entry of entries) {
      const isStore =
        folder === own &&
        stores.some(
          (store) =>
            store.place.startsWith(IN_OMEGA) &&
            store.parent === undefined &&
            entry.name.startsWith(last(store)),
        );
      if (isStore) continue;
      for (const store of left)
        if (
          store.isFolder
            ? entry.isDirectory() && entry.name === last(store)
            : entry.name.startsWith(last(store))
        )
          left.delete(store);
      if (entry.isDirectory() && ![".git", "node_modules", ".tool-output"].includes(entry.name))
        folders.push(path.join(folder, entry.name));
    }
  }
  return left;
}

const put = (at: number, words: readonly string[]): readonly LineChange[] =>
  words.length === 0 ? [] : [{ start: at, end: at, text: ` ${words.join(" ")}` }];

const stripPathPrefix = (target: string): string => {
  let clean = target.replaceAll("\\", "/");
  while (clean.startsWith("./")) clean = clean.slice(2);
  while (clean.endsWith("/") && clean.length > 1) clean = clean.slice(0, -1);
  return clean;
};

const rgPrefixOf = (target: string): string => {
  const clean = stripPathPrefix(target);
  return maskOmega(clean.startsWith("/") ? clean.slice(1) : clean);
};

const isCurrentDirOperand = (place: string): boolean => place === "." || place === "./";

function omitSpan(
  line: string,
  span: { readonly start: number; readonly end: number },
  insertAt: number,
): LineChange {
  if (span.start > insertAt && (line[span.start - 1] === " " || line[span.start - 1] === "\t")) {
    return { start: span.start - 1, end: span.end, text: "" };
  }
  if (span.end <= insertAt && (line[span.end] === " " || line[span.end] === "\t")) {
    return { start: span.start, end: span.end + 1, text: "" };
  }
  return { start: span.start, end: span.end, text: "" };
}

function inSearch(
  line: string,
  search: Search,
  stores: readonly Store[],
  cwd: CwdState,
  cwdFlags: CwdFlags,
  vars: ReadonlyMap<string, string>,
  canonicalRoot: string,
  resolver: PathResolver,
  isOurs: (store: Store) => boolean,
): readonly LineChange[] {
  // `grep price *`: the shell names no file with a dot in front.
  if (search.isShallow) return [];
  const { name, takesHidden, end } = search;
  const expandedPlaces = search.rawPlaces.map((one) => expandVars(one, vars, cwd.logical));
  const expandedFilters = search.optionValues.map((one) => expandVars(one, vars, cwd.logical));
  const classified = classifyPlaces(expandedPlaces, stores, cwd, cwdFlags, canonicalRoot, resolver);
  const isHidden = (place: string): boolean => regExpTest(/(?:^|\/)\.[^./]/u, place);
  const isKnownPlaces =
    search.places !== undefined || expandedPlaces.every((one) => !regExpTest(/[$*?[]/u, one));
  const touchesOmegaOrStore =
    cwdFlags.inOmega ||
    cwdFlags.aliasInStore ||
    classified.some((one) => one.omegaTarget || one.storeAlias);
  if (
    name === "rg" &&
    !takesHidden &&
    isKnownPlaces &&
    !expandedPlaces.some(isHidden) &&
    !touchesOmegaOrStore
  ) {
    return [];
  }
  const left = leftOut(stores, classified, expandedFilters, cwdFlags);
  const hasPlaces = classified.length > 0;
  const usesCurrentDir = !hasPlaces || classified.some((one) => isCurrentDirOperand(one.place));

  if (name === "rg") {
    const args = new Set<string>();
    for (const { place } of left) {
      args.add(`--iglob ${singleQuoted(`!**/${place}`)}`);
    }
    const omitChanges: LineChange[] = [];
    const allAliases = hasPlaces
      ? classified.every((one) => one.storeAlias)
      : cwdFlags.aliasInStore;
    if (allAliases) {
      args.add(`--iglob ${singleQuoted("!*")}`);
    } else {
      if (cwdFlags.aliasInStore && usesCurrentDir) {
        args.add(`--iglob ${singleQuoted("!*")}`);
      }
      for (let idx = 0; idx < classified.length; idx += 1) {
        const one = classified[idx]!;
        if (!one.storeAlias || isCurrentDirOperand(one.place)) continue;
        const span = search.placeSpans[idx];
        if (span !== undefined) omitChanges.push(omitSpan(line, span, end));
      }
      if (
        omitChanges.length > 0 &&
        classified.length - omitChanges.length === 1 &&
        !search.noFilename &&
        !search.withFilename
      ) {
        args.add("--with-filename");
      }
    }
    if (cwdFlags.inOmega && usesCurrentDir) {
      for (const { place, isFolder } of left) {
        if (!place.startsWith(IN_OMEGA)) continue;
        const sub = place.slice(IN_OMEGA.length);
        args.add(`--iglob ${singleQuoted(`!${sub}`)}`);
        if (isFolder) args.add(`--iglob ${singleQuoted(`!${sub}/**`)}`);
      }
    }
    for (const one of classified) {
      if (!one.omegaTarget || isCurrentDirOperand(one.place)) continue;
      const prefix = rgPrefixOf(one.place);
      if (prefix === "" || prefix === ".") continue;
      for (const { place, isFolder } of left) {
        if (!place.startsWith(IN_OMEGA)) continue;
        const sub = place.slice(IN_OMEGA.length);
        args.add(`--iglob ${singleQuoted(`!**/${prefix}/${sub}`)}`);
        if (isFolder) args.add(`--iglob ${singleQuoted(`!**/${prefix}/${sub}/**`)}`);
      }
    }
    return [...put(end, [...args]), ...omitChanges];
  }

  const allAliases = hasPlaces ? classified.every((one) => one.storeAlias) : cwdFlags.aliasInStore;
  if (allAliases) {
    return put(end, [singleQuoted("--exclude=*")]);
  }
  const allInOmega = hasPlaces ? classified.every((one) => one.omegaTarget) : cwdFlags.inOmega;
  const args = new Set<string>();
  // What lies outside the project was not looked through.
  const isInProject = (target: string | undefined): boolean =>
    target !== undefined &&
    canonicalRoot !== "" &&
    (target === canonicalRoot || target.startsWith(canonicalRoot + path.sep));
  const staysInProject = hasPlaces
    ? classified.every((one) => isInProject(one.realTarget))
    : isInProject(cwd.real);
  for (const store of left) {
    const { forGrep, isFolder, place } = store;
    if (forGrep !== undefined) {
      args.add(singleQuoted(`--exclude${isFolder ? "-dir" : ""}=${forGrep}`));
    } else if (place.startsWith(IN_OMEGA) && (allInOmega || (staysInProject && isOurs(store)))) {
      const sub = place.slice(IN_OMEGA.length);
      if (!sub.includes("/")) {
        args.add(singleQuoted(`--exclude${isFolder ? "-dir" : ""}=${sub}`));
      }
    }
  }
  if (cwdFlags.aliasInStore && usesCurrentDir) {
    args.add(singleQuoted("--exclude-dir=."));
  }
  const omitChanges: LineChange[] = [];
  for (let idx = 0; idx < classified.length; idx += 1) {
    const one = classified[idx]!;
    if (!one.storeAlias || isCurrentDirOperand(one.place)) continue;
    const span = search.placeSpans[idx];
    if (span !== undefined) omitChanges.push(omitSpan(line, span, end));
  }
  if (
    omitChanges.length > 0 &&
    classified.length - omitChanges.length === 1 &&
    !search.noFilename &&
    !search.withFilename
  ) {
    args.add("-H");
  }
  return [...put(end, [...args]), ...omitChanges];
}

/** `git grep` passes over what git ignores, but for these two. */
const TAKES_IGNORED = /^--no-(?:index|exclude-standard)$/u;

function inGitGrep(
  line: string,
  { words }: PlainCommand,
  stores: readonly Store[],
  cwd: CwdState,
  cwdFlags: CwdFlags,
  vars: ReadonlyMap<string, string>,
  canonicalRoot: string,
  resolver: PathResolver,
): readonly LineChange[] {
  const verb = words.findIndex(({ text }) => text === "grep");
  const isGit =
    words[0].text === "git" && words.slice(1, verb).every(({ text }) => text === "--no-pager");
  const rest = words.slice(verb + 1);
  if (!isGit || verb < 1 || !rest.some(({ text }) => regExpTest(TAKES_IGNORED, text))) return [];
  const named = rest.map(({ start, end }) =>
    expandVars(unquote(line.slice(start, end)), vars, cwd.logical),
  );
  const classified = classifyPlaces(named, stores, cwd, cwdFlags, canonicalRoot, resolver);
  const left = leftOut(stores, classified, [], cwdFlags);
  const specs = new Set<string>();
  if (
    cwdFlags.aliasInStore &&
    !classified.some((one) => !one.storeAlias && one.realTarget !== undefined)
  ) {
    return put(words.at(-1)!.end, [singleQuoted(":(exclude,glob)**")]);
  }
  for (const { place, isFolder } of left) {
    specs.add(singleQuoted(`:(exclude,glob)**/${place}${isFolder ? "/**" : ""}`));
    if (cwdFlags.inOmega && place.startsWith(IN_OMEGA)) {
      const sub = place.slice(IN_OMEGA.length);
      specs.add(singleQuoted(`:(exclude,glob)${sub}${isFolder ? "/**" : ""}`));
    }
  }
  for (const one of classified) {
    const prefix = rgPrefixOf(one.place);
    if (prefix === "" || prefix === ".") continue;
    if (one.storeAlias) {
      specs.add(singleQuoted(`:(exclude,glob)${prefix}`));
      specs.add(singleQuoted(`:(exclude,glob)${prefix}/**`));
    }
    if (one.omegaTarget) {
      for (const { place, isFolder } of left) {
        if (!place.startsWith(IN_OMEGA)) continue;
        const sub = place.slice(IN_OMEGA.length);
        specs.add(singleQuoted(`:(exclude,glob)${prefix}/${sub}${isFolder ? "/**" : ""}`));
      }
    }
  }
  return put(words.at(-1)!.end, [...specs]);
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

const findPrefix = (startPath: string): string => {
  if (isCurrentDirOperand(startPath)) return "./";
  return startPath.endsWith("/") ? startPath : `${startPath}/`;
};

function inFind(
  line: string,
  command: PlainCommand,
  after: readonly PlainCommand[],
  stores: readonly Store[],
  cwd: CwdState,
  cwdFlags: CwdFlags,
  vars: ReadonlyMap<string, string>,
  canonicalRoot: string,
  resolver: PathResolver,
  namesAreRead: boolean,
): readonly LineChange[] {
  const words = programOf(command.words);
  if (words[0]?.text !== "find") return [];
  // `\(` as it stands in the line: the reader has another sign for it.
  const said = words.map(({ start, end }) => unquote(line.slice(start, end)));
  const extraStartPaths: string[] = [];
  let at = 1;
  while (said[at] !== undefined) {
    if (regExpTest(FIND_PRE_FLAG, said[at]!)) {
      at += 1;
    } else if (regExpTest(FIND_PRE_TAKES, said[at]!)) {
      if (said[at + 1] === undefined) return [];
      if (said[at] === "-f") {
        extraStartPaths.push(expandVars(said[at + 1]!, vars, cwd.logical));
      }
      at += 2;
    } else {
      break;
    }
  }
  const pathsStart = at;
  while (said[at] !== undefined && !regExpTest(/^(?:-.|[(!]$)/u, said[at]!)) at += 1;
  const startPaths = [
    ...extraStartPaths,
    ...said.slice(pathsStart, at).map((one) => expandVars(one, vars, cwd.logical)),
  ];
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
  let hasBranches = false;
  for (let i = at; i < said.length; i += 1) {
    const one = said[i]!;
    if (one === "(") depth += 1;
    else if (one === ")") depth -= 1;
    // `-name a -o -name b`: what stands in front counts for the first of the two only, so brackets go around them.
    else if (depth === 0 && regExpTest(/^(?:-o|-or|,)$/u, one)) hasBranches = true;
    else if (regExpTest(DOES_MORE, one)) return [];
    else if (regExpTest(FIND_FILTER, one) && said[i + 1] !== undefined) {
      filters.push(expandVars(said[i + 1]!, vars, cwd.logical));
      i += 1;
    } else if (regExpTest(/^-exec(?:dir)?$/u, one)) {
      started.push(said[i + 1] ?? "");
      while (said[i] !== undefined && said[i] !== ";" && said[i] !== "+") i += 1;
    }
  }
  const reads =
    started.length > 0
      ? started.every(isReader)
      : goesToReader(after) || (namesAreRead && after.every(({ afterPipe }) => afterPipe));
  if (!reads) return [];
  const classified = classifyPlaces(startPaths, stores, cwd, cwdFlags, canonicalRoot, resolver);
  const left = leftOut(stores, classified, filters, cwdFlags);
  const entries = new Set<string>();
  const usesCurrentDir =
    startPaths.length === 0 || startPaths.some((one) => isCurrentDirOperand(one));
  const omegaPrefixes = new Set<string>();
  if (cwdFlags.inOmega && usesCurrentDir) omegaPrefixes.add("./");
  for (const one of classified) {
    if (one.omegaTarget) omegaPrefixes.add(findPrefix(one.place));
  }
  for (const { place, isFolder } of left) {
    const suffix = isFolder ? "/*" : "";
    entries.add(`! -path ${singleQuoted(`*/${place}${suffix}`)}`);
    if (place.startsWith(IN_OMEGA)) {
      const sub = place.slice(IN_OMEGA.length);
      for (const prefix of omegaPrefixes) {
        entries.add(`! -path ${singleQuoted(`${maskOmega(prefix)}${sub}${suffix}`)}`);
      }
    }
  }
  if (cwdFlags.aliasInStore && usesCurrentDir) {
    entries.add(`! -path ${singleQuoted(".")}`);
    entries.add(`! -path ${singleQuoted("./*")}`);
  }
  for (const one of classified) {
    if (!one.storeAlias) continue;
    const prefix = findPrefix(one.place);
    entries.add(`! -path ${singleQuoted(maskOmega(one.place))}`);
    entries.add(`! -path ${singleQuoted(maskOmega(`${prefix}*`))}`);
  }
  if (!hasBranches || entries.size === 0) return put(words[at - 1]!.end, [...entries]);
  return [...put(words[at - 1]!.end, [...entries, "'('"]), ...put(words.at(-1)!.end, ["')'"])];
}
const isReader = (program: string): boolean => regExpTest(PRINTS, program);

/** Whether the names that `find` prints go to `xargs grep` or its like further down the pipe. */
function goesToReader(after: readonly PlainCommand[]): boolean {
  for (const { words, afterPipe } of after) {
    if (!afterPipe) return false;
    const [program, ...rest] = programOf(words);
    if (program?.text !== "xargs") continue;
    let at = 0;
    while (rest[at]?.text.startsWith("-") === true)
      at += regExpTest(/^-[nPILdsE]$/u, rest[at]!.text) ? 2 : 1;
    return isReader(programOf(rest.slice(at))[0]?.text ?? "");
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
