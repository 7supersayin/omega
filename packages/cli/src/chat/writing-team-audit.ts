/** Fast, linear O(n) static integration check on written files only (never follows symlinks). */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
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
const ESM_RX =
  /^(?:import\s+(?:\{|[^\n"']{0,200}\s+from\s+["']|["'])|export\s+(?:default|const|let|var|function|async\s+function|class|\{|\*)\b)/mu;
const IMP_RX =
  /^(?:(?:import|export)\s+(?:[^\n"']{0,200}\s+from\s+)?|\}\s*from\s+)["'](\.\.?\/[^"'\n]{1,240})["']/gmu;
const TS_EXTS = [".ts", ".tsx", ".mts", ".cts", ".d.ts"];
const AUTO_EXTS = ".ts .tsx .js .mjs .cjs .jsx .json /index.ts /index.tsx /index.js /index.mjs";
const posix = (f: string): string => f.replace(/\\/gu, "/").replace(/^\.\//u, "");
const inside = (root: string, p: string): boolean => {
  const rel = path.relative(root, p);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};
const attr = (s: string, k: "rel" | "href" | "src" | "type"): string | undefined => {
  const rx = new RegExp(`(?:^|\\s)${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, "iu");
  const m = rx.exec(s);
  return m?.[1] ?? m?.[2] ?? m?.[3];
};
const stripHtmlComments = (s: string): string => {
  for (let out = "", p = 0; ; ) {
    const i = s.indexOf("<!--", p);
    if (i < 0) return p === 0 ? s : out + s.slice(p);
    const j = s.indexOf("-->", i + 4);
    out += s.slice(p, i);
    if (j < 0) return out;
    p = j + 3;
  }
};
/** Strips comments and backtick template bodies in strict O(n) without breaking JSX apostrophes. */
const stripNoise = (s: string): string => {
  let [out, seg, badS, badD, badT] = ["", 0, -1, -1, false];
  for (let i = 0; i < s.length; i += 1) {
    const [ch, next] = [s[i], s[i + 1]];
    if (ch === "/" && next === "/") {
      out += s.slice(seg, i);
      const nl = s.indexOf("\n", i + 2);
      if (nl < 0) return out;
      [i, seg] = [nl - 1, nl];
    } else if (ch === "/" && next === "*") {
      out += s.slice(seg, i);
      const end = s.indexOf("*/", i + 2);
      if (end < 0) return out;
      [i, seg] = [end + 1, end + 2];
    } else if ((ch === "'" && i >= badS) || (ch === '"' && i >= badD)) {
      let j = i + 1;
      while (j < s.length && s[j] !== "\n" && s[j] !== ch) j += s[j] === "\\" ? 2 : 1;
      if (s[j] === ch) i = j;
      else if (ch === "'") badS = j;
      else badD = j;
    } else if (ch === "`" && !badT) {
      let j = i + 1;
      while (j < s.length && s[j] !== "`") j += s[j] === "\\" ? 2 : 1;
      if (s[j] === "`") {
        out += `${s.slice(seg, i)} `;
        [i, seg] = [j, j + 1];
      } else badT = true;
    }
  }
  return seg === 0 ? s : out + s.slice(seg);
};
/** Validates `rel` is a non-symlink regular file strictly inside canonical `root` (no symlink parents). */
const exactFile = (root: string, rel: string, maxBytes?: number): string | undefined => {
  try {
    const full = path.resolve(root, rel);
    if (!inside(root, full)) return undefined;
    const st = lstatSync(full);
    if (st.isSymbolicLink() || !st.isFile()) return undefined;
    if (maxBytes !== undefined && st.size > maxBytes) return undefined;
    return realpathSync(full) === full ? full : undefined;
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
    const full = exactFile(root, file, MAX_BYTES);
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
  const has = (p: string): boolean => written.has(p) || exactFile(root, p) !== undefined;
  const resolve = (from: string, spec: string): string | null | undefined => {
    const clean = spec.split(/[?#]/u)[0];
    if (!clean) return null;
    const base = path.posix.dirname(from);
    const rel = posix(clean.startsWith("/") ? clean.slice(1) : path.posix.join(base, clean));
    if (!rel || rel.startsWith("..")) return null;
    const cands = [rel, ...(clean.startsWith("/") ? [`public/${rel}`] : [])];
    if (/\.[cm]?ts/iu.test(from) && /\.[cm]?js$/iu.test(rel))
      cands.push(...TS_EXTS.map((e) => rel.replace(/\.[cm]?js$/iu, e)));
    else if (!CODE_EXT.test(rel)) cands.push(...AUTO_EXTS.split(" ").map((e) => `${rel}${e}`));
    return cands.find(has);
  };
  const issues: IntegrationIssue[] = [];
  const push = (kind: IntegrationIssueKind, file: string, detail: string): void => {
    if (issues.length < MAX_ISSUES) issues.push({ kind, file, detail });
  };
  const htmlFiles = new Map<string, string>();
  const esmFiles = new Set<string>();
  const codeImports = new Map<string, string[]>();
  for (const [file, text] of textByFile) {
    if (text.trim() === "") push("empty-file", file, "file is empty");
    else if (/\.html?$/iu.test(file)) htmlFiles.set(file, text);
    else {
      const clean = stripNoise(text);
      if (/\.(?:mjs|js|jsx)$/iu.test(file) && ESM_RX.test(clean)) esmFiles.add(file);
      const targets: string[] = [];
      for (const [, spec] of clean.matchAll(IMP_RX)) {
        const t = spec ? resolve(file, spec) : null;
        if (t === undefined)
          push("missing-import", file, `imports '${spec}', which does not exist`);
        else if (t) targets.push(t);
      }
      codeImports.set(file, targets);
    }
  }
  for (const [file, html] of htmlFiles) {
    const clean = stripHtmlComments(html);
    for (const [, attrs = ""] of clean.matchAll(/<link\b([^>]{0,400})>/giu)) {
      const href = attr(attrs, "href")?.trim();
      const css = /(?:^|\s)stylesheet(?:\s|$)/iu.test(attr(attrs, "rel") ?? "");
      if (css && href && !EXT_URL.test(href) && resolve(file, href) === undefined)
        push("missing-asset", file, `references stylesheet '${href}', which does not exist`);
    }
    const entries: string[] = [];
    for (const [, attrs = ""] of clean.matchAll(/<script\b([^>]{0,400})>/giu)) {
      const type = (attr(attrs, "type") ?? "").trim().toLowerCase();
      const src = attr(attrs, "src")?.trim();
      if (type === "importmap" || !src || EXT_URL.test(src)) continue;
      const t = resolve(file, src);
      if (t === undefined)
        push("missing-asset", file, `references script '${src}', which does not exist`);
      else if (t) {
        entries.push(t);
        if (type !== "module" && esmFiles.has(t))
          push("html-script-mismatch", file, `loads '${src}' without type="module" (ES module)`);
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
