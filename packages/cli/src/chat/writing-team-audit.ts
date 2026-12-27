/** Fast, linear O(n) static integration check on written files only (never reads non-written files). */
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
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
const SCRIPT_RX = /<script\b([^>]*)>([\s\S]*?)<\/script>/giu;
const ESM_RX =
  /^\s*(?:import\s+(?:\{|[^\n"']{0,200}\s+from\s+["']|["'])|export\s+(?:default|const|let|var|function|async\s+function|class|\{|\*)\b)/mu;
const IMP_RX =
  /^\s*(?:(?:import|export)\s+(?:[^\n"']{0,200}\s+from\s+)?|\}\s*from\s+)["'](\.\.?\/[^"'\n]{1,240})["']/gmu;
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
const strip = (s: string, a: string, b: string): string => {
  for (let out = "", p = 0; ; ) {
    const i = s.indexOf(a, p);
    if (i < 0) return p === 0 ? s : out + s.slice(p);
    const j = s.indexOf(b, i + a.length);
    out += s.slice(p, i);
    if (j < 0) return out;
    p = j + b.length;
  }
};
/** Resolves `rel` inside `root`; when `read` is true, rejects symlinks/oversized/binary and returns UTF-8 text. */
const inspectInside = (root: string, rel: string, read: boolean): string | undefined => {
  try {
    const full = path.resolve(root, rel);
    const st = read ? lstatSync(full) : statSync(full);
    if (!st.isFile() || (read && (st.isSymbolicLink() || st.size > MAX_BYTES))) return undefined;
    const real = realpathSync(full);
    if (!inside(root, real)) return undefined;
    if (!read) return real;
    const text = readFileSync(real, "utf8");
    return text.includes("\0") ? undefined : text;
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
  const files = uniq.slice(0, MAX_FILES);
  const written = new Set(files);
  const has = (p: string): boolean => written.has(p) || inspectInside(root, p, false) !== undefined;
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
  const checkImports = (file: string, src: string, verb: string): string[] => {
    const out: string[] = [];
    for (const [, spec] of src.matchAll(IMP_RX)) {
      const t = spec ? resolve(file, spec) : null;
      if (t === undefined) push("missing-import", file, `${verb} '${spec}', which does not exist`);
      else if (t) out.push(t);
    }
    return out;
  };
  const htmlFiles = new Map<string, string>();
  const esmFiles = new Set<string>();
  const codeImports = new Map<string, string[]>();
  for (const file of files) {
    const isHtml = /\.html?$/iu.test(file);
    const text = isHtml || CODE_EXT.test(file) ? inspectInside(root, file, true) : undefined;
    if (text === undefined) continue;
    if (text.trim() === "") push("empty-file", file, "file is empty");
    else if (isHtml) htmlFiles.set(file, text);
    else {
      const clean = strip(text, "/*", "*/");
      if (/\.(?:mjs|js|jsx)$/iu.test(file) && ESM_RX.test(clean)) esmFiles.add(file);
      codeImports.set(file, checkImports(file, clean, "imports"));
    }
  }
  for (const [file, html] of htmlFiles) {
    const clean = strip(html, "<!--", "-->");
    for (const [, attrs = ""] of clean.matchAll(/<link\b([^>]*)>/giu)) {
      const href = attr(attrs, "href")?.trim();
      const css = /(?:^|\s)stylesheet(?:\s|$)/iu.test(attr(attrs, "rel") ?? "");
      if (css && href && !EXT_URL.test(href) && resolve(file, href) === undefined)
        push("missing-asset", file, `references stylesheet '${href}', which does not exist`);
    }
    const entries: string[] = [];
    for (const [, attrs = "", body = ""] of clean.matchAll(SCRIPT_RX)) {
      const type = (attr(attrs, "type") ?? "").trim().toLowerCase();
      const src = attr(attrs, "src")?.trim();
      if (type === "importmap") continue;
      if (src && !EXT_URL.test(src)) {
        const t = resolve(file, src);
        if (t === undefined)
          push("missing-asset", file, `references script '${src}', which does not exist`);
        else if (t) {
          entries.push(t);
          if (type !== "module" && esmFiles.has(t))
            push("html-script-mismatch", file, `loads '${src}' without type="module" (ES module)`);
        }
      } else if (type === "module" && body.trim() !== "")
        entries.push(...checkImports(file, strip(body, "/*", "*/"), "inline module imports"));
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
