/**
 * Active writing-swarm file claims and settlement merge mutex.
 *
 * When a writing team runs beside the chat in its isolated copy (`.omega/society-copies/<run>/root`),
 * its assigned files stay reserved until settlement finishes:
 *   - a second writing swarm cannot claim overlapping paths concurrently (even across symlinks);
 *   - the main chat agent cannot collide with those files via file mutation OR mutating shell tools
 *     while the team runs;
 *   - settlement (`bringTheFilesIn`) runs under a canonical per-folder mutex so concurrent settles
 *     never race (even across symlinked workspace paths).
 */
import { readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { JsonObject, RuntimeMiddleware } from "@omega/core";
import { ownField } from "../own-fields.js";
import { currentHelper } from "../society/member-watch.js";
import { besideNow } from "./beside-scope.js";
import { sanitizeExternalTerminalText } from "./terminal-text-sanitizer.js";

const FILE_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  "file_write",
  "edit_file",
  "file_delete",
  "file_move",
  "batch_edit",
  "multi_edit",
]);

const SHELL_TOOLS: ReadonlySet<string> = new Set([
  "shell",
  "terminal_exec",
  "bash",
  "exec_command",
]);

/** Simple read-only commands safe to allow in a claimed folder when no redirection/subshell/write flag is present. */
const READ_ONLY_SIMPLE_BINARIES: ReadonlySet<string> = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "stat",
  "file",
  "which",
  "echo",
  "printf",
  "ps",
  "date",
  "uname",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "tree",
  "diff",
  "sort",
  "uniq",
  "cut",
  "tr",
]);

const READ_ONLY_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "grep",
  "blame",
  "describe",
  "shortlog",
]);

export interface ActiveWritingClaimInput {
  readonly id: string;
  readonly chatId?: string;
  readonly folder: string;
  readonly files: readonly string[];
  readonly job: string;
}

export interface ActiveWritingClaimSnapshot {
  readonly id: string;
  readonly chatId?: string;
  readonly folder: string;
  readonly files: readonly string[];
  readonly job: string;
}

export interface ActiveWritingConflict {
  readonly ownerId: string;
  readonly file: string;
  readonly folder: string;
  readonly viaShell?: true;
}

interface StoredClaim {
  readonly id: string;
  readonly chatId?: string;
  readonly folder: string;
  readonly folderKey: string;
  readonly job: string;
  readonly files: readonly string[];
  readonly keys: readonly string[];
}

/**
 * Resolve symlinks canonically even when the leaf (or multiple trailing segments) does not exist yet:
 * walk upward to the nearest existing ancestor, resolve it via `realpathSync.native`, and re-join tail segments.
 */
export function canonicalRealPath(target: string): string {
  let resolved = path.resolve(target);
  for (let hops = 0; hops < 32; hops += 1) {
    const tail: string[] = [];
    let cursor = resolved;
    let redirected = false;
    for (;;) {
      try {
        const real = realpathSync.native(cursor);
        return tail.length === 0 ? real : path.join(real, ...tail);
      } catch {
        try {
          const linkTarget = readlinkSync(cursor);
          const nextCursor = path.resolve(path.dirname(cursor), linkTarget);
          resolved = tail.length === 0 ? nextCursor : path.join(nextCursor, ...tail);
          redirected = true;
          break;
        } catch {
          const parent = path.dirname(cursor);
          if (parent === cursor) return resolved;
          tail.unshift(path.basename(cursor));
          cursor = parent;
        }
      }
    }
    if (!redirected) return resolved;
  }
  return resolved;
}

function normalizePathKey(resolved: string): string {
  return canonicalRealPath(resolved)
    .split(path.sep)
    .join("/")
    .replace(/(?<=.)\/+$/u, "")
    .normalize("NFC")
    .toLowerCase();
}

function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function resolveCandidate(baseDir: string, raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const expanded = /^~[/\\]/u.test(trimmed) ? path.join(homedir(), trimmed.slice(2)) : trimmed;
  return normalizePathKey(path.resolve(baseDir, expanded));
}

function targetPathsOfTool(toolName: string, args: unknown): readonly string[] {
  if (
    !FILE_MUTATION_TOOLS.has(toolName) ||
    args === null ||
    typeof args !== "object" ||
    Array.isArray(args)
  ) {
    return [];
  }
  const obj = args as JsonObject;
  const found: string[] = [];
  for (const field of ["path", "from", "to"] as const) {
    if (field === "from" && ownField(obj, "copy") === true) continue;
    const value = ownField(obj, field);
    if (typeof value === "string" && value.trim() !== "") found.push(value.trim());
  }
  const ops = ownField(obj, "operations");
  if (Array.isArray(ops)) {
    for (const op of ops) {
      if (op === null || typeof op !== "object" || Array.isArray(op)) continue;
      const value = ownField(op as JsonObject, "path");
      if (typeof value === "string" && value.trim() !== "") found.push(value.trim());
    }
  }
  return found;
}

