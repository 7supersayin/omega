/**
 * private-file-read.ts: a file of the open folder that can hold secrets is read by its name only after a yes of the person.
 *
 * Its rows go to the model, and from there to the company that runs it. Searches leave such files out (left-out-names.ts), and the
 * sandbox opens `.env` at the top to nobody. This is about the others: `config/.env.production`, `credentials.json`, a key. Only what
 * shows their text is meant. Writing one, copying one, and a program that takes its settings from one go on without a word.
 */
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { ownField, regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
import { UNTIL_CLOSED } from "./kept-families.js";
import {
  exists,
  holdsSecrets,
  isFolder,
  isTemplate,
  namesOfPattern,
  type OpenFolder,
  placeIn,
  realPlace,
} from "./looking-commands.js";
import { type PlainCommand, readPlainCommandLine, withoutWrapper } from "./plain-command-line.js";
import type { CardYes } from "./types.js";

/** Why a call comes to the gate, and the factor on its card. */
export const NAMES_PRIVATE_FILE = "names_private_file";

/** Placeholder returned when a shell line exceeds parser bounds and cannot be fully inspected. */
export const UNPARSED_PRIVATE_FILES = "files named by this command";

/** Whether a returned entry names a concrete file that a chat-wide yes can safely remember. */
export function isRememberablePrivateFile(place: string): boolean {
  return place !== "" && place !== UNPARSED_PRIVATE_FILES && !regExpTest(/[$`*?[\]{}]/u, place);
}

/** Closed by the sandbox itself, or no file with a secret of the person's: nothing to ask about. */
const NOT_ASKED =
  /^\.env$|^secrets\/|(?:^|\/)(?:\.git|\.omega|\.ssh)(?:\/|$)|(?:^|\/)\.env\.test(?:\.[^/]*)?$|\.pub$/iu;

/** Whether a file at this place of the open folder is read only after a yes. */
export const isAskedAbout = (place: string): boolean =>
  holdsSecrets(place) && !regExpTest(NOT_ASKED, place) && !isTemplate(path.posix.basename(place));

/** Omega's own tools that give the text of the file they name. */
const READS_PATH: ReadonlySet<string> = new Set([
  ...["file_read", "extract_pdf", "extract_spreadsheet", "view_image", "grep", "file_search"],
]);

/** The path that a call of Omega's own tools reads. */
function pathOf(tool: string, args: unknown): string | undefined {
  const isView =
    tool === "str_replace_based_edit_tool" && ownField(args as object, "command") === "view";
  if (!isView && !READS_PATH.has(tool)) return undefined;
  const given = ownField(args as object, "path");
  return typeof given === "string" && given !== "" ? given : undefined;
}

/** Whether a call has to come to the gate, checking both the given name and symlink target. */
export const readsPrivateFile = (tool: string, args: unknown, root?: string): boolean => {
  const given = pathOf(tool, args);
  if (given === undefined) return false;
  const normalized = path.posix.normalize(given.replaceAll("\\", "/")).replace(/^(?:\.\/)+/u, "");
  if (isAskedAbout(normalized)) return true;
  const base = root ?? (path.isAbsolute(given) ? undefined : process.cwd());
  const resolved = base === undefined ? given : path.resolve(base, given);
  const real = realPlace(resolved);
  if (real === undefined) return false;
  if (base !== undefined) {
    const realBase = realPlace(base) ?? path.resolve(base);
    const place = placeIn(realBase, real);
    if (place !== undefined) return isAskedAbout(place);
  }
  return isAskedAbout(path.posix.normalize(real.replaceAll("\\", "/")).replace(/^(?:\.\/)+/u, ""));
};

/** The files that a call reads and a person has to allow, by their place in the open folder. */
export function privateFilesOfCall(
  folder: OpenFolder,
  tool: string,
  args: unknown,
): readonly string[] {
  const given = pathOf(tool, args);
  return given === undefined ? [] : asked(folder, path.resolve(folder.root, given));
}

function asked(folder: OpenFolder, file: string): readonly string[] {
  if (!exists(file)) return [];
  // By the name that was given and by the file behind a link.
  return [file, realPlace(file)]
    .flatMap((one) => {
      const place = one === undefined ? undefined : placeIn(folder.root, one);
      const named = place?.split(path.sep).join("/");
      return named !== undefined && isAskedAbout(named) ? [named] : [];
    })
    .slice(0, 1);
}

/** Programs that print the text of the files they name. */
const PRINTS: ReadonlySet<string> = new Set(
  (
    "cat tac nl head tail less more bat batcat sed awk gawk mawk jq yq sort uniq cut paste column fold rev grep egrep fgrep zgrep rg " +
    "strings base64 base32 xxd od hexdump diff openssl pr expand comm look fmt shuf"
  ).split(" "),
);
/** The first word that is no option is what they look for or do, not a file. */
const FIRST_IS_NO_FILE: ReadonlySet<string> = new Set(
  "grep egrep fgrep zgrep rg sed awk gawk mawk jq yq look".split(" "),
);
/** Output redirection targets that still print to the terminal stream. */
const PRINTS_OUT = /^\/dev\/(?:stdout|stderr|tty|fd\/[12])$/u;
const IN_PLACE = /^(?:-i|--in-place)/u;
const GIVES_THE_FIRST = /^(?:-e|-f|--regexp|--file|--expression)/u;
const TAKES_PATTERN_NEXT = /^(?:-e|--regexp|--expression)$/u;
const TAKES_FILE_OPT = /^(?:-f|--file)$/u;
const FILE_OPT_EQ = /^(?:--file|--regexp-file)=(.+)$/u;
const OPENSSL_IN_NEXT = /^-(?:in|inkey|key|certfile|CAfile|cert|chain)$/u;
const OPENSSL_IN_EQ = /^--?(?:in|inkey|key|certfile|CAfile|cert|chain)=(.+)$/u;
const OPENSSL_OUT_NEXT = /^-(?:out|keyout)$/u;
const GIT_GLOBAL_TAKES_NEXT =
  /^(?:-[Cc]|--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source|exec-path))$/u;
const GIT_DIFF_METADATA_ONLY =
  /^--(?:name-only|name-status|stat|numstat|shortstat|summary|quiet|raw|check)$/u;
const NON_PRINTING_CMD =
  /^(?:cp|mv|rm|mkdir|rmdir|touch|chmod|chown|ln|ls|wc|stat|file|test|\[|echo|printf|source|\.|export|unset|true|false|pwd|cd|pushd|popd|node|bun|deno|docker|podman|npm|pnpm|yarn|git)$/u;
const GLOB_META = /[*?[]/u;
const SKIP_WALK_DIRS: ReadonlySet<string> = new Set([".git", ".omega", "node_modules"]);
const MAX_WALK_ENTRIES = 2_000;
const MAX_WALK_DEPTH = 8;
const MAX_BRACE_EXPANSIONS = 64;
const MAX_EXPANDED_TOKEN_LEN = 8_192;

interface ParsedWord {
  readonly text: string;
  readonly quoted: boolean;
  readonly pattern: boolean;
  readonly dynamic?: boolean;
  readonly dynamicAssigned?: boolean;
}

interface ParsedCommand {
  readonly words: readonly ParsedWord[];
  readonly afterPipe: boolean;
  readonly output?: string;
  readonly inputs: readonly ParsedWord[];
}

const hidesOutput = (output: string | undefined): boolean =>
  output !== undefined && !regExpTest(PRINTS_OUT, output);

/** Expand `{a,b}` brace choices up to a bounded count. */
function expandBraces(word: string, depth = 0): readonly string[] | undefined {
  if (depth > 4 || !word.includes("{") || !word.includes("}")) return [word];
  const open = word.indexOf("{");
  let level = 0;
  let close = -1;
  const parts: string[] = [];
  let partStart = open + 1;
  for (let i = open; i < word.length; i += 1) {
    const ch = word[i]!;
    if (ch === "{") level += 1;
    else if (ch === "}") {
      level -= 1;
      if (level === 0) {
        parts.push(word.slice(partStart, i));
        close = i;
        break;
      }
    } else if (ch === "," && level === 1) {
      parts.push(word.slice(partStart, i));
      partStart = i + 1;
    }
  }
  if (close < 0 || parts.length < 2) return [word];
  const prefix = word.slice(0, open);
  const suffix = word.slice(close + 1);
  const out: string[] = [];
  for (const choice of parts) {
    const expanded = expandBraces(`${prefix}${choice}${suffix}`, depth + 1);
    if (expanded === undefined) return undefined;
    for (const item of expanded) {
      out.push(item);
      if (out.length > MAX_BRACE_EXPANSIONS) return undefined;
    }
  }
  return out;
}

/** Compile one shell glob segment (`*`, `?`, `[...]`) to a RegExp, or undefined if malformed. */
function segmentMatcher(segment: string): RegExp | undefined {
  let re = "^";
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (ch === "*") {
      re += ".*";
    } else if (ch === "?") {
      re += ".";
    } else if (ch === "[") {
      let j = i + 1;
      let cls = "[";
      if (j < segment.length && (segment[j] === "!" || segment[j] === "^")) {
        cls += "^";
        j += 1;
      }
      if (j < segment.length && segment[j] === "]") {
        cls += "\\]";
        j += 1;
      }
      let closed = false;
      while (j < segment.length) {
        const c = segment[j]!;
        if (c === "]") {
          cls += "]";
          closed = true;
          break;
        }
        cls += c === "\\" ? "\\\\" : c;
        j += 1;
      }
      if (!closed) return undefined;
      re += cls;
      i = j;
    } else if (regExpTest(/[.+^${}()|\\]/u, ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += "$";
  try {
    return new RegExp(re, "su");
  } catch {
    return undefined;
  }
}

/** Bounded multi-segment glob expansion supporting `*`, `?`, `[...]`, `dir*\/f`, and `**`. */
function expandGlob(
  dir: string,
  pattern: string,
): { readonly matches: readonly string[]; readonly complete: boolean } {
  const normalized = pattern.replaceAll("\\", "/");
  const isAbs = normalized.startsWith("/");
  const base = isAbs ? path.parse(dir).root : dir;
  const segments = normalized.split("/").filter((seg) => seg !== "" && seg !== ".");
  if (segments.length === 0) return { matches: [], complete: true };
  const matches: string[] = [];
  let visited = 0;
  let complete = true;

  const walk = (currentDir: string, idx: number, depth: number): void => {
    if (!complete) return;
    if (idx >= segments.length) {
      matches.push(currentDir);
      return;
    }
    if (depth > MAX_WALK_DEPTH) {
      complete = false;
      return;
    }
    const seg = segments[idx]!;
    if (seg === "**") {
      walk(currentDir, idx + 1, depth);
      let entries: string[];
      try {
        entries = readdirSync(currentDir);
      } catch {
        return;
      }
      for (const name of entries) {
        visited += 1;
        if (visited > MAX_WALK_ENTRIES) {
          complete = false;
          return;
        }
        if (SKIP_WALK_DIRS.has(name)) continue;
        const child = path.join(currentDir, name);
        if (isFolder(child)) walk(child, idx, depth + 1);
      }
      return;
    }
    if (!regExpTest(GLOB_META, seg)) {
      const next = path.resolve(currentDir, seg);
      if (exists(next)) walk(next, idx + 1, depth + 1);
      return;
    }
    const matcher = segmentMatcher(seg);
    if (matcher === undefined) {
      complete = false;
      return;
    }
    let entries: string[];
    try {
      entries = readdirSync(currentDir);
    } catch {
      return;
    }
    const matchDot = seg.startsWith(".") || seg.startsWith("[.");
    for (const name of entries) {
      visited += 1;
      if (visited > MAX_WALK_ENTRIES) {
        complete = false;
        return;
      }
      if (!matchDot && name.startsWith(".")) continue;
      if (!regExpTest(matcher, name)) continue;
      const next = path.join(currentDir, name);
      if (idx + 1 < segments.length) {
        if (isFolder(next)) walk(next, idx + 1, depth + 1);
      } else {
        matches.push(next);
      }
    }
  };

  walk(base, 0, 0);
  return { matches, complete };
}

interface ResolvedPlaces {
  readonly files: readonly string[];
  readonly unresolved: readonly string[];
}

/** Whether an unresolved dynamic token could target a private file (not e.g. `$TMPDIR/out.log` or ambient `$LOG`). */
function dynamicTokenMayBePrivate(word: ParsedWord): boolean {
  const text = word.text;
  if (text.includes("$(") || text.includes("`")) return true;
  const stripped = regExpReplace(text, /\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)/gu, "");
  if (stripped.includes("$")) return true;
  const suffix = regExpReplace(stripped, /^\/+/, "");
  if (suffix !== "") {
    if (regExpTest(GLOB_META, suffix)) return true;
    const normalized = path.posix
      .normalize(suffix.replaceAll("\\", "/"))
      .replace(/^(?:\.\/)+/u, "");
    return isAskedAbout(normalized) || isAskedAbout(path.posix.basename(normalized));
  }
  return word.dynamicAssigned === true;
}

function resolveWordPlaces(word: ParsedWord, dir: string): ResolvedPlaces {
  if (word.dynamic === true) {
    return dynamicTokenMayBePrivate(word)
      ? { files: [], unresolved: [word.text] }
      : { files: [], unresolved: [] };
  }
  const choices = word.quoted ? [word.text] : expandBraces(word.text);
  if (choices === undefined) {
    return { files: [], unresolved: [word.text] };
  }
  const files: string[] = [];
  const unresolved: string[] = [];
  for (const choice of choices) {
    const withHome =
      !word.quoted && (choice === "~" || choice.startsWith("~/"))
        ? path.join(homedir(), choice.slice(2))
        : choice;
    if (word.pattern || (!word.quoted && regExpTest(GLOB_META, withHome))) {
      const simple = namesOfPattern(dir, withHome);
      if (simple !== undefined) {
        for (const one of simple) files.push(path.resolve(dir, one));
      } else {
        const expanded = expandGlob(dir, withHome);
        for (const one of expanded.matches) files.push(one);
        if (!expanded.complete) unresolved.push(choice);
      }
    } else {
      files.push(path.resolve(dir, withHome));
    }
  }
  return { files, unresolved };
}

/** Peel wrappers (`command`, `env`, `nice`, `timeout`, `time`, `nohup`) including options and `env -C`. */
function unwrapWords(
  words: readonly ParsedWord[],
  startDir: string,
): { readonly words: readonly ParsedWord[]; readonly dir: string } {
  let at = 0;
  let dir = startDir;
  while (at < words.length) {
    const first = words[at]!;
    if (first.quoted) break;
    const prog = path.posix.basename(first.text);
    if (prog === "command") {
      let i = at + 1;
      let isLookup = false;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (t === "-v" || t === "-V") {
          isLookup = true;
          break;
        }
        if (t === "-p") {
          i += 1;
          continue;
        }
        break;
      }
      if (isLookup) return { words: [], dir };
      if (i > at && i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "nohup") {
      let i = at + 1;
      if (words[i]?.text === "--") i += 1;
      if (i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "nice") {
      let i = at + 1;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (t === "-n" || t === "--adjustment") {
          i += 2;
          continue;
        }
        if (regExpTest(/^(?:--adjustment=|-n-?\d+$|-\d+$)/u, t)) {
          i += 1;
          continue;
        }
        break;
      }
      if (i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "timeout") {
      let i = at + 1;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (t === "-s" || t === "--signal" || t === "-k" || t === "--kill-after") {
          i += 2;
          continue;
        }
        if (t.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i < words.length && regExpTest(/^(?:\d+(?:\.\d*)?|\.\d+)[smhd]?$/u, words[i]!.text)) {
        i += 1;
      }
      if (i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "time") {
      let i = at + 1;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (t === "-f" || t === "--format" || t === "-o" || t === "--output") {
          i += 2;
          continue;
        }
        if (t.startsWith("-") || regExpTest(/^[A-Za-z_]\w*=/u, t)) {
          i += 1;
          continue;
        }
        break;
      }
      if (i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "exec") {
      let i = at + 1;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (regExpTest(/^-[cl]*a$/u, t)) {
          i += 2;
          continue;
        }
        if (regExpTest(/^-[cl]*a.+$/u, t) || regExpTest(/^-[cl]+$/u, t)) {
          i += 1;
          continue;
        }
        break;
      }
      if (i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "stdbuf") {
      let i = at + 1;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (
          t === "-i" ||
          t === "-o" ||
          t === "-e" ||
          t === "--input" ||
          t === "--output" ||
          t === "--error"
        ) {
          i += 2;
          continue;
        }
        if (t.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "setsid") {
      let i = at + 1;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (t.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "ionice") {
      let i = at + 1;
      let targetsPid = false;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (
          t === "-p" ||
          t === "--pid" ||
          t === "-P" ||
          t === "--pgid" ||
          t === "-u" ||
          t === "--uid"
        ) {
          targetsPid = true;
          i += 2;
          continue;
        }
        if (regExpTest(/^(?:-[pPu].+|--(?:pid|pgid|uid)=)/u, t)) {
          targetsPid = true;
          i += 1;
          continue;
        }
        if (t === "-c" || t === "--class" || t === "-n" || t === "--classdata") {
          i += 2;
          continue;
        }
        if (t.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (!targetsPid && i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    if (prog === "env") {
      let i = at + 1;
      while (i < words.length) {
        const t = words[i]!.text;
        if (t === "--") {
          i += 1;
          break;
        }
        if (regExpTest(/^[A-Za-z_]\w*=/u, t)) {
          i += 1;
          continue;
        }
        const chdirEq = regExpExec(/^--chdir=(.+)$/u, t);
        if (chdirEq !== null) {
          dir = path.resolve(dir, chdirEq[1]!);
          i += 1;
          continue;
        }
        if (t === "--chdir" || regExpTest(/^-[a-zA-Z0]*C$/u, t)) {
          const target = words[i + 1]?.text;
          if (target !== undefined) dir = path.resolve(dir, target);
          i += 2;
          continue;
        }
        const shortC = regExpExec(/^-[a-zA-Z0]*C(.+)$/u, t);
        if (shortC !== null) {
          dir = path.resolve(dir, shortC[1]!);
          i += 1;
          continue;
        }
        if (t === "-u" || t === "--unset" || t === "-S" || t === "--split-string" || t === "-a") {
          i += 2;
          continue;
        }
        if (t.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i < words.length) {
        at = i;
        continue;
      }
      break;
    }
    break;
  }
  return { words: words.slice(at), dir };
}

/** Check whether a parsed command prints file text (for stdin redirection, `find -exec`, and `xargs`). */
function isReadingCommand(words: readonly ParsedWord[]): boolean {
  const first = words[0];
  if (first === undefined) return false;
  const name = path.posix.basename(first.text);
  if (name === "sed") {
    return !words.slice(1).some(({ text }) => regExpTest(IN_PLACE, text));
  }
  if (PRINTS.has(name)) return true;
  if (name === "git") {
    const parsed = parseGitSubcommand(words.slice(1), ".");
    if (parsed === undefined) return false;
    return isPrintingGitSubcommand(parsed.sub, parsed.args);
  }
  return false;
}

function parseGitSubcommand(
  rest: readonly ParsedWord[],
  startDir: string,
):
  | { readonly sub: string; readonly args: readonly ParsedWord[]; readonly dir: string }
  | undefined {
  let at = 0;
  let dir = startDir;
  while (at < rest.length) {
    const t = rest[at]!.text;
    if (!t.startsWith("-")) break;
    if (t === "-C") {
      const next = rest[at + 1]?.text;
      if (next !== undefined) dir = path.resolve(dir, next);
      at += 2;
      continue;
    }
    const shortC = regExpExec(/^-C(.+)$/u, t);
    if (shortC !== null) {
      dir = path.resolve(dir, shortC[1]!);
      at += 1;
      continue;
    }
    if (t === "--work-tree") {
      const next = rest[at + 1]?.text;
      if (next !== undefined) dir = path.resolve(dir, next);
      at += 2;
      continue;
    }
    const wtEq = regExpExec(/^--work-tree=(.+)$/u, t);
    if (wtEq !== null) {
      dir = path.resolve(dir, wtEq[1]!);
      at += 1;
      continue;
    }
    if (regExpTest(GIT_GLOBAL_TAKES_NEXT, t)) {
      at += 2;
      continue;
    }
    at += 1;
  }
  const sub = rest[at]?.text;
  if (sub === undefined) return undefined;
  return { sub, args: rest.slice(at + 1), dir };
}

const GIT_PATCH_OPT =
  /^(?:-[puW]|-U\d*|--(?:patch|patch-with-stat|patch-with-raw|full-diff|function-context|unified(?:=\d*)?|cc|binary))$/u;

function gitHasPatchFlag(args: readonly ParsedWord[]): boolean {
  for (const { text } of args) {
    if (text === "--") break;
    if (regExpTest(GIT_PATCH_OPT, text)) return true;
    if (text === "-L" || text.startsWith("-L")) return true;
    if (
      text.startsWith("-") &&
      !text.startsWith("--") &&
      regExpTest(/^-[a-zA-Z0-9]*[puU][a-zA-Z0-9]*$/u, text)
    ) {
      return true;
    }
  }
  return false;
}

function isPrintingGitSubcommand(sub: string, args: readonly ParsedWord[]): boolean {
  if (sub === "show" || sub === "cat-file" || sub === "blame" || sub === "annotate") return true;
  if (sub === "log" || sub === "whatchanged" || sub === "diff-tree") return gitHasPatchFlag(args);
  if (sub === "diff") {
    const hasMetaOnly = args.some(({ text }) => regExpTest(GIT_DIFF_METADATA_ONLY, text));
    return !hasMetaOnly || gitHasPatchFlag(args);
  }
  return sub === "grep";
}

/** Git commands that print a file's text (`show`, `cat-file`, `log -p`, `blame`, `diff`, `grep`). */
function filesOfGit(rest: readonly ParsedWord[], startDir: string): ResolvedPlaces {
  const parsed = parseGitSubcommand(rest, startDir);
  if (parsed === undefined) return { files: [], unresolved: [] };
  const { sub, args, dir } = parsed;
  const files: string[] = [];
  const unresolved: string[] = [];
  const addWord = (word: ParsedWord): void => {
    const res = resolveWordPlaces(word, dir);
    for (const one of res.files) {
      if (!isFolder(one)) files.push(one);
    }
    for (const one of res.unresolved) unresolved.push(one);
  };

  if (sub === "show" || sub === "cat-file") {
    const metaOnly =
      sub === "show" &&
      args.some(({ text }) => regExpTest(GIT_DIFF_METADATA_ONLY, text)) &&
      !gitHasPatchFlag(args);
    let afterDash = false;
    for (const word of args) {
      const { text } = word;
      if (!afterDash && text === "--") {
        afterDash = true;
        continue;
      }
      if (!afterDash && text.startsWith("-")) continue;
      const at = text.indexOf(":");
      if (at >= 0 && at < text.length - 1) {
        addWord({ ...word, text: text.slice(at + 1) });
      } else if (sub === "show" && !metaOnly) {
        addWord(word);
      }
    }
    return { files, unresolved };
  }

  if (sub === "log" || sub === "whatchanged" || sub === "diff-tree") {
    if (!gitHasPatchFlag(args)) return { files: [], unresolved: [] };
    let afterDash = false;
    for (let i = 0; i < args.length; i += 1) {
      const word = args[i]!;
      const { text } = word;
      if (!afterDash && text === "--") {
        afterDash = true;
        continue;
      }
      if (!afterDash && text === "-L" && args[i + 1] !== undefined) {
        const spec = args[i + 1]!.text;
        const colon = spec.lastIndexOf(":");
        if (colon >= 0 && colon < spec.length - 1) {
          addWord({ ...args[i + 1]!, text: spec.slice(colon + 1) });
        }
        i += 1;
        continue;
      }
      if (!afterDash && text.startsWith("-L") && text.includes(":")) {
        const colon = text.lastIndexOf(":");
        if (colon < text.length - 1) addWord({ ...word, text: text.slice(colon + 1) });
        continue;
      }
      if (!afterDash && text.startsWith("-")) continue;
      addWord(word);
    }
    return { files, unresolved };
  }

  if (sub === "blame" || sub === "annotate") {
    let afterDash = false;
    for (let i = 0; i < args.length; i += 1) {
      const word = args[i]!;
      const { text } = word;
      if (!afterDash && text === "--") {
        afterDash = true;
        continue;
      }
      if (!afterDash && text === "--contents" && args[i + 1] !== undefined) {
        addWord(args[i + 1]!);
        i += 1;
        continue;
      }
      if (!afterDash && text.startsWith("--contents=")) {
        addWord({ ...word, text: text.slice("--contents=".length) });
        continue;
      }
      if (!afterDash && text.startsWith("-")) continue;
      addWord(word);
    }
    return { files, unresolved };
  }

  if (sub === "diff") {
    const metaOnly =
      args.some(({ text }) => regExpTest(GIT_DIFF_METADATA_ONLY, text)) && !gitHasPatchFlag(args);
    if (metaOnly) return { files: [], unresolved: [] };
    let afterDash = false;
    for (const word of args) {
      const { text } = word;
      if (!afterDash && text === "--") {
        afterDash = true;
        continue;
      }
      if (!afterDash && text.startsWith("-")) continue;
      addWord(word);
    }
    return { files, unresolved };
  }

  if (sub === "grep") {
    let afterDash = false;
    let sawExplicitPattern = false;
    const positional: ParsedWord[] = [];
    for (let i = 0; i < args.length; i += 1) {
      const word = args[i]!;
      const { text } = word;
      if (!afterDash && text === "--") {
        afterDash = true;
        continue;
      }
      if (!afterDash && text.startsWith("-")) {
        if (regExpTest(GIVES_THE_FIRST, text)) sawExplicitPattern = true;
        if (regExpTest(TAKES_PATTERN_NEXT, text)) {
          i += 1;
          continue;
        }
        if (regExpTest(TAKES_FILE_OPT, text) && args[i + 1] !== undefined) {
          addWord(args[i + 1]!);
          i += 1;
          continue;
        }
        const eq = regExpExec(FILE_OPT_EQ, text);
        if (eq !== null) addWord({ ...word, text: eq[1]! });
        continue;
      }
      positional.push(word);
    }
    const targetWords = sawExplicitPattern ? positional : positional.slice(1);
    for (const word of targetWords) addWord(word);
    return { files, unresolved };
  }

  return { files: [], unresolved: [] };
}

function filesOfReaderWords(words: readonly ParsedWord[], dir: string): ResolvedPlaces {
  if (words.length === 0) return { files: [], unresolved: [] };
  const [program, ...rest] = words;
  const name = path.posix.basename(program!.text);
  if (name === "git") return filesOfGit(rest, dir);
  if (!PRINTS.has(name)) return { files: [], unresolved: [] };

  const files: string[] = [];
  const unresolved: string[] = [];
  const addWord = (word: ParsedWord): void => {
    const res = resolveWordPlaces(word, dir);
    for (const one of res.files) {
      if (!isFolder(one)) files.push(one);
    }
    for (const one of res.unresolved) unresolved.push(one);
  };

  if (name === "openssl") {
    let seenSub = false;
    for (let i = 0; i < rest.length; i += 1) {
      const word = rest[i]!;
      const { text } = word;
      if (regExpTest(OPENSSL_OUT_NEXT, text)) {
        i += 1;
        continue;
      }
      if (regExpTest(OPENSSL_IN_NEXT, text) && rest[i + 1] !== undefined) {
        addWord(rest[i + 1]!);
        i += 1;
        continue;
      }
      const inEq = regExpExec(OPENSSL_IN_EQ, text);
      if (inEq !== null) {
        addWord({ ...word, text: inEq[1]! });
        continue;
      }
      if (text.startsWith("-")) continue;
      if (!seenSub) {
        seenSub = true;
        continue;
      }
      addWord(word);
    }
    return { files, unresolved };
  }

  if (name === "sed" && rest.some(({ text }) => regExpTest(IN_PLACE, text))) {
    return { files: [], unresolved: [] };
  }

  let afterDash = false;
  let isGiven = false;
  const named: ParsedWord[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const word = rest[i]!;
    const { text } = word;
    if (!afterDash && text === "--") {
      afterDash = true;
      continue;
    }
    if (!afterDash && text.startsWith("-")) {
      if (regExpTest(GIVES_THE_FIRST, text)) isGiven = true;
      if (FIRST_IS_NO_FILE.has(name) && name !== "look") {
        if (regExpTest(TAKES_PATTERN_NEXT, text)) {
          i += 1;
          continue;
        }
        if (regExpTest(TAKES_FILE_OPT, text) && rest[i + 1] !== undefined) {
          addWord(rest[i + 1]!);
          i += 1;
          continue;
        }
        const eq = regExpExec(FILE_OPT_EQ, text);
        if (eq !== null) addWord({ ...word, text: eq[1]! });
      }
      continue;
    }
    named.push(word);
  }
  const fileWords = FIRST_IS_NO_FILE.has(name) && !isGiven ? named.slice(1) : named;
  for (const word of fileWords) addWord(word);
  return { files, unresolved };
}

interface FindFilter {
  readonly kind: "name" | "path";
  readonly ignoreCase: boolean;
  readonly pattern: string;
}

interface ParsedFind {
  readonly startPaths: readonly ParsedWord[];
  readonly filters: readonly FindFilter[];
  readonly maxDepth?: number;
  readonly execClauses: readonly (readonly ParsedWord[])[];
}

const FIND_PRE_FLAG = /^-(?:[HLPEXsx]|O\d)$/u;
const FIND_PRE_TAKES = /^-[Df]$/u;
const FIND_EXEC_FLAG = /^-(?:exec|execdir|ok|okdir)$/u;

function parseFindCommand(words: readonly ParsedWord[]): ParsedFind | undefined {
  if (words.length === 0 || path.posix.basename(words[0]!.text) !== "find") return undefined;
  const startPaths: ParsedWord[] = [];
  let at = 1;
  while (at < words.length) {
    const t = words[at]!.text;
    if (regExpTest(FIND_PRE_FLAG, t)) {
      at += 1;
    } else if (regExpTest(FIND_PRE_TAKES, t)) {
      if (t === "-f" && words[at + 1] !== undefined) startPaths.push(words[at + 1]!);
      at += 2;
    } else {
      break;
    }
  }
  while (at < words.length && !regExpTest(/^(?:-.|[(!]$)/u, words[at]!.text)) {
    startPaths.push(words[at]!);
    at += 1;
  }
  if (startPaths.length === 0) {
    startPaths.push({ text: ".", quoted: false, pattern: false });
  }
  const filters: FindFilter[] = [];
  let maxDepth: number | undefined;
  const execClauses: (readonly ParsedWord[])[] = [];
  for (let i = at; i < words.length; i += 1) {
    const t = words[i]!.text;
    if (t === "-maxdepth" && words[i + 1] !== undefined) {
      const n = Number(words[i + 1]!.text);
      if (Number.isInteger(n) && n >= 0) maxDepth = n;
      i += 1;
    } else if (
      (t === "-name" ||
        t === "-iname" ||
        t === "-path" ||
        t === "-ipath" ||
        t === "-wholename" ||
        t === "-iwholename") &&
      words[i + 1] !== undefined
    ) {
      filters.push({
        kind: t.includes("name") && !t.includes("whole") ? "name" : "path",
        ignoreCase: t.startsWith("-i"),
        pattern: words[i + 1]!.text,
      });
      i += 1;
    } else if (regExpTest(FIND_EXEC_FLAG, t)) {
      const start = i + 1;
      let end = start;
      while (end < words.length && words[end]!.text !== ";" && words[end]!.text !== "+") {
        end += 1;
      }
      execClauses.push(words.slice(start, end));
      i = end;
    }
  }
  return {
    startPaths,
    filters,
    ...(maxDepth === undefined ? {} : { maxDepth }),
    execClauses,
  };
}

function globMatchesText(pattern: string, value: string, ignoreCase: boolean): boolean {
  let re = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else if (ch === "[") {
      let j = i + 1;
      let cls = "[";
      if (j < pattern.length && (pattern[j] === "!" || pattern[j] === "^")) {
        cls += "^";
        j += 1;
      }
      let closed = false;
      while (j < pattern.length) {
        if (pattern[j] === "]") {
          cls += "]";
          closed = true;
          break;
        }
        cls += pattern[j] === "\\" ? "\\\\" : pattern[j]!;
        j += 1;
      }
      if (!closed) return true;
      re += cls;
      i = j;
    } else if (regExpTest(/[.+^${}()|\\]/u, ch)) re += `\\${ch}`;
    else re += ch;
  }
  re += "$";
  try {
    return regExpTest(new RegExp(re, ignoreCase ? "isu" : "su"), value);
  } catch {
    return true;
  }
}

function matchesFindFilters(
  filePath: string,
  relFromStart: string,
  filters: readonly FindFilter[],
): boolean {
  if (filters.length === 0) return true;
  const base = path.basename(filePath);
  return filters.some((f) =>
    f.kind === "name"
      ? globMatchesText(f.pattern, base, f.ignoreCase)
      : globMatchesText(f.pattern, relFromStart, f.ignoreCase) ||
        globMatchesText(f.pattern, filePath, f.ignoreCase),
  );
}

function privateFilesUnderFind(
  folder: OpenFolder,
  dir: string,
  parsed: ParsedFind,
  isSearchTool: boolean,
): readonly string[] {
  const found = new Set<string>();
  let visited = 0;
  const maxDepth = parsed.maxDepth ?? MAX_WALK_DEPTH;
  const hasExplicitFilter = parsed.filters.length > 0;

  for (const startWord of parsed.startPaths) {
    const resolved = resolveWordPlaces(startWord, dir);
    for (const one of resolved.unresolved) found.add(one);
    for (const target of resolved.files) {
      if (!isFolder(target)) {
        for (const priv of asked(folder, target)) found.add(priv);
        continue;
      }
      const relTarget = placeIn(folder.root, realPlace(target) ?? target);
      const isRootSearch =
        isSearchTool && !hasExplicitFilter && (relTarget === "." || relTarget === undefined);
      if (isRootSearch) continue;

      const walk = (current: string, relPrefix: string, depth: number): void => {
        if (depth > maxDepth || visited > MAX_WALK_ENTRIES) return;
        let entries: string[];
        try {
          entries = readdirSync(current);
        } catch {
          return;
        }
        for (const name of entries) {
          visited += 1;
          if (visited > MAX_WALK_ENTRIES) return;
          if (SKIP_WALK_DIRS.has(name)) continue;
          const child = path.join(current, name);
          const childRel = relPrefix === "" ? name : `${relPrefix}/${name}`;
          if (isFolder(child)) {
            if (depth + 1 <= maxDepth) walk(child, childRel, depth + 1);
          } else if (matchesFindFilters(child, childRel, parsed.filters)) {
            for (const priv of asked(folder, child)) found.add(priv);
          }
        }
      };
      walk(target, startWord.text === "." ? "." : startWord.text.replace(/\/+$/u, ""), 0);
    }
  }
  return [...found];
}

const XARGS_TAKES_NEXT =
  /^-(?:[nPLIJdsEa]|-max-args|-max-procs|-max-lines|-replace|-delimiter|-eof|-arg-file)$/u;
const XARGS_ARG_FILE_EQ = /^--arg-file=(.+)$/u;
const PIPE_PASSTHROUGH = /^(?:sort|uniq|head|tail|tr|cut|sed|awk|grep|egrep|fgrep|tee)$/u;
const SEARCH_READERS: ReadonlySet<string> = new Set(["grep", "egrep", "fgrep", "zgrep", "rg"]);

function parseXargsTarget(
  words: readonly ParsedWord[],
  dir: string,
): {
  readonly target: readonly ParsedWord[];
  readonly targetDir: string;
  readonly argFile?: ParsedWord;
  readonly replaceStr?: string;
} {
  let at = 1;
  let argFile: ParsedWord | undefined;
  let replaceStr: string | undefined;
  while (at < words.length) {
    const t = words[at]!.text;
    if (t === "--") {
      at += 1;
      break;
    }
    if (!t.startsWith("-")) break;
    if ((t === "-a" || t === "--arg-file") && words[at + 1] !== undefined) {
      argFile = words[at + 1]!;
      at += 2;
      continue;
    }
    const argFileEq = regExpExec(XARGS_ARG_FILE_EQ, t);
    if (argFileEq !== null) {
      argFile = { ...words[at]!, text: argFileEq[1]! };
      at += 1;
      continue;
    }
    if ((t === "-I" || t === "-J" || t === "--replace") && words[at + 1] !== undefined) {
      replaceStr = words[at + 1]!.text;
      at += 2;
      continue;
    }
    if (t.startsWith("-I") && t.length > 2) {
      replaceStr = t.slice(2);
      at += 1;
      continue;
    }
    if (regExpTest(XARGS_TAKES_NEXT, t)) {
      at += 2;
      continue;
    }
    at += 1;
  }
  const unwrapped = unwrapWords(words.slice(at), dir);
  return {
    target: unwrapped.words,
    targetDir: unwrapped.dir,
    ...(argFile === undefined ? {} : { argFile }),
    ...(replaceStr === undefined ? {} : { replaceStr }),
  };
}

function collectProducerPaths(
  folder: OpenFolder,
  commands: readonly ParsedCommand[],
  dirs: readonly (string | undefined)[],
  xargsIndex: number,
  isSearchTool: boolean,
): readonly string[] {
  const found = new Set<string>();
  for (let i = xargsIndex - 1; i >= 0; i -= 1) {
    const prev = commands[i]!;
    const prevDir = dirs[i];
    if (prevDir !== undefined) {
      const { words: prevWords, dir: effDir } = unwrapWords(prev.words, prevDir);
      const prog = prevWords[0] === undefined ? "" : path.posix.basename(prevWords[0].text);
      if (prog === "find") {
        const parsedFind = parseFindCommand(prevWords);
        if (parsedFind !== undefined) {
          for (const one of privateFilesUnderFind(folder, effDir, parsedFind, isSearchTool)) {
            found.add(one);
          }
        }
        break;
      }
      if (
        prog === "echo" ||
        prog === "printf" ||
        prog === "ls" ||
        prog === "realpath" ||
        prog === "readlink"
      ) {
        const startIdx = prog === "printf" ? 2 : 1;
        for (const word of prevWords.slice(startIdx)) {
          if (word.text.startsWith("-")) continue;
          const res = resolveWordPlaces(word, effDir);
          for (const f of res.files) {
            if (!isFolder(f)) {
              for (const priv of asked(folder, f)) found.add(priv);
            }
          }
          for (const u of res.unresolved) found.add(u);
        }
        break;
      }
      if (!regExpTest(PIPE_PASSTHROUGH, prog)) break;
    }
    if (!prev.afterPipe) break;
  }
  return [...found];
}

const NESTED_SHELL = /^(?:ba|z|da|k)?sh$/u;

function evaluateCommandList(
  folder: OpenFolder,
  commands: readonly ParsedCommand[],
  startDir: string | undefined,
  depth = 0,
): readonly string[] {
  const addUnresolved = (found: Set<string>, token: string, cwd: string): void => {
    const named = privateFilesMentionedInLine(folder, token, cwd);
    if (named.length > 0) {
      for (const one of named) found.add(one);
    } else {
      found.add(token);
    }
  };
  let dir = startDir;
  const dirs: (string | undefined)[] = [];
  const found = new Set<string>();

  for (let i = 0; i < commands.length; i += 1) {
    const command = commands[i]!;
    dirs.push(dir);
    if (dir === undefined) continue;
    const { words, dir: cmdDir } = unwrapWords(command.words, dir);
    if (words.length === 0) continue;
    const prog = path.posix.basename(words[0]!.text);

    if (prog === "cd" || prog === "pushd") {
      const target = words.slice(1).find(({ text }) => !text.startsWith("-"));
      if (target !== undefined) {
        const next =
          target.text === "~" || target.text.startsWith("~/")
            ? path.join(homedir(), target.text.slice(2))
            : target.text;
        dir = realPlace(path.resolve(dir, next));
      }
      continue;
    }

    if (hidesOutput(command.output)) continue;

    if (depth < 3 && regExpTest(NESTED_SHELL, prog)) {
      const cIdx = words.findIndex((w, idx) => idx > 0 && regExpTest(/^-[a-z]*c$/u, w.text));
      const script = cIdx > 0 ? words[cIdx + 1]?.text : undefined;
      if (script !== undefined) {
        for (const priv of privateFilesOfLineAt(folder, script, cmdDir, depth + 1)) found.add(priv);
        continue;
      }
    }

    if (command.inputs.length > 0 && (isReadingCommand(words) || prog === "xargs")) {
      for (const inp of command.inputs) {
        const res = resolveWordPlaces(inp, cmdDir);
        for (const f of res.files) {
          for (const priv of asked(folder, f)) found.add(priv);
        }
        for (const u of res.unresolved) addUnresolved(found, u, cmdDir);
      }
    }

    if (prog === "find") {
      const parsedFind = parseFindCommand(words);
      if (parsedFind !== undefined) {
        for (const clause of parsedFind.execClauses) {
          const { words: subWords, dir: subDir } = unwrapWords(clause, cmdDir);
          if (!isReadingCommand(subWords)) continue;
          const subProg = path.posix.basename(subWords[0]!.text);
          const literalSubWords = subWords.filter(({ text }) => !text.includes("{}"));
          const subRes = filesOfReaderWords(literalSubWords, subDir);
          for (const f of subRes.files) {
            for (const priv of asked(folder, f)) found.add(priv);
          }
          for (const u of subRes.unresolved) addUnresolved(found, u, subDir);
          for (const priv of privateFilesUnderFind(
            folder,
            cmdDir,
            parsedFind,
            SEARCH_READERS.has(subProg),
          )) {
            found.add(priv);
          }
        }
      }
      continue;
    }

    if (prog === "xargs") {
      const parsed = parseXargsTarget(words, cmdDir);
      if (isReadingCommand(parsed.target)) {
        const targetProg = path.posix.basename(parsed.target[0]!.text);
        const filteredTarget =
          parsed.replaceStr === undefined
            ? parsed.target
            : parsed.target.filter(({ text }) => !text.includes(parsed.replaceStr!));
        const res = filesOfReaderWords(filteredTarget, parsed.targetDir);
        for (const f of res.files) {
          for (const priv of asked(folder, f)) found.add(priv);
        }
        for (const u of res.unresolved) addUnresolved(found, u, cmdDir);
        if (parsed.argFile !== undefined) {
          const afRes = resolveWordPlaces(parsed.argFile, cmdDir);
          for (const f of afRes.files) {
            for (const priv of asked(folder, f)) found.add(priv);
          }
          for (const u of afRes.unresolved) addUnresolved(found, u, cmdDir);
        }
        if (command.afterPipe) {
          for (const priv of collectProducerPaths(
            folder,
            commands,
            dirs,
            i,
            SEARCH_READERS.has(targetProg),
          )) {
            found.add(priv);
          }
        }
      }
      continue;
    }

    const res = filesOfReaderWords(words, cmdDir);
    for (const f of res.files) {
      for (const priv of asked(folder, f)) found.add(priv);
    }
    for (const u of res.unresolved) addUnresolved(found, u, cmdDir);
  }
  return [...found];
}

/** Expand tracked `$VAR` / `${VAR}` / `$PWD` references in a token; flags when an unknown variable remains. */
function expandTrackedVars(
  raw: string,
  vars: ReadonlyMap<string, readonly string[]>,
  dynamicVars: ReadonlySet<string>,
  cwd: string,
): {
  readonly values: readonly string[];
  readonly unresolved: boolean;
  readonly dynamicAssigned: boolean;
} {
  if (!raw.includes("$")) return { values: [raw], unresolved: false, dynamicAssigned: false };
  if (raw.includes("$(") || raw.includes("`"))
    return { values: [raw], unresolved: true, dynamicAssigned: true };
  let results = [""];
  let unresolved = false;
  let dynamicAssigned = false;
  let last = 0;
  const matches = [...raw.matchAll(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/gu)];
  if (matches.length === 0) return { values: [raw], unresolved: true, dynamicAssigned: false };
  for (const m of matches) {
    const idx = m.index ?? 0;
    const literal = raw.slice(last, idx);
    if (literal.includes("$")) unresolved = true;
    const name = m[1] ?? m[2]!;
    let vals: readonly string[] | undefined;
    if (name === "PWD") vals = [cwd];
    else if (name === "HOME") vals = [homedir()];
    else vals = vars.get(name);
    if (vals === undefined || vals.length === 0) {
      unresolved = true;
      if (dynamicVars.has(name)) dynamicAssigned = true;
      vals = [m[0]];
    }
    const next: string[] = [];
    for (const prefix of results) {
      for (const v of vals) {
        if (prefix.length + literal.length + v.length > MAX_EXPANDED_TOKEN_LEN)
          return { values: [raw], unresolved: true, dynamicAssigned: true };
        next.push(`${prefix}${literal}${v}`);
        if (next.length > MAX_BRACE_EXPANSIONS)
          return { values: [raw], unresolved: true, dynamicAssigned: true };
      }
    }
    results = next;
    last = idx + m[0].length;
  }
  const tail = raw.slice(last);
  if (tail.includes("$")) unresolved = true;
  if (results.some((r) => r.length + tail.length > MAX_EXPANDED_TOKEN_LEN))
    return { values: [raw], unresolved: true, dynamicAssigned: true };
  return { values: results.map((r) => `${r}${tail}`), unresolved, dynamicAssigned };
}

interface RawFallbackToken {
  readonly text: string;
  readonly quoted: boolean;
  readonly singleQuoted: boolean;
  readonly kind: "word" | "sep" | "pipe" | "in" | "out";
}

function lexFallbackLine(line: string): {
  readonly tokens: readonly RawFallbackToken[];
  readonly unclosed: boolean;
  readonly truncated: boolean;
} {
  const tokens: RawFallbackToken[] = [];
  if (line.length > 100_000) return { tokens, unclosed: true, truncated: true };
  let i = 0;
  let unclosed = false;
  const n = line.length;

  while (i < n && tokens.length < 10_000) {
    const startI = i;
    const ch = line[i]!;
    if (ch === "\n" || ch === ";" || ch === "(" || ch === ")") {
      tokens.push({ text: ch, quoted: false, singleQuoted: false, kind: "sep" });
      i += 1;
      continue;
    }
    if (regExpTest(/\s/u, ch)) {
      i += 1;
      continue;
    }
    if (ch === "#") {
      while (i < n && line[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "&") {
      if (line[i + 1] === "&") {
        tokens.push({ text: "&&", quoted: false, singleQuoted: false, kind: "sep" });
        i += 2;
      } else if (line[i + 1] === ">") {
        i += line[i + 2] === ">" ? 3 : 2;
        tokens.push({ text: ">", quoted: false, singleQuoted: false, kind: "out" });
      } else {
        tokens.push({ text: "&", quoted: false, singleQuoted: false, kind: "sep" });
        i += 1;
      }
      continue;
    }
    if (ch === "|") {
      if (line[i + 1] === "|") {
        tokens.push({ text: "||", quoted: false, singleQuoted: false, kind: "sep" });
        i += 2;
      } else {
        tokens.push({ text: "|", quoted: false, singleQuoted: false, kind: "pipe" });
        i += 1;
      }
      continue;
    }
    if (ch === "<") {
      if (line[i + 1] === "&") {
        i += 2;
        while (i < n && !regExpTest(/[\s;|&()<>]/u, line[i]!)) i += 1;
        continue;
      }
      if (line[i + 1] === "<") {
        i += line[i + 2] === "<" ? 3 : 2;
        tokens.push({ text: "<", quoted: false, singleQuoted: false, kind: "in" });
      } else {
        tokens.push({ text: "<", quoted: false, singleQuoted: false, kind: "in" });
        i += 1;
      }
      continue;
    }
    if (ch === ">") {
      if (line[i + 1] === "&") {
        i += 2;
        while (i < n && !regExpTest(/[\s;|&()<>]/u, line[i]!)) i += 1;
        continue;
      }
      i += line[i + 1] === ">" ? 2 : 1;
      tokens.push({ text: ">", quoted: false, singleQuoted: false, kind: "out" });
      continue;
    }
    if (
      (ch === "0" || ch === "1" || ch === "2") &&
      (line[i + 1] === "<" || line[i + 1] === ">") &&
      (i === 0 || regExpTest(/[\s;|&()]/u, line[i - 1]!))
    ) {
      if (line[i + 2] === "&") {
        i += 3;
        while (i < n && !regExpTest(/[\s;|&()<>]/u, line[i]!)) i += 1;
        continue;
      }
      if (ch === "2" && line[i + 1] === ">") {
        i += line[i + 2] === ">" ? 3 : 2;
        while (i < n && (line[i] === " " || line[i] === "\t")) i += 1;
        while (i < n && !regExpTest(/[\s;|&()<>]/u, line[i]!)) i += 1;
        continue;
      }
      const isIn = line[i + 1] === "<";
      i += line[i + 2] === line[i + 1] ? 3 : 2;
      tokens.push({
        text: isIn ? "<" : ">",
        quoted: false,
        singleQuoted: false,
        kind: isIn ? "in" : "out",
      });
      continue;
    }

    let text = "";
    let quoted = false;
    let singleQuoted = true;
    while (i < n) {
      const c = line[i]!;
      if (regExpTest(/[\s;|&()<>]/u, c)) break;
      if (c === "\x27") {
        quoted = true;
        i += 1;
        let closed = false;
        while (i < n) {
          if (line[i] === "\x27") {
            i += 1;
            closed = true;
            break;
          }
          text += line[i]!;
          i += 1;
        }
        if (!closed) unclosed = true;
        continue;
      }
      if (c === '"') {
        quoted = true;
        singleQuoted = false;
        i += 1;
        let closed = false;
        while (i < n) {
          if (line[i] === '"') {
            i += 1;
            closed = true;
            break;
          }
          if (line[i] === "\\" && i + 1 < n) {
            i += 1;
            text += line[i]!;
            i += 1;
            continue;
          }
          text += line[i]!;
          i += 1;
        }
        if (!closed) unclosed = true;
        continue;
      }
      singleQuoted = false;
      if (c === "\\" && i + 1 < n) {
        i += 1;
        text += line[i]!;
        i += 1;
        continue;
      }
      if (c === "$" && line[i + 1] === "(") {
        let depth = 1;
        text += "$(";
        i += 2;
        while (i < n && depth > 0) {
          if (line[i] === "(") depth += 1;
          else if (line[i] === ")") depth -= 1;
          text += line[i]!;
          i += 1;
        }
        if (depth > 0) unclosed = true;
        continue;
      }
      text += c;
      i += 1;
    }
    if (i === startI) {
      i += 1;
      continue;
    }
    tokens.push({ text, quoted, singleQuoted, kind: "word" });
  }
  const truncated = i < n;
  if (truncated) unclosed = true;
  return { tokens, unclosed, truncated };
}

function readTargetVars(words: readonly ParsedWord[]): readonly string[] {
  const names: string[] = [];
  let afterDash = false;
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i]!;
    const t = word.text;
    if (!afterDash && t === "--") {
      afterDash = true;
      continue;
    }
    if (!afterDash && t.startsWith("-") && t.length > 1) {
      if (!word.quoted && regExpTest(/^-[a-zA-Z]*[adinNptu]$/u, t)) {
        i += 1;
      }
      continue;
    }
    if (regExpTest(/^[A-Za-z_]\w*$/u, t)) {
      names.push(t);
    }
  }
  return names.length > 0 ? names : ["REPLY"];
}

/** Fallback analyzer for shell lines that `readPlainCommandLine` does not parse (stdin `<`, `{a,b}`, `$VAR`, subshells, escapes). */
function privateFilesOfUnparsedLine(
  folder: OpenFolder,
  line: string,
  startDir: string | undefined,
  depth = 0,
): readonly string[] {
  const { tokens, unclosed, truncated } = lexFallbackLine(line);
  const vars = new Map<string, readonly string[]>();
  const dynamicVars = new Set<string>();
  const parsedCommands: ParsedCommand[] = [];
  const parsedDirs: (string | undefined)[] = [];
  let curWords: ParsedWord[] = [];
  let curInputs: ParsedWord[] = [];
  let curOutput: string | undefined;
  let afterPipe = false;
  let pendingRedir: "in" | "out" | undefined;
  let currentCwd = startDir ?? folder.root;
  let sawUnresolvedInLine = unclosed;

  const pushToken = (tok: RawFallbackToken): void => {
    const expanded = tok.singleQuoted
      ? { values: [tok.text], unresolved: false, dynamicAssigned: false }
      : expandTrackedVars(tok.text, vars, dynamicVars, currentCwd);
    if (expanded.unresolved) sawUnresolvedInLine = true;
    if (pendingRedir === "in") {
      pendingRedir = undefined;
      for (const val of expanded.values) {
        curInputs.push({
          text: val,
          quoted: tok.quoted,
          pattern: !tok.quoted && regExpTest(GLOB_META, val),
          ...(expanded.unresolved ? { dynamic: true } : {}),
          ...(expanded.dynamicAssigned ? { dynamicAssigned: true } : {}),
        });
      }
      return;
    }
    if (pendingRedir === "out") {
      pendingRedir = undefined;
      curOutput = expanded.values[0];
      return;
    }
    for (const val of expanded.values) {
      curWords.push({
        text: val,
        quoted: tok.quoted,
        pattern: !tok.quoted && regExpTest(GLOB_META, val),
        ...(expanded.unresolved ? { dynamic: true } : {}),
        ...(expanded.dynamicAssigned ? { dynamicAssigned: true } : {}),
      });
    }
  };

  const flushCommand = (nextAfterPipe: boolean): void => {
    pendingRedir = undefined;
    if (curWords.length > 0 || curInputs.length > 0) {
      if (curWords.length >= 4 && curWords[0]!.text === "for" && curWords[2]!.text === "in") {
        const varName = curWords[1]!.text;
        const vals: string[] = [];
        for (const item of curWords.slice(3)) {
          const res = resolveWordPlaces(item, currentCwd);
          if (res.files.length > 0 && item.pattern) {
            for (const f of res.files) vals.push(f);
          } else {
            vals.push(item.text);
          }
        }
        if (curWords.slice(3).some((item) => item.dynamic === true)) {
          vars.delete(varName);
          dynamicVars.add(varName);
        } else {
          dynamicVars.delete(varName);
          vars.set(varName, vals);
        }
      } else if (
        curWords.length === 1 &&
        curInputs.length === 0 &&
        regExpTest(/^[A-Za-z_]\w*=/u, curWords[0]!.text)
      ) {
        const eq = curWords[0]!.text.indexOf("=");
        const name = curWords[0]!.text.slice(0, eq);
        const val = curWords[0]!.text.slice(eq + 1);
        if (curWords[0]!.dynamic === true) {
          vars.delete(name);
          dynamicVars.add(name);
        } else {
          dynamicVars.delete(name);
          vars.set(name, expandBraces(val) ?? [val]);
        }
      } else if (curWords[0]?.text === "export" && curWords.length >= 2) {
        for (const w of curWords.slice(1)) {
          const assign = regExpExec(/^([A-Za-z_]\w*)=(.*)$/su, w.text);
          if (assign !== null) {
            if (w.dynamic === true) {
              vars.delete(assign[1]!);
              dynamicVars.add(assign[1]!);
            } else {
              dynamicVars.delete(assign[1]!);
              vars.set(assign[1]!, expandBraces(assign[2]!) ?? [assign[2]!]);
            }
          }
        }
      } else {
        let start = 0;
        while (
          start < curWords.length &&
          regExpTest(/^(?:do|then|else|elif|if|while|until|!)$/u, curWords[start]!.text)
        ) {
          start += 1;
        }
        while (
          start < curWords.length &&
          !curWords[start]!.quoted &&
          regExpTest(/^[A-Za-z_]\w*=/u, curWords[start]!.text)
        ) {
          start += 1;
        }
        const trimmed = curWords.slice(start);
        const commandDir = startDir === undefined ? undefined : currentCwd;
        if (
          trimmed.length > 0 &&
          !trimmed[0]!.quoted &&
          path.posix.basename(trimmed[0]!.text) === "read" &&
          afterPipe
        ) {
          const produced = collectProducerPaths(
            folder,
            parsedCommands,
            parsedDirs,
            parsedCommands.length,
            false,
          );
          const concrete = produced
            .filter(isRememberablePrivateFile)
            .map((one) => path.resolve(folder.root, one));
          const hasUnresolved = produced.some((one) => !isRememberablePrivateFile(one));
          for (const varName of readTargetVars(trimmed)) {
            if (hasUnresolved) {
              vars.delete(varName);
              dynamicVars.add(varName);
            } else if (concrete.length > 0) {
              dynamicVars.delete(varName);
              vars.set(varName, concrete);
            } else {
              vars.delete(varName);
              dynamicVars.delete(varName);
            }
          }
        }
        if (trimmed.length > 0 && (trimmed[0]!.text === "cd" || trimmed[0]!.text === "pushd")) {
          const target = trimmed.slice(1).find(({ text }) => !text.startsWith("-"));
          if (target !== undefined && target.dynamic !== true) {
            currentCwd = realPlace(path.resolve(currentCwd, target.text)) ?? currentCwd;
          }
        }
        if (trimmed.length > 0) {
          parsedDirs.push(commandDir);
          parsedCommands.push({
            words: trimmed,
            afterPipe,
            ...(curOutput === undefined ? {} : { output: curOutput }),
            inputs: curInputs,
          });
        }
      }
    }
    curWords = [];
    curInputs = [];
    curOutput = undefined;
    afterPipe = nextAfterPipe;
  };

  for (const tok of tokens) {
    if (tok.kind === "sep") {
      flushCommand(false);
    } else if (tok.kind === "pipe") {
      flushCommand(true);
    } else if (tok.kind === "in") {
      pendingRedir = "in";
    } else if (tok.kind === "out") {
      pendingRedir = "out";
    } else {
      pushToken(tok);
    }
  }
  flushCommand(false);

  const found = new Set<string>(evaluateCommandList(folder, parsedCommands, startDir, depth));
  if (found.size > 0) return [...found];

  const allNonPrinting =
    !sawUnresolvedInLine &&
    parsedCommands.length > 0 &&
    parsedCommands.every((cmd) => {
      const { words } = unwrapWords(cmd.words, startDir ?? folder.root);
      if (words.length === 0) return true;
      if (hidesOutput(cmd.output)) return true;
      const prog = path.posix.basename(words[0]!.text);
      if (prog === "git" || prog === "sed") return !isReadingCommand(words);
      return regExpTest(NON_PRINTING_CMD, prog);
    });
  if (allNonPrinting) return [];

  const mentioned = privateFilesMentionedInLine(folder, line, startDir ?? folder.root);
  if (mentioned.length > 0) return mentioned;
  return truncated ? [UNPARSED_PRIVATE_FILES] : [];
}

/** Extract any existing private file of `folder` literally named anywhere in an unparseable shell line. */
function privateFilesMentionedInLine(
  folder: OpenFolder,
  line: string,
  dir: string,
): readonly string[] {
  const found = new Set<string>();
  const rawParts = line.split(/[\s;|&()<>'"`,{}]+/u);
  for (const part of rawParts) {
    if (part === "") continue;
    const unescaped = regExpReplace(part, /\\(.)/gu, "$1");
    const candidates = [unescaped];
    const eq = unescaped.indexOf("=");
    if (eq >= 0 && eq < unescaped.length - 1) candidates.push(unescaped.slice(eq + 1));
    const colon = unescaped.indexOf(":");
    if (colon >= 0 && colon < unescaped.length - 1) candidates.push(unescaped.slice(colon + 1));
    for (const candidate of candidates) {
      if (candidate === "" || candidate.startsWith("-")) continue;
      for (const base of [dir, folder.root]) {
        for (const priv of asked(folder, path.resolve(base, candidate))) found.add(priv);
      }
    }
  }
  return [...found];
}

function toParsedCommands(plainCommands: readonly PlainCommand[]): readonly ParsedCommand[] {
  return plainCommands.map((cmd) => {
    const unwrapped = withoutWrapper(cmd);
    return {
      words: unwrapped.words.map((w) => ({
        text: w.text,
        quoted: w.quoted,
        pattern: w.pattern,
      })),
      afterPipe: unwrapped.afterPipe,
      ...(unwrapped.output === undefined ? {} : { output: unwrapped.output.text }),
      inputs: [],
    };
  });
}

function privateFilesOfLineAt(
  folder: OpenFolder,
  line: string,
  startDir: string | undefined,
  depth: number,
): readonly string[] {
  const plain = readPlainCommandLine(line);
  if (plain === undefined) {
    return privateFilesOfUnparsedLine(folder, line, startDir, depth);
  }
  return evaluateCommandList(folder, toParsedCommands(plain), startDir, depth);
}

/** The files whose text a line prints and a person has to allow. */
export function privateFilesOfLine(folder: OpenFolder, line: string, cwd = "."): readonly string[] {
  return privateFilesOfLineAt(folder, line, realPlace(path.resolve(folder.root, cwd)), 0);
}

let oncePrivateFileKeySeq = 0;

/** What the yes for the chat is kept by: the file, so that another way to read it does not ask again. */
export const privateFileKey = (place: string): string =>
  isRememberablePrivateFile(place)
    ? `reads private file ${place}`
    : `once private file ${++oncePrivateFileKeySeq}:${place}`;

/** What the card says. */
export function privateFileCard(files: readonly string[]): CardYes {
  const [first] = files;
  const names = files.length === 1 ? first! : `${first!} and ${files.length - 1} more`;
  if (files.length === 0 || !files.every(isRememberablePrivateFile)) {
    return {
      always: `${names} can hold secrets`,
      note: "What stands in it goes to the model.",
    };
  }
  return {
    because: `${names} can hold secrets`,
    again: `don't ask again about ${files.length === 1 ? "this file" : "these files"} ${UNTIL_CLOSED}`,
    brief: files.length === 1 ? "this file" : "these files",
    note: "What stands in it goes to the model.",
  };
}
