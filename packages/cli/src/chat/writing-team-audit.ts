/** Fast, linear O(n) static integration check on written files only (allows in-project symlinks, blocks escapes). */
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export type IntegrationIssueKind =
  "empty-file" | "missing-import" | "missing-asset" | "html-script-mismatch" | "unwired-entry";
export interface IntegrationIssue {
  readonly kind: IntegrationIssueKind;
  readonly file: string;
  readonly detail: string;
}

const [MAX_FILES, MAX_BYTES, MAX_ISSUES] = [120, 256 * 1024, 30] as const;
const CODE_EXT = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/iu;
const EXT_URL = /^(?:https?:|data:|blob:|mailto:|javascript:|\/\/)/iu;
const SVELTEKIT_TYPES = /^\.\/\$types(?:\.(?:[cm]?js|d\.ts|[cm]?ts))?$/iu;
const TS_EXTS = [".ts", ".tsx", ".mts", ".cts", ".d.ts"];
const AUTO_EXTS = [
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".json",
  "/index.ts",
  "/index.tsx",
  "/index.js",
  "/index.mjs",
];

const ATTR_REL = /(?:^|\s)rel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/iu;
const ATTR_HREF = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/iu;
const ATTR_SRC = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/iu;
const ATTR_TYPE = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/iu;

const REGEX_PREV_PUNCT = new Set([
  "",
  "=",
  "(",
  "[",
  ",",
  ";",
  ":",
  "!",
  "&",
  "|",
  "?",
  "{",
  "}",
  "~",
  "+",
  "-",
  "*",
  "%",
  "^",
]);
const REGEX_PREV_WORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
  "else",
  "do",
  "new",
]);

