import { regExpTest } from "./own-fields.js";
/**
 * Glob file-pattern matching (`omega-glob-match/v0`).
 *
 * Omega's file tools (`file_list`) could enumerate paths but had no pattern filter — the glob
 * capability every file-search tool needs. `matchGlob(pattern, paths)` returns the subset of `paths`
 * matching the glob, preserving input order. Supports `*` (any run except `/`), `**` (crosses `/`,
 * including zero segments), `?` (one non-`/` char), `[abc]`/`[a-z]` classes, `{js,ts}` brace
 * alternation, and literal characters (regex metachars matched literally). Pure / deterministic /
 * fail-soft (returns `[]` on odd input, never throws).
 *
 * Provenance: the matching algorithm was written by Omega's own self-improvement loop — claude-opus-4-8 self-improved
 * an empty seed against a glob-semantics spec test (fitness 0.0 -> 1.0; 11/11 checks incl. `**` zero-seg,
 * char classes, brace alt, dot-as-literal), then promoted here with types + a vitest. Multi-model self-improvement:
 * the run fell back from gpt-5.5 (transient OpenAI 502) to Claude with no logic change — the loop is
 * model-agnostic. The framework using recursive self-improvement to build its own missing capabilities.
 */

export const OMEGA_GLOB_MATCH_PROTOCOL = "omega-glob-match/v0" as const;

/** Cap on concrete patterns from brace expansion; exceeding it fails soft to `[]`. */
const MAX_BRACE_EXPANSIONS = 1024;

/** Expand `{a,b}` brace alternations (top-level + nested) into concrete patterns. */
function expandBraces(pattern: string): string[] {
  const idx = pattern.indexOf("{");
  if (idx === -1) return [pattern];
  let depth = 0;
  let close = -1;
  for (let i = idx; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) return [pattern];
  const before = pattern.slice(0, idx);
  const after = pattern.slice(close + 1);
  const inner = pattern.slice(idx + 1, close);
  const parts: string[] = [];
  let d = 0;
  let cur = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] as string;
    if (ch === "{") {
      d += 1;
      cur += ch;
    } else if (ch === "}") {
      d -= 1;
      cur += ch;
    } else if (ch === "," && d === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  const rest = expandBraces(after);
  if (rest.length === 0) return [];
  const results: string[] = [];
  for (const p of parts) {
    const expanded = expandBraces(p);
    if (expanded.length === 0) return [];
    for (const e of expanded) {
      for (const r of rest) {
        results.push(before + e + r);
        if (results.length > MAX_BRACE_EXPANSIONS) return [];
      }
    }
  }
  return results;
}

type GlobToken =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "star" }
  | { readonly kind: "globstar" }
  | { readonly kind: "globstar-slash" }
  | { readonly kind: "one" }
  | { readonly kind: "class"; readonly matcher: RegExp };

function compileClass(pattern: string, start: number): { readonly token: GlobToken; readonly next: number } | undefined {
  let j = start + 1;
  let cls = "";
  if (pattern[j] === "!" || pattern[j] === "^") {
    cls += "^";
    j += 1;
  }
  while (j < pattern.length && pattern[j] !== "]") {
    const ch = pattern[j] as string;
    if (ch === "\\") {
      cls += "\\" + (pattern[j + 1] ?? "");
      j += 2;
    } else if (ch === "-") {
      cls += "-";
      j += 1;
    } else {
      cls += ch.replace(/[\]\\^]/g, "\\$&");
      j += 1;
    }
  }
  if (j >= pattern.length || pattern[j] !== "]") return undefined;
  return { token: { kind: "class", matcher: new RegExp(`^[${cls}]$`) }, next: j + 1 };
}

/** Compile a single (brace-free) glob into tokens matched by a memoized, non-backtracking DP. */
function compile(pattern: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i] as string;
    if (c === "*") {
      let j = i;
      while (j < pattern.length && pattern[j] === "*") j += 1;
      if (j - i >= 2 && pattern[j] === "/") {
        tokens.push({ kind: "globstar-slash" });
        i = j + 1;
        // Consecutive **/ segments are equivalent to one and must not multiply work.
        while (pattern.slice(i, i + 3) === "**/") i += 3;
      } else if (j - i >= 2) {
        tokens.push({ kind: "globstar" });
        i = j;
      } else {
        tokens.push({ kind: "star" });
        i += 1;
      }
    } else if (c === "?") {
      tokens.push({ kind: "one" });
      i += 1;
    } else if (c === "[") {
      const parsed = compileClass(pattern, i);
      if (parsed === undefined) {
        tokens.push({ kind: "literal", value: "[" });
        i += 1;
      } else {
        tokens.push(parsed.token);
        i = parsed.next;
      }
    } else {
      tokens.push({ kind: "literal", value: c });
      i += 1;
    }
  }
  return tokens;
}

function matchesTokens(tokens: readonly GlobToken[], value: string): boolean {
  const stride = value.length + 1;
  const memo = new Map<number, boolean>();
  const visit = (tokenAt: number, valueAt: number): boolean => {
    const key = tokenAt * stride + valueAt;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let result: boolean;
    const token = tokens[tokenAt];
    if (token === undefined) {
      result = valueAt === value.length;
    } else if (token.kind === "literal") {
      result = value[valueAt] === token.value && visit(tokenAt + 1, valueAt + 1);
    } else if (token.kind === "one") {
      result = valueAt < value.length && value[valueAt] !== "/" && visit(tokenAt + 1, valueAt + 1);
    } else if (token.kind === "class") {
      result = valueAt < value.length && regExpTest(token.matcher, value[valueAt] as string) && visit(tokenAt + 1, valueAt + 1);
    } else if (token.kind === "star") {
      result = visit(tokenAt + 1, valueAt) ||
        (valueAt < value.length && value[valueAt] !== "/" && visit(tokenAt, valueAt + 1));
    } else if (token.kind === "globstar") {
      result = visit(tokenAt + 1, valueAt) ||
        (valueAt < value.length && visit(tokenAt, valueAt + 1));
    } else {
      // **/ consumes zero segments or any prefix ending at a slash, including nested segments.
      result = visit(tokenAt + 1, valueAt);
      if (!result && valueAt < value.length) {
        result = value[valueAt] === "/"
          ? visit(tokenAt + 1, valueAt + 1) || visit(tokenAt, valueAt + 1)
          : visit(tokenAt, valueAt + 1);
      }
    }
    memo.set(key, result);
    return result;
  };
  return visit(0, 0);
}

/**
 * Return the subset of `paths` matching the glob `pattern`, in input order. Fail-soft: returns `[]`
 * for a non-array `paths` or non-string `pattern`, skips non-string entries, never throws.
 */
export function matchGlob(pattern: string, paths: readonly string[]): string[] {
  if (!Array.isArray(paths)) return [];
  if (typeof pattern !== "string") return [];
  let tokenSets: GlobToken[][];
  try {
    tokenSets = expandBraces(pattern).map(compile);
  } catch {
    return [];
  }
  return paths.filter((p) => typeof p === "string" && tokenSets.some((tokens) => matchesTokens(tokens, p)));
}
