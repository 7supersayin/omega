/**
 * left-out-of-searches.ts — files that a search through folders passes over although a read of them is allowed.
 *
 * `protected-search.ts` keeps a search inside the rules that file reads follow. A host can hold more files back from a search:
 * nobody who looks for a word asks for a key or a password beside it. Such a file is not protected. A read that names it, and a
 * search in the file or folder itself, go on as before, and `find_files` still lists it, because it shows names only.
 */
import path from "node:path";
import type { SandboxSearchProtection } from "./types.js";

/** What a host leaves out of one search. The patterns are read as `rg` and `grep` read them. */
export interface LeftOutOfSearch {
  readonly ripgrepGlobs: readonly string[];
  readonly grepOptions: readonly string[];
  /** Whether the file at this place, relative to the folder that is searched, is passed over. */
  readonly hides: (fromSearched: string) => boolean;
  /** One sentence for the result, when such files lie there. It does not depend on what stands in them. */
  readonly says: (search: {
    readonly hidden: boolean;
    readonly glob?: string;
  }) => string | undefined;
}

/** A host sets it on its anti-leak policy, and a search finds the answer on its protection. It is no option of the public API. */
const LEFT_OUT: unique symbol = Symbol.for("omega.sandbox.left-out-of-searches");

/** `protection` with what the host leaves out of a search at `fromRoot`, relative to the root of the sandbox. */
export function withLeftOut(
  protection: SandboxSearchProtection | undefined,
  policy: object | undefined,
  fromRoot: string,
): SandboxSearchProtection | undefined {
  if (policy === undefined || !Object.hasOwn(policy, LEFT_OUT)) return protection;
  const host = policy as {
    readonly [LEFT_OUT]?: (fromRoot: string) => LeftOutOfSearch | undefined;
  };
  const leftOut = host[LEFT_OUT]?.(fromRoot);
  if (leftOut === undefined) return protection;
  const own = protection ?? { excluded: [], protectedPathOf: async () => undefined };
  return Object.assign({ ...own }, { [LEFT_OUT]: leftOut });
}

export function leftOutOf(
  protection: SandboxSearchProtection | undefined,
): LeftOutOfSearch | undefined {
  return protection !== undefined && Object.hasOwn(protection, LEFT_OUT)
    ? (protection as { readonly [LEFT_OUT]?: LeftOutOfSearch })[LEFT_OUT]
    : undefined;
}

/** `file` as the search in `searchPath` printed it, relative to `searchPath`. Both are relative to `cwd`, or absolute. */
export const fromSearched = (cwd: string, searchPath: string, file: string): string =>
  path.relative(path.resolve("/", cwd, searchPath), path.resolve("/", cwd, file));