/** Tokenize a simple shell segment (preserving quoted strings, failing closed on unmatched quotes). */
function tokenizeSegment(segment: string): readonly string[] | undefined {
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: "'" | '"' | undefined;
  let escaped = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (escaped) {
      current += ch;
      hasToken = true;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote !== undefined || escaped) return undefined;
  if (hasToken) tokens.push(current);
  return tokens;
}

const SHELL_PREFIX_KEYWORDS: ReadonlySet<string> = new Set([
  "if",
  "then",
  "else",
  "elif",
  "do",
  "!",
]);

const SHELL_NOOP_KEYWORDS: ReadonlySet<string> = new Set(["fi", "done", "true", "false"]);

/** Only pure display/locale env prefixes are allowed ahead of read-only commands; fail closed on GIT_*, PATH, LD_*, etc. */
const SAFE_READ_ONLY_ENV_NAMES: ReadonlySet<string> = new Set([
  "LANG",
  "TZ",
  "NO_COLOR",
  "CLICOLOR",
  "TERM",
  "COLUMNS",
  "LINES",
]);

function isSafeReadOnlyEnvAssignment(token: string): boolean {
  const eq = token.indexOf("=");
  if (eq <= 0) return false;
  const name = token.slice(0, eq);
  if (SAFE_READ_ONLY_ENV_NAMES.has(name)) return true;
  if (!name.startsWith("LC_")) return false;
  for (let i = 3; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    const ok =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 95;
    if (!ok) return false;
  }
  return true;
}

/** Match GNU getopt abbreviated long options (down to single-letter `--x` abbreviations). */
function matchesLongOptPrefix(arg: string, fullOpt: string, minLen = 3): boolean {
  if (!arg.startsWith("--")) return false;
  const eq = arg.indexOf("=");
  const name = eq >= 0 ? arg.slice(0, eq) : arg;
  return name.length >= minLen && fullOpt.startsWith(name);
}

function isAsciiDigits(value: string, start = 0): boolean {
  if (start >= value.length) return false;
  for (let i = start; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

/** Strictly O(n) linear address check matching `PURE_SED_PRINT_SCRIPT` (no backslashes, no newlines, no alternate delimiters or flags). */
function isPureSedAddress(raw: string, allowSigned: boolean): boolean {
  if (raw === "$") return true;
  if (raw.length >= 3 && raw.startsWith("/") && raw.endsWith("/")) {
    for (let i = 1; i < raw.length - 1; i += 1) {
      const ch = raw.charAt(i);
      if (ch === "/" || ch === "\\" || ch === "\n" || ch === "\r") return false;
    }
    return true;
  }
  const start = allowSigned && (raw.startsWith("+") || raw.startsWith("-")) ? 1 : 0;
  return isAsciiDigits(raw, start);
}

/**
 * Strictly closed, non-backtracking O(n) linear check for read-only `sed -n` print/quit scripts
 * (e.g. `1,50p`, `/error/p`, `10,20p;20q`, `$p`). Rejects backslashes, substitutions, writes, exec,
 * custom delimiters (`\|x|`), and regex flags (`/x/I`).
 */
function isPureSedPrintScript(script: string): boolean {
  if (script.includes("\n") || script.includes("\r") || script.includes("\\")) return false;
  let count = 0;
  for (const rawClause of script.split(";")) {
    const clause = rawClause.trim();
    if (clause === "") continue;
    const cmd = clause[clause.length - 1];
    if (cmd !== "p" && cmd !== "q") return false;
    const addrPart = clause.slice(0, -1).trim();
    if (addrPart === "") return false;
    const comma = addrPart.indexOf(",");
    if (comma < 0) {
      if (!isPureSedAddress(addrPart, false)) return false;
    } else {
      if (addrPart.indexOf(",", comma + 1) >= 0) return false;
      if (!isPureSedAddress(addrPart.slice(0, comma).trim(), false)) return false;
      if (!isPureSedAddress(addrPart.slice(comma + 1).trim(), true)) return false;
    }
    count += 1;
  }
  return count > 0;
}

/** Strict fail-closed flag allowlist for `sed`: requires `-n`/`--quiet`/`--silent` and strictly closed print/quit scripts only. */
function isSafeSedArgs(args: readonly string[]): boolean {
  const scripts: string[] = [];
  const positionals: string[] = [];
  let hasQuiet = false;
  let endOfFlags = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (!endOfFlags && arg === "--") {
      if (positionals.length > 0) return false;
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-") && arg !== "-") {
      if (positionals.length > 0) return false;
      if (arg === "-e" || arg === "--expression") {
        const next = args[i + 1];
        if (next === undefined) return false;
        scripts.push(next);
        i += 1;
        continue;
      }
      if (arg.startsWith("--expression=")) {
        scripts.push(arg.slice("--expression=".length));
        continue;
      }
      if (arg === "--quiet" || arg === "--silent") {
        hasQuiet = true;
        continue;
      }
      if (arg === "--regexp-extended" || arg === "--posix") {
        continue;
      }
      if (arg.startsWith("--")) {
        // Fail closed on any abbreviated or unrecognized long option (e.g. `--i`, `--in-pl`, `--f`).
        return false;
      }
      // Single-dash short flag cluster: allow ONLY `n`, `E`, `r`, and trailing `e` (with optional attached script).
      let clusterOk = true;
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg.charAt(j);
        if (ch === "n") {
          hasQuiet = true;
        } else if (ch === "E" || ch === "r") {
          // safe extended-regex flag
        } else if (ch === "e") {
          if (j === arg.length - 1) {
            const next = args[i + 1];
            if (next === undefined) return false;
            scripts.push(next);
            i += 1;
          } else {
            scripts.push(arg.slice(j + 1));
          }
          break;
        } else {
          clusterOk = false;
          break;
        }
      }
      if (!clusterOk) return false;
      continue;
    }
    positionals.push(arg);
  }
  if (scripts.length === 0) {
    const firstPositional = positionals[0];
    if (firstPositional === undefined) return false;
    scripts.push(firstPositional);
  }
  return hasQuiet && scripts.length > 0 && scripts.every(isPureSedPrintScript);
}

