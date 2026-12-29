/**
 * What Omega stores in the open folder by itself: saved chats, long outputs, what teams did. A search that reads them finds every search
 * before it, and what it finds is stored again, so each one is longer than all the others together. They are left out when a line starts,
 * of a search with `grep` or `rg`, of `git grep --no-index`, and of a `find` that hands its files to one. Symlink operands pointing
 * into those stores are omitted alongside other targets (keeping filename prefixes when one remains), nothing is decided here, and what
 * people keep in `.omega` themselves is found as before.
 */
import { realpathSync } from "node:fs";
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
  // `{}` of `find -exec` is a plain word, and the reader knows no brackets.
  const { commands, searches } = searchesOf(line.replaceAll("{}", "__"));
  const searchByCmd = new Map<PlainCommand, Search>(searches.map((one) => [one.command, one]));
  const vars = new Map<string, string>();
  let cwd: CwdState = {
    logical: startCwd,
    real: startCwd === "" ? "" : resolver.canonical(startCwd),
  };
  const changes: LineChange[] = [];
  for (let at = 0; at < commands.length; at += 1) {
    const command = commands[at]!;
    const localVars = commandVars(command, vars, cwd.logical);
    const flags = cwdStoreFlags(root, canonicalRoot, cwd, stores);
    const search = searchByCmd.get(command);
    if (search !== undefined && (search.name === "rg" || grepCan)) {
      changes.push(
        ...inSearch(line, search, stores, cwd, flags, localVars, canonicalRoot, resolver),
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
      ),
    );
    cwd = updateShellState(line, command, vars, cwd, resolver);
  }
  return changes;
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
  for (const { forGrep, isFolder, place } of left) {
    if (forGrep !== undefined) {
      args.add(singleQuoted(`--exclude${isFolder ? "-dir" : ""}=${forGrep}`));
    } else if (allInOmega && place.startsWith(IN_OMEGA)) {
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
  { words }: PlainCommand,
  after: readonly PlainCommand[],
  stores: readonly Store[],
  cwd: CwdState,
  cwdFlags: CwdFlags,
  vars: ReadonlyMap<string, string>,
  canonicalRoot: string,
  resolver: PathResolver,
): readonly LineChange[] {
  if (words[0].text !== "find") return [];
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
  for (let i = at; i < said.length; i += 1) {
    const one = said[i]!;
    if (one === "(") depth += 1;
    else if (one === ")") depth -= 1;
    // `-name a -o -name b`: what stands in front counts for the first of the two only.
    else if (depth === 0 && regExpTest(/^(?:-o|-or|,)$/u, one)) return [];
    else if (regExpTest(DOES_MORE, one)) return [];
    else if (regExpTest(FIND_FILTER, one) && said[i + 1] !== undefined) {
      filters.push(expandVars(said[i + 1]!, vars, cwd.logical));
      i += 1;
    } else if (regExpTest(/^-exec(?:dir)?$/u, one)) {
      started.push(said[i + 1] ?? "");
      while (said[i] !== undefined && said[i] !== ";" && said[i] !== "+") i += 1;
    }
  }
  const reads = started.length > 0 ? started.every(isReader) : goesToReader(after);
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
  return put(words[at - 1]!.end, [...entries]);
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