const posix = (f: string): string => f.replace(/\\/gu, "/").replace(/^\.\//u, "");
const inside = (root: string, p: string): boolean => {
  const rel = path.relative(root, p);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};
const attr = (s: string, k: "rel" | "href" | "src" | "type"): string | undefined => {
  const rx = k === "rel" ? ATTR_REL : k === "href" ? ATTR_HREF : k === "src" ? ATTR_SRC : ATTR_TYPE;
  const m = rx.exec(s);
  return m?.[1] ?? m?.[2] ?? m?.[3];
};
const decodeUrlPath = (raw: string): string => {
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};
const stripHtmlComments = (s: string): string => {
  const out: string[] = [];
  let p = 0;
  for (;;) {
    const i = s.indexOf("<!--", p);
    if (i < 0) return p === 0 ? s : out.join("") + s.slice(p);
    const j = s.indexOf("-->", i + 4);
    out.push(s.slice(p, i));
    if (j < 0) return out.join("");
    p = j + 3;
  }
};
const isIdentStart = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
const isIdentPart = (code: number): boolean => isIdentStart(code) || (code >= 48 && code <= 57);
const isHorizWs = (code: number): boolean => code === 32 || code === 9 || code === 13;

/**
 * Strips comments, backtick template bodies, regex literals, and non-top-level `{ ... }` interiors
 * in strict O(n) time while preserving JSX apostrophes and top-level `{` / `}` boundaries.
 */
const stripNoise = (s: string): string => {
  const n = s.length;
  const chunks: string[] = [];
  let depth = 0;
  let seg = 0;
  let badS = -1;
  let badD = -1;
  let badR = -1;
  let badT = false;
  let lastSig = "";
  let lastWord = "";

  const flushTo = (end: number): void => {
    if (depth === 0 && end > seg) chunks.push(s.slice(seg, end));
  };

  for (let i = 0; i < n; i += 1) {
    const ch = s[i]!;
    const next = s[i + 1];

    if (ch === "/" && next === "/") {
      flushTo(i);
      const nl = s.indexOf("\n", i + 2);
      if (nl < 0) {
        seg = n;
        break;
      }
      if (depth > 0) chunks.push("\n");
      i = nl;
      seg = depth === 0 ? nl : nl + 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      flushTo(i);
      const end = s.indexOf("*/", i + 2);
      if (end < 0) {
        seg = n;
        break;
      }
      const hadNl = s.indexOf("\n", i + 2);
      if (hadNl !== -1 && hadNl < end) chunks.push("\n");
      else if (depth === 0) chunks.push(" ");
      i = end + 1;
      seg = end + 2;
      continue;
    }

    if ((ch === "'" && i >= badS) || (ch === '"' && i >= badD)) {
      let j = i + 1;
      while (j < n && s[j] !== "\n" && s[j] !== ch) j += s[j] === "\\" ? 2 : 1;
      if (s[j] === ch) {
        i = j;
        lastSig = ch;
        lastWord = "";
        continue;
      }
      if (ch === "'") badS = j;
      else badD = j;
      continue;
    }

    if (ch === "`" && !badT) {
      let j = i + 1;
      while (j < n && s[j] !== "`") j += s[j] === "\\" ? 2 : 1;
      if (s[j] === "`") {
        flushTo(i);
        if (depth === 0) chunks.push(" ");
        i = j;
        seg = j + 1;
        lastSig = "`";
        lastWord = "";
        continue;
      }
      badT = true;
      continue;
    }

    if (
      ch === "/" &&
      i >= badR &&
      (REGEX_PREV_PUNCT.has(lastSig) || REGEX_PREV_WORDS.has(lastWord))
    ) {
      let j = i + 1;
      let inClass = false;
      while (j < n && s[j] !== "\n" && s[j] !== "\r") {
        const c = s[j]!;
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        j += 1;
      }
      if (j < n && s[j] === "/") {
        flushTo(i);
        if (depth === 0) chunks.push(" ");
        i = j;
        seg = j + 1;
        lastSig = "0";
        lastWord = "";
        continue;
      }
      badR = j;
    }

    if (ch === "{") {
      if (depth === 0) {
        flushTo(i + 1);
        seg = i + 1;
      }
      depth += 1;
      lastSig = "{";
      lastWord = "";
      continue;
    }

    if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0) {
          chunks.push("}");
          seg = i + 1;
        }
      }
      lastSig = "}";
      lastWord = "";
      continue;
    }

    if (depth > 0) {
      if (ch === "\n") chunks.push("\n");
      seg = i + 1;
    }

    const code = ch.charCodeAt(0);
    if (isIdentStart(code)) {
      let j = i + 1;
      while (j < n && isIdentPart(s.charCodeAt(j))) j += 1;
      lastWord = s.slice(i, j);
      lastSig = "a";
      if (depth > 0) seg = j;
      i = j - 1;
    } else if (code > 32) {
      lastSig = ch;
      lastWord = "";
    }
  }

  flushTo(n);
  return chunks.length === 0 ? (depth === 0 && seg === 0 ? s : "") : chunks.join("");
};