const SAFE_SORT_SHORT_BOOLS: ReadonlySet<string> = new Set([
  "b",
  "c",
  "C",
  "d",
  "f",
  "g",
  "h",
  "i",
  "M",
  "n",
  "r",
  "R",
  "s",
  "u",
  "V",
  "z",
]);
const SAFE_SORT_SHORT_VALUE: ReadonlySet<string> = new Set(["k", "t"]);
const SAFE_SORT_LONG_BOOLS: ReadonlySet<string> = new Set([
  "--ignore-leading-blanks",
  "--dictionary-order",
  "--ignore-case",
  "--general-numeric-sort",
  "--human-numeric-sort",
  "--ignore-nonprinting",
  "--month-sort",
  "--numeric-sort",
  "--random-sort",
  "--reverse",
  "--stable",
  "--unique",
  "--version-sort",
  "--zero-terminated",
  "--check",
  "--check=quiet",
  "--check=silent",
  "--check=diagnose-first",
]);
const SAFE_SORT_LONG_VALUE: ReadonlySet<string> = new Set(["--key", "--field-separator"]);

/** Strict fail-closed flag allowlist for `sort` (blocks `-o`, `-uo`, `--o=FILE`, `--outp=...`, `--compress-program`, and any unknown option). */
function isSafeSortArgs(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg === "-") continue;
    if (arg.startsWith("--")) {
      if (SAFE_SORT_LONG_BOOLS.has(arg)) continue;
      const eq = arg.indexOf("=");
      if (eq >= 0) {
        if (SAFE_SORT_LONG_VALUE.has(arg.slice(0, eq))) continue;
        return false;
      }
      if (SAFE_SORT_LONG_VALUE.has(arg)) {
        if (i + 1 >= args.length) return false;
        i += 1;
        continue;
      }
      return false;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg.charAt(j);
      if (SAFE_SORT_SHORT_BOOLS.has(ch)) continue;
      if (SAFE_SORT_SHORT_VALUE.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 >= args.length) return false;
          i += 1;
        }
        break;
      }
      return false;
    }
  }
  return true;
}

