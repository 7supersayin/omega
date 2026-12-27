/**
 * Fast, pure, read-only static integration audit for files produced by a parallel writing team.
 *
 * Parallel agents write modules independently without calling commands or messaging each other.
 * Running this lightweight (<5 ms, zero-subprocess) audit right after files settle surfaces the
 * most common multi-agent integration bugs immediately in the tool result:
 *  - empty files
 *  - unbalanced delimiters or unterminated block comments
 *  - missing relative import targets (`./foo.js` does not exist)
 *  - mismatched named or default imports against actual sibling exports
 *  - unresolved bare module specifiers (e.g. `import * as THREE from "three"` with no
 *    `package.json` dependency, `node_modules` package, or HTML `importmap`)
 *  - missing local `<script src>` / `<link href>` assets in HTML
 *  - classic `<script src="...">` loading an ES module that uses static `import`/`export`
 *  - unwired `index.html` that still only runs a legacy script while new modules sit disconnected
 */
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { ownField } from "../own-fields.js";

export type IntegrationIssueKind =
  | "empty-file"
  | "syntax-balance"
  | "missing-import"
  | "missing-export"
  | "bare-specifier"
  | "missing-asset"
  | "html-script-mismatch"
  | "unwired-entry";

export interface IntegrationIssue {
  readonly kind: IntegrationIssueKind;
  readonly file: string;
  readonly detail: string;
}

const MAX_AUDITED_FILES = 120;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_ISSUES = 30;

const CODE_EXT = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/iu;
const JS_MODULE_EXT = /\.(?:mjs|js|jsx)$/iu;
const TS_EXT = /\.(?:[cm]?ts|tsx)$/iu;
const HTML_EXT = /\.html?$/iu;

const NODE_BUILTINS = new Set<string>(
  builtinModules.flatMap((name) => [
    name,
    name.startsWith("node:") ? name.slice(5) : `node:${name}`,
  ]),
);

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "yield",
  "await",
  "else",
  "do",
  "new",
  "instanceof",
]);

interface ScanResult {
  readonly masked: string;
  readonly strings: readonly string[];
  readonly hasStaticEsmSyntax: boolean;
  readonly balanceError?: string;
}

interface ParsedImport {
  readonly specifier: string;
  readonly defaultImport: boolean;
  readonly namedImports: readonly string[];
  readonly isTypeOnly: boolean;
}

interface ParsedExports {
  readonly names: ReadonlySet<string>;
  readonly hasDefault: boolean;
  readonly hasStarReExport: boolean;
  readonly isCommonJs: boolean;
}

interface HtmlScriptRef {
  readonly src: string;
  readonly isModule: boolean;
}

interface ParsedHtml {
  readonly scripts: readonly HtmlScriptRef[];
  readonly stylesheets: readonly string[];
  readonly importMapKeys: readonly string[];
  readonly inlineModuleImports: readonly ParsedImport[];
}