/** Strictly linear O(n) scanner for top-level ES module syntax and static import/export specifiers. */
const scanEsm = (clean: string): { readonly isEsm: boolean; readonly specs: readonly string[] } => {
  const n = clean.length;
  let isEsm = false;
  const specs: string[] = [];
  let pos = 0;

  while (pos < n) {
    while (pos < n) {
      const code = clean.charCodeAt(pos);
      if (isHorizWs(code) || code === 10 || code === 59) pos += 1;
      else break;
    }
    if (pos >= n) break;

    // Find end of statement (\n or ;) while respecting single/double quoted strings on the same line.
    let end = pos;
    while (end < n) {
      const c = clean[end]!;
      if (c === "\n" || c === ";") break;
      if (c === '"' || c === "'") {
        let j = end + 1;
        while (j < n && clean[j] !== "\n" && clean[j] !== c) j += clean[j] === "\\" ? 2 : 1;
        if (j < n && clean[j] === c) {
          end = j + 1;
          continue;
        }
      }
      end += 1;
    }

    let p = pos;
    const skipWs = (): void => {
      while (p < end && isHorizWs(clean.charCodeAt(p))) p += 1;
    };
    const matchWord = (word: string): boolean => {
      if (!clean.startsWith(word, p)) return false;
      const after = p + word.length;
      if (after < end && isIdentPart(clean.charCodeAt(after))) return false;
      p = after;
      return true;
    };
    const readQuotedAt = (at: number): string | undefined => {
      if (at >= end) return undefined;
      const q = clean[at]!;
      if (q !== '"' && q !== "'") return undefined;
      let j = at + 1;
      while (j < end && clean[j] !== q) {
        if (clean[j] === "\\") j += 2;
        else j += 1;
      }
      if (j >= end || clean[j] !== q) return undefined;
      const len = j - (at + 1);
      return len > 0 && len <= 240 ? clean.slice(at + 1, j) : undefined;
    };
    const findFromSpec = (): string | undefined => {
      for (let k = p; k + 4 <= end; k += 1) {
        const c = clean[k]!;
        if (c === '"' || c === "'") return undefined;
        if (c !== "f" || !clean.startsWith("from", k)) continue;
        if (k > p && isIdentPart(clean.charCodeAt(k - 1))) continue;
        const after = k + 4;
        if (after < end && isIdentPart(clean.charCodeAt(after))) continue;
        let q = after;
        while (q < end && isHorizWs(clean.charCodeAt(q))) q += 1;
        const spec = readQuotedAt(q);
        if (spec !== undefined) return spec;
      }
      return undefined;
    };

    if (clean[p] === "}") {
      p += 1;
      skipWs();
      if (matchWord("from")) {
        skipWs();
        const spec = readQuotedAt(p);
        if (spec !== undefined) {
          isEsm = true;
          specs.push(spec);
        }
      }
    } else if (matchWord("import")) {
      skipWs();
      if (p < end) {
        const c = clean[p]!;
        if (c !== "(" && c !== "." && c !== "=") {
          if (c === '"' || c === "'") {
            const spec = readQuotedAt(p);
            if (spec !== undefined) {
              isEsm = true;
              specs.push(spec);
            }
          } else {
            const spec = findFromSpec();
            if (spec !== undefined) {
              isEsm = true;
              specs.push(spec);
            } else if (c === "{") {
              isEsm = true;
            }
          }
        }
      }
    } else if (matchWord("export")) {
      skipWs();
      if (p < end) {
        const c = clean[p]!;
        if (c === "{" || c === "*") {
          isEsm = true;
          const spec = findFromSpec();
          if (spec !== undefined) specs.push(spec);
        } else if (matchWord("type")) {
          isEsm = true;
          skipWs();
          if (p < end && (clean[p] === "{" || clean[p] === "*")) {
            const spec = findFromSpec();
            if (spec !== undefined) specs.push(spec);
          }
        } else if (
          matchWord("default") ||
          matchWord("const") ||
          matchWord("let") ||
          matchWord("var") ||
          matchWord("function") ||
          matchWord("class") ||
          matchWord("interface") ||
          matchWord("enum") ||
          matchWord("abstract") ||
          matchWord("declare")
        ) {
          isEsm = true;
        } else if (matchWord("async")) {
          skipWs();
          if (matchWord("function")) isEsm = true;
        }
      }
    }

    pos = end + 1;
  }

  return { isEsm, specs };
};

const isLocalModuleSpec = (spec: string, allowRootRelative: boolean): boolean => {
  if (spec.startsWith("./") || spec.startsWith("../")) return true;
  if (allowRootRelative && spec.startsWith("/") && !spec.startsWith("//") && !spec.startsWith("/@"))
    return true;
  return false;
};

/** Validates `rel` resolves to a regular file strictly inside canonical `root` (allows in-project symlinks, blocks escapes). */
const insideFile = (root: string, rel: string, maxBytes?: number): string | undefined => {
  try {
    const full = path.resolve(root, rel);
    if (!inside(root, full)) return undefined;
    const real = realpathSync(full);
    if (!inside(root, real)) return undefined;
    const st = statSync(real);
    if (!st.isFile()) return undefined;
    if (maxBytes !== undefined && st.size > maxBytes) return undefined;
    return real;
  } catch {
    return undefined;
  }
};