const SAFE_GIT_GLOBAL_BOOLS: ReadonlySet<string> = new Set([
  "-P",
  "--no-pager",
  "--bare",
  "--no-replace-objects",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
]);
const SAFE_GIT_GLOBAL_VALUE: ReadonlySet<string> = new Set([
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
]);
const SAFE_GIT_GREP_SHORT_BOOLS: ReadonlySet<string> = new Set([
  "a",
  "c",
  "E",
  "F",
  "G",
  "h",
  "H",
  "i",
  "I",
  "l",
  "L",
  "n",
  "o",
  "p",
  "P",
  "q",
  "r",
  "v",
  "w",
  "W",
  "z",
]);
const SAFE_GIT_GREP_SHORT_VALUE: ReadonlySet<string> = new Set(["e", "A", "B", "C", "m"]);
const SAFE_GIT_GREP_LONG_BOOLS: ReadonlySet<string> = new Set([
  "--cached",
  "--untracked",
  "--no-index",
  "--exclude-standard",
  "--no-exclude-standard",
  "--recurse-submodules",
  "--no-recurse-submodules",
  "--text",
  "--ignore-case",
  "--word-regexp",
  "--invert-match",
  "--full-name",
  "--extended-regexp",
  "--basic-regexp",
  "--perl-regexp",
  "--fixed-strings",
  "--line-number",
  "--column",
  "--files-with-matches",
  "--name-only",
  "--files-without-match",
  "--count",
  "--all-match",
  "--quiet",
  "--null",
  "--only-matching",
  "--show-function",
  "--function-context",
  "--heading",
  "--break",
  "--and",
  "--or",
  "--not",
  "--color",
  "--no-color",
  "--color=always",
  "--color=never",
  "--color=auto",
  "--no-textconv",
  "--no-ext-grep",
]);
const SAFE_GIT_GREP_LONG_VALUE: ReadonlySet<string> = new Set([
  "--regexp",
  "--after-context",
  "--before-context",
  "--context",
  "--max-count",
  "--max-depth",
  "--threads",
]);

/** Strict fail-closed flag allowlist for `git grep` (blocks `-O`, `--op=PROGRAM`, `--open-files-in-pager`, `--textconv`, and any unknown option). */
function isSafeGitGrepArgs(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg === "-") continue;
    if (arg.startsWith("--")) {
      if (SAFE_GIT_GREP_LONG_BOOLS.has(arg)) continue;
      const eq = arg.indexOf("=");
      if (eq >= 0) {
        if (SAFE_GIT_GREP_LONG_VALUE.has(arg.slice(0, eq))) continue;
        return false;
      }
      if (SAFE_GIT_GREP_LONG_VALUE.has(arg)) {
        if (i + 1 >= args.length) return false;
        i += 1;
        continue;
      }
      return false;
    }
    if (isAsciiDigits(arg, 1)) continue;
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg.charAt(j);
      if (SAFE_GIT_GREP_SHORT_BOOLS.has(ch)) continue;
      if (SAFE_GIT_GREP_SHORT_VALUE.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 >= args.length) return false;
          i += 1;
        }
        break;
      }
      return false;
    }
  }
  return true;
}