function normalizePosix(file: string): string {
  return file.replace(/\\/gu, "/").replace(/^\.\//u, "");
}

function safeReadInside(realFolder: string, relPosix: string): string | undefined {
  const full = path.resolve(realFolder, relPosix);
  try {
    const stat = lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
    const real = realpathSync(full);
    const rel = path.relative(realFolder, real);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
    const text = readFileSync(real, "utf8");
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

function safeExistsInside(realFolder: string, relPosix: string): boolean {
  const full = path.resolve(realFolder, relPosix);
  try {
    const stat = statSync(full);
    if (!stat.isFile()) return false;
    const real = realpathSync(full);
    const rel = path.relative(realFolder, real);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function safeDirExistsInside(realFolder: string, relPosix: string): boolean {
  const full = path.resolve(realFolder, relPosix);
  try {
    return existsSync(full);
  } catch {
    return false;
  }
}

/**
 * Single-pass comment, string, template-literal, regex, and delimiter scanner.
 * Replaces `'...'` / `"..."` literals with `"__S<id>__"` tokens while preserving exact specifier
 * strings in `strings`, eliminating comment/string/regex false positives in one pass.
 */
export function scanModuleSource(source: string): ScanResult {
  const out: string[] = [];
  const strings: string[] = [];
  const stack: Array<{ ch: string; line: number; templateResume: boolean }> = [];
  let line = 1;
  let i = 0;
  let balanceError: string | undefined;
  let prevTokenKind: "op" | "ident" | "close" | "keyword" = "op";

  const canStartRegex = (): boolean => prevTokenKind === "op" || prevTokenKind === "keyword";
  const recordBalance = (msg: string): void => {
    if (balanceError === undefined) balanceError = msg;
  };
  const matchingOpen = (close: string): string => (close === "}" ? "{" : close === ")" ? "(" : "[");

  const scanTemplateBody = (): void => {
    out.push('"__T__"');
    while (i < source.length) {
      const ch = source.charAt(i);
      if (ch === "\n") {
        line += 1;
        out.push("\n");
        i += 1;
        continue;
      }
      if (ch === "\\") {
        if (source.charAt(i + 1) === "\n") line += 1;
        i += 2;
        continue;
      }
      if (ch === "`") {
        i += 1;
        prevTokenKind = "ident";
        return;
      }
      if (ch === "$" && source.charAt(i + 1) === "{") {
        stack.push({ ch: "{", line, templateResume: true });
        out.push(" ${ ");
        prevTokenKind = "op";
        i += 2;
        return;
      }
      i += 1;
    }
    recordBalance(`unterminated template literal near line ${line}`);
  };

  while (i < source.length) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);

    if (ch === "\n") {
      line += 1;
      out.push("\n");
      i += 1;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      out.push(ch);
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      out.push(" ");
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      const startLine = line;
      i += 2;
      let closed = false;
      while (i < source.length) {
        if (source[i] === "\n") {
          line += 1;
          out.push("\n");
        }
        if (source[i] === "*" && source[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) recordBalance(`unterminated block comment opened on line ${startLine}`);
      out.push(" ");
      continue;
    }

    // Quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const startLine = line;
      i += 1;
      let value = "";
      let closed = false;
      while (i < source.length) {
        const c = source.charAt(i);
        if (c === "\n") {
          // Unescaped newline ends a broken quoted string
          break;
        }
        if (c === "\\") {
          const esc = source[i + 1];
          if (esc === undefined) break;
          if (esc === "\n") {
            line += 1;
            i += 2;
            continue;
          }
          value += esc;
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          closed = true;
          break;
        }
        value += c;
        i += 1;
      }
      if (!closed) recordBalance(`unterminated string literal on line ${startLine}`);
      const id = strings.length;
      strings.push(value);
      out.push(`"__S${id}__"`);
      prevTokenKind = "ident";
      continue;
    }

    // Template literal
    if (ch === "`") {
      i += 1;
      scanTemplateBody();
      continue;
    }

    // Regex literal vs division operator
    if (ch === "/" && canStartRegex()) {
      const startLine = line;
      i += 1;
      let inClass = false;
      let closed = false;
      while (i < source.length) {
        const c = source.charAt(i);
        if (c === "\n") break;
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "[") {
          inClass = true;
          i += 1;
          continue;
        }
        if (c === "]") {
          inClass = false;
          i += 1;
          continue;
        }
        if (c === "/" && !inClass) {
          i += 1;
          while (i < source.length && /[a-z]/iu.test(source.charAt(i))) i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        // Rewind conservatively only if regex scan hit newline — do not report false balance error on ambiguous `/`
        out.push("/");
        prevTokenKind = "op";
        line = startLine;
        continue;
      }
      out.push("__RE__");
      prevTokenKind = "ident";
      continue;
    }

    // Delimiters
    if (ch === "{" || ch === "(" || ch === "[") {
      stack.push({ ch, line, templateResume: false });
      out.push(ch);
      prevTokenKind = "op";
      i += 1;
      continue;
    }

    if (ch === "}" || ch === ")" || ch === "]") {
      const top = stack.at(-1);
      if (top !== undefined && top.ch === matchingOpen(ch)) {
        stack.pop();
        if (ch === "}" && top.templateResume) {
          out.push(" } ");
          i += 1;
          scanTemplateBody();
          continue;
        }
      } else if (top === undefined) {
        recordBalance(`unexpected closing '${ch}' on line ${line}`);
      } else {
        recordBalance(
          `mismatched '${ch}' on line ${line} (expected closing match for '${top.ch}' opened on line ${top.line})`,
        );
      }
      out.push(ch);
      prevTokenKind = ch === "}" ? "op" : "close";
      i += 1;
      continue;
    }

    // Identifiers and keywords
    if (/[A-Za-z_$]/u.test(ch)) {
      const start = i;
      i += 1;
      while (i < source.length && /[\w$]/u.test(source.charAt(i))) i += 1;
      const word = source.slice(start, i);
      out.push(word);
      prevTokenKind = REGEX_PRECEDING_KEYWORDS.has(word) ? "keyword" : "ident";
      continue;
    }

    // Numbers
    if (/\d/u.test(ch)) {
      const start = i;
      i += 1;
      while (i < source.length && /[\w.]/u.test(source.charAt(i))) i += 1;
      out.push(source.slice(start, i));
      prevTokenKind = "ident";
      continue;
    }

    // Operators / punctuation
    out.push(ch);
    prevTokenKind = "op";
    i += 1;
  }

  const unclosed = stack.at(-1);
  if (unclosed !== undefined) {
    recordBalance(`unclosed '${unclosed.ch}' opened on line ${unclosed.line}`);
  }

  const masked = out.join("");
  const hasStaticEsmSyntax =
    /(?:^|[;\n])\s*(?:import\s+(?:[\s\S]*?\s+from\s+)?"__S\d+__"|export\s+(?:default\b|async\b|function\b|class\b|const\b|let\b|var\b|\{|\*))/u.test(
      masked,
    );

  return {
    masked,
    strings,
    hasStaticEsmSyntax,
    ...(balanceError !== undefined ? { balanceError } : {}),
  };
}

function unquoteToken(tokenId: string, strings: readonly string[]): string {
  const index = Number(tokenId);
  return Number.isInteger(index) && index >= 0 ? (strings[index] ?? "") : "";
}

function parseBracedList(
  listText: string,
): Array<{ readonly local: string; readonly exported: string; readonly isType: boolean }> {
  const out: Array<{
    readonly local: string;
    readonly exported: string;
    readonly isType: boolean;
  }> = [];
  for (const rawItem of listText.split(",")) {
    const trimmed = rawItem.trim();
    if (trimmed === "") continue;
    const isType = /^type\s+/u.test(trimmed);
    const body = isType ? trimmed.replace(/^type\s+/u, "").trim() : trimmed;
    const parts = body.split(/\s+as\s+/u).map((part) => part.trim());
    const local = parts[0] ?? "";
    const exported = parts[1] ?? local;
    if (/^[A-Za-z_$][\w$]*$/u.test(local) && /^[A-Za-z_$][\w$]*$/u.test(exported)) {
      out.push({ local, exported, isType });
    }
  }
  return out;
}

/** Extracts top-level variable names declared after `export const/let/var`. */
function extractDeclaredVarNames(masked: string, startIndex: number): string[] {
  const names: string[] = [];
  let i = startIndex;
  const skipWs = (): void => {
    while (i < masked.length && /\s/u.test(masked.charAt(i))) i += 1;
  };
  const readBinding = (): void => {
    skipWs();
    const ch = masked[i];
    if (ch === "{") {
      // Object destructuring: `{ a, b: c = 1 }`
      let depth = 1;
      i += 1;
      while (i < masked.length && depth > 0) {
        skipWs();
        if (masked[i] === "}") {
          depth -= 1;
          i += 1;
          break;
        }
        if (masked[i] === "." && masked.slice(i, i + 3) === "...") i += 3;
        skipWs();
        const keyMatch = /^[A-Za-z_$][\w$]*/u.exec(masked.slice(i));
        if (keyMatch !== null) {
          i += keyMatch[0].length;
          skipWs();
          if (masked[i] === ":") {
            i += 1;
            readBinding();
          } else {
            names.push(keyMatch[0]);
          }
        }
        // Skip default value up to comma or closing brace at this depth
        let inner = 0;
        while (i < masked.length) {
          const c = masked.charAt(i);
          if (c === "{" || c === "(" || c === "[") inner += 1;
          else if (c === "}" || c === ")" || c === "]") {
            if (inner === 0) break;
            inner -= 1;
          } else if (c === "," && inner === 0) {
            i += 1;
            break;
          }
          i += 1;
        }
      }
      return;
    }
    if (ch === "[") {
      // Array destructuring: `[a, b]`
      i += 1;
      while (i < masked.length) {
        skipWs();
        if (masked[i] === "]") {
          i += 1;
          break;
        }
        if (masked[i] === ",") {
          i += 1;
          continue;
        }
        if (masked[i] === "." && masked.slice(i, i + 3) === "...") i += 3;
        readBinding();
        let inner = 0;
        while (i < masked.length) {
          const c = masked.charAt(i);
          if (c === "{" || c === "(" || c === "[") inner += 1;
          else if (c === "}" || c === ")" || c === "]") {
            if (inner === 0) break;
            inner -= 1;
          } else if (c === "," && inner === 0) {
            i += 1;
            break;
          }
          i += 1;
        }
      }
      return;
    }
    const idMatch = /^[A-Za-z_$][\w$]*/u.exec(masked.slice(i));
    if (idMatch !== null) {
      names.push(idMatch[0]);
      i += idMatch[0].length;
    }
  };

  // Support `export const a = 1, b = 2;`
  while (i < masked.length) {
    readBinding();
    let depth = 0;
    let sawComma = false;
    while (i < masked.length) {
      const c = masked.charAt(i);
      if (c === "{" || c === "(" || c === "[") depth += 1;
      else if (c === "}" || c === ")" || c === "]") depth = Math.max(0, depth - 1);
      else if (depth === 0 && (c === ";" || c === "\n")) {
        i += 1;
        break;
      } else if (depth === 0 && c === ",") {
        i += 1;
        sawComma = true;
        break;
      }
      i += 1;
    }
    if (!sawComma) break;
  }
  return names;
}

export function extractExports(masked: string): ParsedExports {
  const names = new Set<string>();
  const isCommonJs = /\bmodule\s*\.\s*exports\b|\bexports\s*\./u.test(masked);
  let hasDefault = /(?:^|[;\n])\s*export\s+default\b/u.test(masked);
  const hasStarReExport = /(?:^|[;\n])\s*export\s*\*\s+from\s+"__S\d+__"/u.test(masked);

  for (const m of masked.matchAll(
    /(?:^|[;\n])\s*export\s+(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gu,
  )) {
    if (m[1] !== undefined) names.add(m[1]);
  }
  for (const m of masked.matchAll(
    /(?:^|[;\n])\s*export\s+(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    if (m[1] !== undefined) names.add(m[1]);
  }
  for (const m of masked.matchAll(
    /(?:^|[;\n])\s*export\s+(?:declare\s+)?(?:const\s+)?(?:enum|interface|type|namespace)\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    if (m[1] !== undefined) names.add(m[1]);
  }
  for (const m of masked.matchAll(
    /(?:^|[;\n])\s*export\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+"__S\d+__"/gu,
  )) {
    if (m[1] !== undefined) names.add(m[1]);
  }
  for (const m of masked.matchAll(/(?:^|[;\n])\s*export\s+(?:declare\s+)?(?:const|let|var)\s+/gu)) {
    const start = (m.index ?? 0) + m[0].length;
    for (const name of extractDeclaredVarNames(masked, start)) names.add(name);
  }
  for (const m of masked.matchAll(/(?:^|[;\n])\s*export\s+(?:type\s+)?\{([^}]*)\}/gu)) {
    if (m[1] === undefined) continue;
    for (const entry of parseBracedList(m[1])) {
      if (entry.exported === "default") hasDefault = true;
      else names.add(entry.exported);
    }
  }
  return { names, hasDefault, hasStarReExport, isCommonJs };
}

export function extractImports(masked: string, strings: readonly string[]): ParsedImport[] {
  const imports: ParsedImport[] = [];
  const seenOffsets = new Set<number>();

  // Multi-line or single-line `import ... from "..."` and `export ... from "..."`
  const fromPattern =
    /(?:^|[;\n])\s*(import|export)\s+((?:type\s+)?(?:(?:\*\s+as\s+[A-Za-z_$][\w$]*|\*|[A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s+as\s+[A-Za-z_$][\w$]*|\{[^}]*\}))?|\{[^}]*\})))\s+from\s+"__S(\d+)__"/gu;
  for (const m of masked.matchAll(fromPattern)) {
    const offset = m.index ?? 0;
    if (seenOffsets.has(offset)) continue;
    seenOffsets.add(offset);
    const kind = m[1];
    const rawClause = (m[2] ?? "").trim();
    const specifier = unquoteToken(m[3] ?? "", strings);
    if (kind === undefined || specifier === "") continue;
    const isTypeOnly = /^type\s+/u.test(rawClause);
    const clause = isTypeOnly ? rawClause.replace(/^type\s+/u, "").trim() : rawClause;
    let defaultImport = false;
    const namedImports: string[] = [];

    if (kind === "import") {
      // Default import before `,` or standalone identifier
      const defaultMatch = /^([A-Za-z_$][\w$]*)(?:\s*,|$)/u.exec(clause);
      if (defaultMatch !== null) defaultImport = true;
    }

    const braceMatch = /\{([^}]*)\}/u.exec(clause);
    if (braceMatch?.[1] !== undefined) {
      for (const entry of parseBracedList(braceMatch[1])) {
        if (entry.isType) continue;
        if (entry.local === "default") defaultImport = true;
        else namedImports.push(entry.local);
      }
    }

    imports.push({ specifier, defaultImport, namedImports, isTypeOnly });
  }

  // Side-effect `import "./side.js"`
  for (const m of masked.matchAll(/(?:^|[;\n])\s*import\s+"__S(\d+)__"/gu)) {
    const specifier = unquoteToken(m[1] ?? "", strings);
    if (specifier !== "") {
      imports.push({ specifier, defaultImport: false, namedImports: [], isTypeOnly: false });
    }
  }

  // Dynamic `import("./lazy.js")`
  for (const m of masked.matchAll(/\bimport\s*\(\s*"__S(\d+)__"\s*\)/gu)) {
    const specifier = unquoteToken(m[1] ?? "", strings);
    if (specifier !== "") {
      imports.push({ specifier, defaultImport: false, namedImports: [], isTypeOnly: false });
    }
  }

  return imports;
}

function isExternalUrl(specifier: string): boolean {
  return /^(?:https?:|data:|blob:|mailto:|javascript:|\/\/)/iu.test(specifier);
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier === "." ||
    specifier === ".."
  );
}

function resolveLocalModule(
  fromFile: string,
  specifier: string,
  realFolder: string,
): string | undefined {
  const clean = specifier.split(/[?#]/u)[0] ?? "";
  if (clean === "") return undefined;
  const baseDir = path.posix.dirname(normalizePosix(fromFile));
  const candidate = normalizePosix(
    clean.startsWith("/") ? clean.slice(1) : path.posix.join(baseDir, clean),
  );
  if (candidate === "" || candidate.startsWith("..")) return undefined;

  if (safeExistsInside(realFolder, candidate)) return candidate;

  // TypeScript ESM convention: `.ts` / `.tsx` importing `./foo.js` -> `./foo.ts` or `./foo.tsx`
  if (TS_EXT.test(fromFile) && /\.js$/iu.test(candidate)) {
    const stem = candidate.slice(0, -3);
    for (const ext of [".ts", ".tsx", ".mts"]) {
      if (safeExistsInside(realFolder, `${stem}${ext}`)) return `${stem}${ext}`;
    }
  }

  // Extensionless local imports (bundlers / TS / Node resolution)
  if (path.posix.extname(candidate) === "") {
    for (const suffix of [
      ".js",
      ".mjs",
      ".cjs",
      ".ts",
      ".tsx",
      ".jsx",
      ".json",
      "/index.js",
      "/index.mjs",
      "/index.ts",
      "/index.tsx",
    ]) {
      if (safeExistsInside(realFolder, `${candidate}${suffix}`)) return `${candidate}${suffix}`;
    }
  }

  return undefined;
}

function packageNameOf(specifier: string): string {
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split("/")[0] ?? specifier;
}

function declaredPackagesIn(realFolder: string): ReadonlySet<string> {
  const declared = new Set<string>();
  const raw = safeReadInside(realFolder, "package.json");
  if (raw === undefined) return declared;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return declared;
    for (const section of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ] as const) {
      const group = ownField(parsed as Record<string, unknown>, section);
      if (group !== null && typeof group === "object" && !Array.isArray(group)) {
        for (const name of Object.keys(group)) declared.add(name);
      }
    }
  } catch {
    // Malformed package.json is handled elsewhere; keep audit resilient.
  }
  return declared;
}

function readAttr(attrs: string, name: string): string | undefined {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`,
    "iu",
  ).exec(attrs);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function parseHtml(html: string): ParsedHtml {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/gu, "");
  const scripts: HtmlScriptRef[] = [];
  const stylesheets: string[] = [];
  const importMapKeys: string[] = [];
  const inlineModuleImports: ParsedImport[] = [];

  for (const m of withoutComments.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)) {
    const attrs = m[1] ?? "";
    const body = m[2] ?? "";
    const type = (readAttr(attrs, "type") ?? "").trim().toLowerCase();
    const src = readAttr(attrs, "src")?.trim();

    if (type === "importmap") {
      try {
        const parsed: unknown = JSON.parse(body);
        const importsField =
          parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
            ? ownField(parsed as Record<string, unknown>, "imports")
            : undefined;
        if (
          importsField !== undefined &&
          typeof importsField === "object" &&
          importsField !== null
        ) {
          importMapKeys.push(...Object.keys(importsField));
        }
      } catch {
        // Ignore invalid importmap JSON here; browser check will surface it if malformed.
      }
      continue;
    }

    if (src !== undefined && src !== "" && !isExternalUrl(src)) {
      scripts.push({ src, isModule: type === "module" });
    } else if (type === "module" && body.trim() !== "") {
      const scanned = scanModuleSource(body);
      inlineModuleImports.push(...extractImports(scanned.masked, scanned.strings));
    }
  }

  for (const m of withoutComments.matchAll(/<link\b([^>]*)>/giu)) {
    const attrs = m[1] ?? "";
    const rel = (readAttr(attrs, "rel") ?? "").toLowerCase();
    const href = readAttr(attrs, "href")?.trim();
    if (
      rel.split(/\s+/u).includes("stylesheet") &&
      href !== undefined &&
      href !== "" &&
      !isExternalUrl(href)
    ) {
      stylesheets.push(href);
    }
  }

  return { scripts, stylesheets, importMapKeys, inlineModuleImports };
}

function matchesImportMap(specifier: string, importMapKeys: ReadonlySet<string>): boolean {
  if (importMapKeys.has(specifier)) return true;
  for (const key of importMapKeys) {
    if (key.endsWith("/") && specifier.startsWith(key)) return true;
  }
  return false;
}

/**
 * Runs a fast, pure, read-only static integration audit on files produced by a writing team.
 * Returns an empty array when all checked modules and HTML entrypoints wire cleanly.
 */
export function auditWrittenFiles(
  folder: string,
  arrivedFiles: readonly string[],
): readonly IntegrationIssue[] {
  if (arrivedFiles.length === 0) return [];
  let realFolder: string;
  try {
    realFolder = realpathSync(folder);
  } catch {
    return [];
  }

  const normalized = [
    ...new Set(arrivedFiles.map(normalizePosix).filter((f) => f !== "" && !f.startsWith(".."))),
  ].slice(0, MAX_AUDITED_FILES);

  const issues: IntegrationIssue[] = [];
  const push = (kind: IntegrationIssueKind, file: string, detail: string): void => {
    if (issues.length < MAX_ISSUES) issues.push({ kind, file, detail });
  };

  const scanCache = new Map<string, ScanResult>();
  const exportsCache = new Map<string, ParsedExports>();
  const importsCache = new Map<string, readonly ParsedImport[]>();

  const analyzeCodeFile = (
    rel: string,
  ): { scan: ScanResult; exports: ParsedExports; imports: readonly ParsedImport[] } | undefined => {
    const cachedScan = scanCache.get(rel);
    const cachedExports = exportsCache.get(rel);
    const cachedImports = importsCache.get(rel);
    if (cachedScan !== undefined && cachedExports !== undefined && cachedImports !== undefined) {
      return { scan: cachedScan, exports: cachedExports, imports: cachedImports };
    }
    const text = safeReadInside(realFolder, rel);
    if (text === undefined) return undefined;
    const scan = scanModuleSource(text);
    const exports = extractExports(scan.masked);
    const imports = extractImports(scan.masked, scan.strings);
    scanCache.set(rel, scan);
    exportsCache.set(rel, exports);
    importsCache.set(rel, imports);
    return { scan, exports, imports };
  };

  // Inspect HTML files first so we know every declared importmap key before checking bare specifiers.
  const htmlFiles = new Set<string>(normalized.filter((f) => HTML_EXT.test(f)));
  const hasCodeModules = normalized.some((f) => CODE_EXT.test(f));
  if (hasCodeModules && safeExistsInside(realFolder, "index.html")) htmlFiles.add("index.html");

  const importMapKeys = new Set<string>();
  const parsedHtmlByFile = new Map<string, ParsedHtml>();
  for (const htmlFile of htmlFiles) {
    const content = safeReadInside(realFolder, htmlFile);
    if (content === undefined) continue;
    if (normalized.includes(htmlFile) && content.trim() === "") {
      push("empty-file", htmlFile, "file is empty");
      continue;
    }
    const parsed = parseHtml(content);
    parsedHtmlByFile.set(htmlFile, parsed);
    for (const key of parsed.importMapKeys) importMapKeys.add(key);
  }

  const declaredPackages = declaredPackagesIn(realFolder);
  const arrivedCodeFiles = normalized.filter((f) => CODE_EXT.test(f));
  const arrivedEsmFiles: string[] = [];

  for (const file of arrivedCodeFiles) {
    const text = safeReadInside(realFolder, file);
    if (text === undefined) continue;
    if (text.trim() === "") {
      push("empty-file", file, "file is empty");
      continue;
    }
    const analyzed = analyzeCodeFile(file);
    if (analyzed === undefined) continue;

    if (analyzed.scan.balanceError !== undefined) {
      push("syntax-balance", file, analyzed.scan.balanceError);
    }

    if (JS_MODULE_EXT.test(file) && analyzed.scan.hasStaticEsmSyntax) {
      arrivedEsmFiles.push(file);
    }

    for (const imp of analyzed.imports) {
      if (isExternalUrl(imp.specifier)) continue;

      if (isRelativeSpecifier(imp.specifier) || imp.specifier.startsWith("/")) {
        const target = resolveLocalModule(file, imp.specifier, realFolder);
        if (target === undefined) {
          push("missing-import", file, `imports '${imp.specifier}', which does not exist`);
          continue;
        }
        if (imp.isTypeOnly || !CODE_EXT.test(target)) continue;
        const targetAnalyzed = analyzeCodeFile(target);
        if (
          targetAnalyzed === undefined ||
          targetAnalyzed.exports.isCommonJs ||
          targetAnalyzed.exports.hasStarReExport
        ) {
          continue;
        }
        if (imp.defaultImport && !targetAnalyzed.exports.hasDefault) {
          const available = [...targetAnalyzed.exports.names].slice(0, 8);
          push(
            "missing-export",
            file,
            `imports default export from '${imp.specifier}', which has no default export${available.length > 0 ? ` (named exports: ${available.join(", ")})` : ""}`,
          );
        }
        for (const name of imp.namedImports) {
          if (!targetAnalyzed.exports.names.has(name)) {
            const available = [...targetAnalyzed.exports.names].slice(0, 8);
            push(
              "missing-export",
              file,
              `imports '${name}' from '${imp.specifier}', which does not export it${available.length > 0 ? ` (exports: ${available.join(", ")})` : ""}`,
            );
          }
        }
        continue;
      }

      // Bare specifier check
      if (NODE_BUILTINS.has(imp.specifier) || imp.specifier.startsWith("node:")) continue;
      if (matchesImportMap(imp.specifier, importMapKeys)) continue;
      const pkg = packageNameOf(imp.specifier);
      if (declaredPackages.has(pkg) || safeDirExistsInside(realFolder, `node_modules/${pkg}`))
        continue;
      push(
        "bare-specifier",
        file,
        `imports bare specifier '${imp.specifier}' without a matching package.json dependency, node_modules install, or HTML importmap`,
      );
    }
  }

  // Validate HTML script/stylesheet references and ES module `<script type="module">` matching
  for (const [htmlFile, parsed] of parsedHtmlByFile) {
    for (const href of parsed.stylesheets) {
      const target = resolveLocalModule(htmlFile, href, realFolder);
      if (target === undefined) {
        push("missing-asset", htmlFile, `references stylesheet '${href}', which does not exist`);
      }
    }

    const entryTargets: string[] = [];
    for (const script of parsed.scripts) {
      const target = resolveLocalModule(htmlFile, script.src, realFolder);
      if (target === undefined) {
        push("missing-asset", htmlFile, `references script '${script.src}', which does not exist`);
        continue;
      }
      entryTargets.push(target);
      if (!script.isModule && CODE_EXT.test(target)) {
        const analyzed = analyzeCodeFile(target);
        if (analyzed?.scan.hasStaticEsmSyntax === true) {
          push(
            "html-script-mismatch",
            htmlFile,
            `loads '${script.src}' as a classic <script>, but it uses ES module import/export — add type="module"`,
          );
        }
      }
    }

    for (const inlineImp of parsed.inlineModuleImports) {
      if (isExternalUrl(inlineImp.specifier)) continue;
      if (isRelativeSpecifier(inlineImp.specifier) || inlineImp.specifier.startsWith("/")) {
        const target = resolveLocalModule(htmlFile, inlineImp.specifier, realFolder);
        if (target === undefined) {
          push(
            "missing-import",
            htmlFile,
            `inline module imports '${inlineImp.specifier}', which does not exist`,
          );
        } else {
          entryTargets.push(target);
        }
      } else if (
        !NODE_BUILTINS.has(inlineImp.specifier) &&
        !inlineImp.specifier.startsWith("node:") &&
        !matchesImportMap(inlineImp.specifier, importMapKeys)
      ) {
        const pkg = packageNameOf(inlineImp.specifier);
        if (!declaredPackages.has(pkg) && !safeDirExistsInside(realFolder, `node_modules/${pkg}`)) {
          push(
            "bare-specifier",
            htmlFile,
            `inline module imports bare specifier '${inlineImp.specifier}' without a matching importmap or installed package`,
          );
        }
      }
    }

    // Check if an existing index.html is completely disconnected from >= 2 newly arrived JS modules
    if (htmlFile === "index.html" && entryTargets.length > 0 && arrivedEsmFiles.length >= 2) {
      const reachable = new Set<string>();
      const queue = [...entryTargets];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (cur === undefined || reachable.has(cur)) continue;
        reachable.add(cur);
        if (!CODE_EXT.test(cur)) continue;
        const analyzed = analyzeCodeFile(cur);
        if (analyzed === undefined) continue;
        for (const imp of analyzed.imports) {
          if (!isRelativeSpecifier(imp.specifier) && !imp.specifier.startsWith("/")) continue;
          const next = resolveLocalModule(cur, imp.specifier, realFolder);
          if (next !== undefined && !reachable.has(next)) queue.push(next);
        }
      }
      const anyNewModuleReachable = arrivedEsmFiles.some((f) => reachable.has(f));
      if (!anyNewModuleReachable) {
        const sample = arrivedEsmFiles.slice(0, 4).join(", ");
        push(
          "unwired-entry",
          htmlFile,
          `index.html loads ${entryTargets.join(", ")}, which does not import any of the ${arrivedEsmFiles.length} newly written modules (${sample}${arrivedEsmFiles.length > 4 ? ", …" : ""}) — wire index.html or its entry script to the new modules`,
        );
      }
    }
  }

  return issues;
}