export function auditWrittenFiles(folder: string, arrived: readonly string[]): IntegrationIssue[] {
  if (arrived.length === 0) return [];
  let root: string;
  try {
    root = realpathSync(folder);
  } catch {
    return [];
  }
  const uniq = [...new Set(arrived.map(posix))].filter((f) => f && !f.startsWith(".."));
  const written = new Set<string>();
  const textByFile = new Map<string, string>();
  for (const file of uniq.slice(0, MAX_FILES)) {
    const full = insideFile(root, file, MAX_BYTES);
    if (!full) continue;
    if (/\.html?$/iu.test(file) || CODE_EXT.test(file)) {
      try {
        const text = readFileSync(full, "utf8");
        if (text.includes("\0")) continue;
        textByFile.set(file, text);
      } catch {
        continue;
      }
    }
    written.add(file);
  }
  const has = (p: string): boolean => written.has(p) || insideFile(root, p) !== undefined;
  const resolve = (from: string, spec: string): string | null | undefined => {
    const rawClean = spec.split(/[?#]/u)[0];
    if (!rawClean) return null;
    if (SVELTEKIT_TYPES.test(rawClean)) return null;
    const decoded = decodeUrlPath(rawClean);
    const base = path.posix.dirname(from);
    const decodedRel = posix(
      decoded.startsWith("/") ? decoded.slice(1) : path.posix.join(base, decoded),
    );
    if (!decodedRel || decodedRel.startsWith("..")) return null;
    const tryClean = decoded !== rawClean ? [decoded, rawClean] : [rawClean];
    for (const clean of tryClean) {
      const rel = posix(clean.startsWith("/") ? clean.slice(1) : path.posix.join(base, clean));
      if (!rel || rel.startsWith("..")) continue;
      const cands = [rel, ...(clean.startsWith("/") ? [`public/${rel}`] : [])];
      if (/\.[cm]?tsx?$/iu.test(from)) {
        if (/\.jsx$/iu.test(rel))
          cands.push(rel.replace(/\.jsx$/iu, ".tsx"), rel.replace(/\.jsx$/iu, ".ts"));
        else if (/\.[cm]?js$/iu.test(rel))
          cands.push(...TS_EXTS.map((e) => rel.replace(/\.[cm]?js$/iu, e)));
      }
      if (!CODE_EXT.test(rel)) cands.push(...AUTO_EXTS.map((e) => `${rel}${e}`));
      const hit = cands.find(has);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  const issues: IntegrationIssue[] = [];
  const push = (kind: IntegrationIssueKind, file: string, detail: string): void => {
    if (issues.length < MAX_ISSUES) issues.push({ kind, file, detail });
  };
  const htmlFiles = new Map<string, string>();
  const esmFiles = new Set<string>();
  const codeImports = new Map<string, string[]>();
  for (const [file, text] of textByFile) {
    if (issues.length >= MAX_ISSUES) return issues;
    if (text.trim() === "") push("empty-file", file, "file is empty");
    else if (/\.html?$/iu.test(file)) htmlFiles.set(file, text);
    else {
      const { isEsm, specs } = scanEsm(stripNoise(text));
      if (/\.(?:mjs|js|jsx)$/iu.test(file) && isEsm) esmFiles.add(file);
      const targets: string[] = [];
      for (const spec of specs) {
        if (issues.length >= MAX_ISSUES) return issues;
        if (!isLocalModuleSpec(spec, false)) continue;
        const t = resolve(file, spec);
        if (t === undefined)
          push("missing-import", file, `imports '${spec}', which does not exist`);
        else if (t) targets.push(t);
      }
      codeImports.set(file, targets);
    }
  }
  for (const [file, html] of htmlFiles) {
    if (issues.length >= MAX_ISSUES) return issues;
    const clean = stripHtmlComments(html);
    const lower = clean.toLowerCase();

    let externalBase = false;
    let resolveFrom = file;
    const baseMatch = /<base\b([^>]{0,400})>/iu.exec(clean);
    const baseHref = baseMatch ? attr(baseMatch[1] ?? "", "href")?.trim() : undefined;
    if (baseHref) {
      if (EXT_URL.test(baseHref)) {
        externalBase = true;
      } else {
        const baseNoQuery = decodeUrlPath(baseHref.split(/[?#]/u)[0] ?? "");
        if (baseNoQuery) {
          const fileDir = path.posix.dirname(file);
          let baseDir: string;
          if (baseNoQuery.startsWith("/")) {
            const trimmed = baseNoQuery.slice(1);
            baseDir = posix(trimmed.endsWith("/") ? trimmed : path.posix.dirname(trimmed));
          } else {
            const joined = path.posix.join(fileDir, baseNoQuery);
            baseDir = posix(baseNoQuery.endsWith("/") ? joined : path.posix.dirname(joined));
          }
          if (baseDir === ".") baseDir = "";
          if (!baseDir.startsWith("..")) {
            resolveFrom = baseDir ? `${baseDir}/_base.html` : "_base.html";
          }
        }
      }
    }

    const resolveHtmlRef = (ref: string): string | null | undefined => {
      if (EXT_URL.test(ref) || externalBase) return null;
      return resolve(resolveFrom, ref);
    };

    for (const [, attrs = ""] of clean.matchAll(/<link\b([^>]{0,400})>/giu)) {
      if (issues.length >= MAX_ISSUES) return issues;
      const href = attr(attrs, "href")?.trim();
      const css = /(?:^|\s)stylesheet(?:\s|$)/iu.test(attr(attrs, "rel") ?? "");
      if (css && href && resolveHtmlRef(href) === undefined)
        push("missing-asset", file, `references stylesheet '${href}', which does not exist`);
    }

    const entries: string[] = [];
    let closeAt = lower.indexOf("</script");
    let scannedUntil = 0;
    for (const m of clean.matchAll(/<script\b([^>]{0,400})>/giu)) {
      if (issues.length >= MAX_ISSUES) return issues;
      const tagIndex = m.index ?? 0;
      if (tagIndex < scannedUntil) continue;
      const attrs = m[1] ?? "";
      const type = (attr(attrs, "type") ?? "").trim().toLowerCase();
      const src = attr(attrs, "src")?.trim();
      if (type === "importmap") continue;
      if (src) {
        const t = resolveHtmlRef(src);
        if (t === undefined)
          push("missing-asset", file, `references script '${src}', which does not exist`);
        else if (t) {
          entries.push(t);
          if (type !== "module" && esmFiles.has(t))
            push("html-script-mismatch", file, `loads '${src}' without type="module" (ES module)`);
        }
        continue;
      }
      if (type === "module") {
        const bodyStart = tagIndex + m[0].length;
        while (closeAt !== -1 && closeAt < bodyStart) {
          closeAt = lower.indexOf("</script", bodyStart);
        }
        const bodyEnd = closeAt === -1 ? clean.length : closeAt;
        scannedUntil = closeAt === -1 ? clean.length : closeAt + 8;
        const body = clean.slice(bodyStart, bodyEnd);
        if (body.trim() !== "") {
          const { specs } = scanEsm(stripNoise(body));
          for (const spec of specs) {
            if (issues.length >= MAX_ISSUES) return issues;
            if (!isLocalModuleSpec(spec, true)) continue;
            const t = resolveHtmlRef(spec);
            if (t === undefined)
              push("missing-import", file, `inline module imports '${spec}', which does not exist`);
            else if (t) entries.push(t);
          }
        }
      }
    }

    if (file !== "index.html" || entries.length === 0 || esmFiles.size < 2) continue;
    const seen = new Set(entries);
    for (const cur of seen) for (const next of codeImports.get(cur) ?? []) seen.add(next);
    const mods = [...esmFiles];
    if (!mods.some((f) => seen.has(f))) {
      const list = `${mods.slice(0, 4).join(", ")}${mods.length > 4 ? ", …" : ""}`;
      const msg = `index.html loads ${entries.join(", ")}, which does not reach the ${mods.length} written modules (${list})`;
      push("unwired-entry", file, msg);
    }
  }
  return issues;
}