function isReadOnlyCommandSegment(tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  let index = 0;
  // Skip leading shell control-flow keywords and strictly safe locale/display VAR=VALUE env assignments.
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (SHELL_PREFIX_KEYWORDS.has(token)) {
      index += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) {
      if (!isSafeReadOnlyEnvAssignment(token)) return false;
      index += 1;
      continue;
    }
    break;
  }
  if (index >= tokens.length) return true;
  const bin = tokens[index]!;
  // Only bare command names with NO path separators may match the read-only allowlist (blocks `./test`, `scripts/test`, `./ls`, `./true`, `./python`, `./[`).
  if (bin === "" || bin.includes("/") || bin.includes("\\")) return false;
  const args = tokens.slice(index + 1);
  if (SHELL_NOOP_KEYWORDS.has(bin) && args.length === 0) return true;
  if (bin === "[" || bin === "test") return true;
  if (bin === "go" && args.length === 1 && args[0] === "version") return true;
  if (
    (bin === "python" ||
      bin === "python3" ||
      bin === "gcc" ||
      bin === "g++" ||
      bin === "clang" ||
      bin === "rustc" ||
      bin === "cargo") &&
    args.length === 1 &&
    (args[0] === "-V" || args[0] === "--version")
  ) {
    return true;
  }
  if (bin === "git") {
    let subIndex = 0;
    while (subIndex < args.length) {
      const flag = args[subIndex];
      if (flag === undefined || !flag.startsWith("-")) break;
      if (SAFE_GIT_GLOBAL_BOOLS.has(flag)) {
        subIndex += 1;
        continue;
      }
      if (SAFE_GIT_GLOBAL_VALUE.has(flag)) {
        if (subIndex + 1 >= args.length) return false;
        subIndex += 2;
        continue;
      }
      const eq = flag.indexOf("=");
      if (flag.startsWith("--") && eq > 0 && SAFE_GIT_GLOBAL_VALUE.has(flag.slice(0, eq))) {
        subIndex += 1;
        continue;
      }
      // Fail closed on `-c`, `--config-env`, `--exec-path`, and any abbreviated or unknown global flag.
      return false;
    }
    const sub = args[subIndex];
    if (sub === undefined || !READ_ONLY_GIT_SUBCOMMANDS.has(sub)) return false;
    const subArgs = args.slice(subIndex + 1);
    if (sub === "grep") return isSafeGitGrepArgs(subArgs);
    // For other read-only git subcommands, reject abbreviated/full write or exec flags up to `--`.
    for (const arg of subArgs) {
      if (arg === "--") break;
      if (
        matchesLongOptPrefix(arg, "--output", 3) ||
        matchesLongOptPrefix(arg, "--config-env", 3) ||
        matchesLongOptPrefix(arg, "--ext-diff", 3) ||
        matchesLongOptPrefix(arg, "--textconv", 3) ||
        matchesLongOptPrefix(arg, "--exec-path", 3)
      ) {
        return false;
      }
    }
    return true;
  }
  if (bin === "find") {
    const mutatingFindFlags = new Set([
      "-delete",
      "-exec",
      "-execdir",
      "-ok",
      "-okdir",
      "-fprint",
      "-fprint0",
      "-fprintf",
      "-fls",
    ]);
    return !args.some((arg) => mutatingFindFlags.has(arg));
  }
  if (bin === "cd") {
    // `cd <dir>` changes working directory only (never mutates files).
    return args.length <= 2;
  }
  if (bin === "node") {
    return args.length === 1 && (args[0] === "-v" || args[0] === "--version");
  }
  if (bin === "sed") {
    return isSafeSedArgs(args);
  }
  if (!READ_ONLY_SIMPLE_BINARIES.has(bin)) return false;
  // `sort`: strict fail-closed flag allowlist (blocks `-o`, `--o=FILE`, `--compress-program`, and any unknown flag).
  if (bin === "sort") {
    return isSafeSortArgs(args);
  }
  // `tree` mutating flags: `-o`, `-ao`, `--o*`/`--output*`.
  if (bin === "tree") {
    for (const arg of args) {
      if (arg === "--") break;
      if (/^-[^-]*o/u.test(arg) || matchesLongOptPrefix(arg, "--output", 3)) return false;
    }
  }
  // `file -C` / `--compile` (including abbreviated `--c*`) writes compiled magic files in cwd.
  if (bin === "file") {
    for (const arg of args) {
      if (arg === "--") break;
      if (/^-[^-]*C/u.test(arg) || matchesLongOptPrefix(arg, "--compile", 3)) return false;
    }
  }
  // `rg --pre` / `--pre-glob` / `--hostname-bin` executes an arbitrary preprocessor command.
  if (bin === "rg") {
    for (const arg of args) {
      if (arg === "--") break;
      if (
        matchesLongOptPrefix(arg, "--pre", 3) ||
        matchesLongOptPrefix(arg, "--pre-glob", 3) ||
        matchesLongOptPrefix(arg, "--hostname-bin", 3)
      ) {
        return false;
      }
    }
  }
  // `uniq [opts] [input [output]]`: a 2nd positional argument writes to `output`.
  if (bin === "uniq") {
    const positionals: string[] = [];
    let endOfFlags = false;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!;
      if (!endOfFlags && arg === "--") {
        endOfFlags = true;
        continue;
      }
      if (!endOfFlags && arg.startsWith("-") && arg !== "-") {
        // Options taking a value argument (`-f`, `-s`, `-w`, `--skip-fields`, `--skip-chars`, `--check-chars`).
        if (
          arg === "-f" ||
          arg === "-s" ||
          arg === "-w" ||
          arg === "--skip-fields" ||
          arg === "--skip-chars" ||
          arg === "--check-chars"
        ) {
          i += 1;
        }
        continue;
      }
      positionals.push(arg);
    }
    if (positionals.length > 1) return false;
  }
  return true;
}

/**
 * Strip strictly harmless fd-duplication and `/dev/null` stderr/stdout redirections
 * (`2>/dev/null`, `2>&1`, `1>&2`, `>&2`, `>/dev/null`) outside quotes before checking for real file writes.
 */
function stripHarmlessRedirections(command: string): string {
  return command.replace(
    /(?:^|(?<=\s))(?:(?:[12]?>>?)\s*\/dev\/null|[12]?>&[12])(?=$|[\s|;&])/gu,
    " ",
  );
}

/**
 * Fail-closed check: returns true ONLY when a shell command is provably read-only
 * (no file output redirections, no subshells/command substitution, and every pipeline segment is an allowlisted read-only command).
 */
export function isStrictlyReadOnlyShellCommand(command: string): boolean {
  const trimmed = stripHarmlessRedirections(command).trim();
  if (trimmed === "") return true;
  // Reject any remaining shell redirection, command substitution, process substitution, or newline-chained script.
  if (/[>`\n\r]/u.test(trimmed) || /\$\(|<\(|;\s*$/u.test(trimmed)) return false;
  // Split on simple unquoted control operators `|`, `&&`, `||`, `;`.
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let escaped = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      current += ch;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = undefined;
      else if (ch === "$") return false;
      current += ch;
      continue;
    }
    if (ch === "$" || ch === "{" || ch === "}" || ch === "(" || ch === ")") {
      // Fail closed on `$'...'`, `$VAR`, `${VAR}`, `$(...)`, `{a,b}` brace expansion, and subshells.
      return false;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "|" || ch === ";" || ch === "&") {
      const next = trimmed[i + 1];
      if ((ch === "|" && next === "|") || (ch === "&" && next === "&")) {
        i += 1;
      } else if (ch === "&") {
        // Backgrounding `&` fails closed.
        return false;
      }
      segments.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote !== undefined || escaped) return false;
  segments.push(current);
  for (const segment of segments) {
    const tokens = tokenizeSegment(segment.trim());
    if (tokens === undefined || !isReadOnlyCommandSegment(tokens)) return false;
  }
  return true;
}

/** Matches file-writing redirections including bash `>&file`, `&>file`, and `&>>file`, excluding pure fd duplications (`2>&1`). */
const SHELL_REDIR_TARGET_RE =
  /(?:&>>?|\d*>>?\|?|<>|\d*>&(?!\d+(?:$|[\s;|&()<>])))\s*(?:"([^"]+)"|'([^']+)'|([^\s;|&()<>]+))/gu;

/** Extract candidate path tokens from a shell command (arguments, redirection targets, and path-qualified executables). */
function shellPathCandidates(command: string): readonly string[] {
  const found: string[] = [];
  // Capture explicit redirection targets first (e.g., `> src/physics.js`, `>>out.txt`, `>&/proj/file`, `&>/proj/file`).
  for (const match of command.matchAll(SHELL_REDIR_TARGET_RE)) {
    const target = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (
      target !== "" &&
      !target.startsWith("-") &&
      target !== "/dev/null" &&
      !/^&\d+$/u.test(target)
    ) {
      found.push(target);
    }
  }
  // Split into command segments and skip each segment's leading keywords, env assignments, and bare binary name.
  const stripped = command.replace(SHELL_REDIR_TARGET_RE, " ");
  for (const rawSegment of stripped.split(/[;|&()\n\r]+/u)) {
    const segment = rawSegment.trim();
    if (segment === "") continue;
    const tokens =
      tokenizeSegment(segment) ?? segment.split(/\s+/u).map((t) => t.replace(/^["']|["']$/gu, ""));
    let index = 0;
    while (
      index < tokens.length &&
      (SHELL_PREFIX_KEYWORDS.has(tokens[index]!) ||
        SHELL_NOOP_KEYWORDS.has(tokens[index]!) ||
        /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index]!))
    ) {
      index += 1;
    }
    // Skip bare command names (e.g. `cd`, `rm`, `mv`, `echo`), but keep path-qualified scripts/binaries (`../proj/clean.sh`).
    const binToken = tokens[index];
    if (binToken !== undefined && !binToken.includes("/") && !binToken.includes("\\")) {
      index += 1;
    }
    for (; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      if (
        token === "" ||
        token.startsWith("-") ||
        token === "]" ||
        SHELL_PREFIX_KEYWORDS.has(token) ||
        SHELL_NOOP_KEYWORDS.has(token)
      ) {
        continue;
      }
      found.push(token);
    }
  }
  return found;
}

interface ParsedShellArgs {
  readonly command: string;
  readonly argv?: readonly string[];
  readonly unsafeArgv?: true;
  readonly cwd?: string;
}

function shellArgsOf(args: unknown): ParsedShellArgs | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const obj = args as JsonObject;
  const rawCommand = ownField(obj, "command") ?? ownField(obj, "cmd") ?? ownField(obj, "script");
  if (typeof rawCommand !== "string" || rawCommand.trim() === "") return undefined;
  const rawArgv = ownField(obj, "args") ?? ownField(obj, "argv");
  let argv: readonly string[] | undefined;
  let unsafeArgv = false;
  if (rawArgv !== undefined) {
    if (!Array.isArray(rawArgv)) {
      unsafeArgv = true;
    } else if (rawArgv.length > 0) {
      const collected: string[] = [];
      for (const item of rawArgv) {
        if (typeof item === "string") collected.push(item);
        else unsafeArgv = true;
      }
      if (collected.length > 0) argv = collected;
    }
  }
  const rawCwd =
    ownField(obj, "cwd") ?? ownField(obj, "workdir") ?? ownField(obj, "workingDirectory");
  return {
    command: rawCommand,
    ...(argv !== undefined ? { argv } : {}),
    ...(unsafeArgv ? { unsafeArgv: true as const } : {}),
    ...(typeof rawCwd === "string" && rawCwd.trim() !== "" ? { cwd: rawCwd.trim() } : {}),
  };
}

function isStrictlyReadOnlyShellCall(shell: ParsedShellArgs): boolean {
  if (shell.unsafeArgv === true) return false;
  if (shell.argv !== undefined && shell.argv.length > 0) {
    const trimmedCmd = shell.command.trim();
    if (/[>`\n\r${}()|;&]/u.test(trimmedCmd)) return false;
    const cmdTokens = tokenizeSegment(trimmedCmd);
    if (cmdTokens === undefined || cmdTokens.length !== 1) return false;
    return isReadOnlyCommandSegment([cmdTokens[0]!, ...shell.argv]);
  }
  return isStrictlyReadOnlyShellCommand(shell.command);
}

export class ActiveWritingClaims {
  private readonly claims = new Map<string, StoredClaim>();
  private readonly mergeChains = new Map<string, Promise<void>>();
  private mergingCount = 0;

  acquire(
    input: ActiveWritingClaimInput,
  ):
    | { readonly ok: true; readonly release: () => void }
    | { readonly ok: false; readonly ownerId: string; readonly conflicts: readonly string[] } {
    const folder = canonicalRealPath(input.folder);
    const folderKey = normalizePathKey(folder);
    const entries = input.files.map((file) => ({
      file,
      key: normalizePathKey(path.resolve(folder, file)),
    }));
    const conflicts: string[] = [];
    let ownerId: string | undefined;
    for (const existing of this.claims.values()) {
      if (existing.id === input.id) continue;
      for (const entry of entries) {
        if (existing.keys.some((other) => pathsOverlap(entry.key, other))) {
          ownerId ??= existing.id;
          conflicts.push(entry.file);
        }
      }
    }
    if (ownerId !== undefined && conflicts.length > 0) {
      return { ok: false, ownerId, conflicts: [...new Set(conflicts)] };
    }
    this.claims.set(input.id, {
      id: input.id,
      ...(input.chatId !== undefined ? { chatId: input.chatId } : {}),
      folder,
      folderKey,
      job: sanitizeExternalTerminalText(input.job).replace(/\s+/gu, " ").trim().slice(0, 80),
      files: [...input.files],
      keys: entries.map((e) => e.key),
    });
    return {
      ok: true,
      release: () => {
        this.claims.delete(input.id);
      },
    };
  }

  conflictFor(
    workspaceRoot: string,
    toolName: string,
    args: unknown,
  ): ActiveWritingConflict | undefined {
    if (this.claims.size === 0) return undefined;
    if (SHELL_TOOLS.has(toolName)) {
      const shell = shellArgsOf(args);
      if (shell === undefined || isStrictlyReadOnlyShellCall(shell)) return undefined;
      const effectiveCwd =
        shell.cwd !== undefined
          ? path.resolve(workspaceRoot, shell.cwd)
          : path.resolve(workspaceRoot);
      const cwdKey = normalizePathKey(effectiveCwd);
      const baseCandidates = shellPathCandidates(shell.command);
      const argvCandidates =
        shell.argv !== undefined
          ? shell.argv.filter(
              (token) =>
                token !== "" &&
                !token.startsWith("-") &&
                token !== "]" &&
                !SHELL_PREFIX_KEYWORDS.has(token) &&
                !SHELL_NOOP_KEYWORDS.has(token),
            )
          : [];
      const candidates =
        argvCandidates.length > 0 ? [...baseCandidates, ...argvCandidates] : baseCandidates;
      // 1a. Prefer exact/descendant claimed file paths first (so `cd /ws && rm src/physics.js` names `src/physics.js`).
      for (const candidate of candidates) {
        const key = resolveCandidate(effectiveCwd, candidate);
        if (key === undefined) continue;
        for (const existing of this.claims.values()) {
          if (existing.keys.some((claimed) => key === claimed || key.startsWith(`${claimed}/`))) {
            return {
              ownerId: existing.id,
              file: candidate,
              folder: existing.folder,
              viaShell: true,
            };
          }
        }
      }
      // 1b. Check parent-directory arguments that encompass claimed files.
      for (const candidate of candidates) {
        const key = resolveCandidate(effectiveCwd, candidate);
        if (key === undefined) continue;
        for (const existing of this.claims.values()) {
          if (existing.keys.some((claimed) => pathsOverlap(key, claimed))) {
            return {
              ownerId: existing.id,
              file: candidate,
              folder: existing.folder,
              viaShell: true,
            };
          }
        }
      }
      // 1c. Check any argument (including bare symlink names like `rm -rf lnk`) resolving into a claimed folder.
      for (const candidate of candidates) {
        const key = resolveCandidate(effectiveCwd, candidate);
        if (key === undefined) continue;
        for (const existing of this.claims.values()) {
          if (pathsOverlap(key, existing.folderKey)) {
            return {
              ownerId: existing.id,
              file: candidate,
              folder: existing.folder,
              viaShell: true,
            };
          }
        }
      }
      // 2. Any non-read-only shell command running inside a claimed folder could race staged swarm merges.
      for (const existing of this.claims.values()) {
        if (pathsOverlap(cwdKey, existing.folderKey)) {
          return {
            ownerId: existing.id,
            file: path.basename(existing.folder) || existing.folder,
            folder: existing.folder,
            viaShell: true,
          };
        }
      }
      return undefined;
    }

    const targets = targetPathsOfTool(toolName, args);
    if (targets.length === 0) return undefined;
    for (const raw of targets) {
      const key = resolveCandidate(workspaceRoot, raw);
      if (key === undefined) continue;
      for (const existing of this.claims.values()) {
        if (existing.keys.some((claimed) => pathsOverlap(key, claimed))) {
          return { ownerId: existing.id, file: raw, folder: existing.folder };
        }
      }
    }
    return undefined;
  }

  /** Serialize writing-swarm settlements per canonical folder so two settles never race even across symlinks. */
  async withMergeLock<T>(folder: string, work: () => Promise<T>): Promise<T> {
    const key = normalizePathKey(folder);
    const prev = this.mergeChains.get(key) ?? Promise.resolve();
    let releaseLock = (): void => {};
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const next = prev.then(() => gate);
    this.mergeChains.set(key, next);
    await prev;
    this.mergingCount += 1;
    try {
      return await work();
    } finally {
      this.mergingCount -= 1;
      releaseLock();
      if (this.mergeChains.get(key) === next) {
        this.mergeChains.delete(key);
      }
    }
  }

  isMerging(): boolean {
    return this.mergingCount > 0;
  }

  active(chatId?: string): readonly ActiveWritingClaimSnapshot[] {
    return [...this.claims.values()]
      .filter(
        (claim) => chatId === undefined || claim.chatId === undefined || claim.chatId === chatId,
      )
      .map(({ id, chatId: claimChat, folder, files, job }) => ({
        id,
        ...(claimChat !== undefined ? { chatId: claimChat } : {}),
        folder: path.basename(folder) || folder,
        files: files.slice(0, 24),
        job,
      }));
  }
}

/** Prevents the main chat turn from modifying files or running mutating shell commands in folders owned by a running beside writing swarm. */
export function writingCollisionMiddleware(
  claims: ActiveWritingClaims,
  workspaceRoot: string,
): RuntimeMiddleware {
  return {
    name: "writing-swarm-collision-guard",
    editsArguments: false,
    beforeTool(call) {
      if (besideNow() !== undefined || currentHelper() !== undefined) return undefined;
      const conflict = claims.conflictFor(workspaceRoot, call.name, call.arguments);
      if (conflict === undefined) return undefined;
      const safeFile = sanitizeExternalTerminalText(conflict.file).slice(0, 120);
      const error =
        conflict.viaShell === true
          ? `Cannot run mutating shell command touching ${safeFile}: a running agent team (${conflict.ownerId}) is currently writing files in that folder in an isolated copy. Wait for the team to finish, or stop it first, so changes do not collide.`
          : `Cannot modify ${safeFile}: a running agent team (${conflict.ownerId}) is currently writing it in an isolated copy. Wait for the team to finish, or stop it first, so changes do not collide.`;
      return {
        result: {
          id: call.id,
          name: call.name,
          ok: false,
          content: { ok: false, error },
          error,
        },
      };
    },
  };
}
