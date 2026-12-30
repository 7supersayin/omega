/**
 * The git side of a swarm's worktrees (society-worktrees.ts): it saves what a worktree holds on its branch, joins the work of
 * several agents, and writes the joined files into a folder.
 *
 * - The person's index, stash, `HEAD` and branches are never touched. What is made on the way stands in an index of its own.
 * - Work is joined in memory (`git merge-tree`), so a conflict is known before a single file is written. Two agents that
 *   changed the same lines are both held back: neither of them wins.
 * - A file is written only where the folder still has what the joined work was made from, and the bytes are those that the
 *   agent left, also where git stores a file in another form (line ends, a filter).
 */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rename,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { containedWorkspaceDir } from "../chat/contained-workspace-dir.js";
import { eachWithGit, execGit, GitExecError, type GitExecOptions } from "../chat/git-exec.js";
import { ensureOmegaDirGitignore } from "../chat/omega-dir-gitignore.js";

const GIT_TIMEOUT_MS = 120_000;
/** No file larger than this is brought in: its text would not fit into one string. */
const MOST_BYTES = 256 * 1024 * 1024;
const IDENTITY = [
  "-c",
  "user.name=Omega",
  "-c",
  "user.email=omega-lane@localhost.invalid",
] as const;

export async function git(
  cwd: string,
  args: readonly string[],
  more: Partial<GitExecOptions> = {},
): Promise<string> {
  return execGit(["-C", cwd, ...args], {
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
    maxBufferBytes: MOST_BYTES,
    ...more,
  });
}

export const gitLine = async (
  cwd: string,
  args: readonly string[],
  more: Partial<GitExecOptions> = {},
): Promise<string> => (await git(cwd, args, more)).trim();

/** One path that differs, from the top of the repository. */
export interface WorktreeChange {
  readonly path: string;
  readonly status: "added" | "changed" | "deleted";
  /** As git writes it: `100644`, `100755`, `120000` for a link, `160000` for a repository of its own. */
  readonly mode: string;
  readonly blob: string;
}

export const IS_REPOSITORY = "160000";
const IS_LINK = "120000";
const isNothing = (blob: string): boolean => /^0+$/u.test(blob);

/** What `after` has in another way than `before`. Throws for a name that is not UTF-8: it could not be written again. */
export async function changesBetween(
  top: string,
  before: string,
  after: string,
  more: Partial<GitExecOptions> = {},
): Promise<readonly WorktreeChange[]> {
  if (before === after) return [];
  const raw = await git(
    top,
    ["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", before, after],
    more,
  );
  const fields = raw.split("\0");
  const changes: WorktreeChange[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [, mode = "", , blob = "", status = ""] =
      /^:\d+ (\d+) (\w+) (\w+) (\w)/u.exec(fields[at]!) ?? [];
    const file = fields[at + 1]!;
    if (file.includes("\uFFFD")) throw new Error("a file name in it is not UTF-8");
    changes.push({
      path: file,
      status: status === "A" ? "added" : status === "D" ? "deleted" : "changed",
      mode,
      blob,
    });
  }
  return changes;
}

/** Runs `use` with an index of its own, which is gone afterwards. */
async function withOwnIndex<Result>(
  use: (env: Readonly<Record<string, string>>) => Promise<Result>,
): Promise<Result> {
  const scratch = await mkdtemp(path.join(tmpdir(), "omega-swarm-index-"));
  try {
    return await use({ GIT_INDEX_FILE: path.join(scratch, "index") });
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** A commit of `from` with these changes on top, standing on `parents`. */
async function commitWith(input: {
  readonly top: string;
  readonly from: string;
  readonly changes: readonly WorktreeChange[];
  readonly parents: readonly string[];
  readonly message: string;
}): Promise<string> {
  const { top, from, changes, parents, message } = input;
  const tree = await withOwnIndex(async (env) => {
    await git(top, ["read-tree", from], { env });
    // What goes away first: a folder can stand where a file was.
    const lines = [
      ...changes
        .filter(({ status }) => status === "deleted")
        .map(({ path: file, blob }) => `0 ${"0".repeat(blob.length)}\t${file}\0`),
      ...changes
        .filter(({ status }) => status !== "deleted")
        .map(({ path: file, mode, blob }) => `${mode} ${blob}\t${file}\0`),
    ];
    if (lines.length > 0)
      await git(top, ["update-index", "-z", "--index-info"], { env, input: lines.join("") });
    return gitLine(top, ["write-tree"], { env });
  });
  return commitTree(top, tree, parents, message);
}

const commitTree = async (
  top: string,
  tree: string,
  parents: readonly string[],
  message: string,
): Promise<string> =>
  gitLine(top, [
    ...IDENTITY,
    "commit-tree",
    tree,
    ...[...new Set(parents)].flatMap((parent) => ["-p", parent]),
    "-m",
    message,
  ]);

/** What an agent left in its worktree, by the bytes of the file, where git stores it in another form. */
export async function bytesAsLeft(
  checkout: string,
  changes: readonly WorktreeChange[],
  more: Partial<GitExecOptions> = {},
): Promise<ReadonlyMap<string, string>> {
  // Git takes one name for each line, and a name in quotes for a quoted one.
  const files = changes.filter(
    ({ status, mode, path: file }) =>
      status !== "deleted" && mode.startsWith("100") && !/^"|[\r\n]/u.test(file),
  );
  if (files.length === 0) return new Map();
  const blobs = (
    await git(checkout, ["hash-object", "-w", "--no-filters", "--stdin-paths"], {
      input: `${files.map(({ path: file }) => file).join("\n")}\n`,
      ...more,
    })
  )
    .trim()
    .split("\n");
  return new Map(
    files.flatMap(({ path: file, blob }, at) =>
      blobs[at] === undefined || blobs[at] === blob ? [] : [[file, blobs[at]] as const],
    ),
  );
}

/** A commit with only those of an agent's changes that `mayCome` lets through, on `start`. */
export async function commitOfChanges(
  top: string,
  start: string,
  changes: readonly WorktreeChange[],
  message: string,
  alsoOn: readonly string[] = [],
): Promise<string> {
  return commitWith({ top, from: start, changes, parents: [start, ...alsoOn], message });
}

/** The work of one agent, to be joined with that of the others. */
export interface PartToJoin {
  readonly id: string;
  readonly tip: string;
  readonly changes: readonly WorktreeChange[];
  /** The parts whose work is in this one: it began from them, or its agent has merged them itself. */
  readonly holds: ReadonlySet<string>;
}

/** Work that stays out, and why. */
export interface HeldPart {
  readonly paths: readonly string[];
  /** The parts that it is in conflict with. */
  readonly with: readonly string[];
  /** What the folder has now is in the way. */
  readonly withFolder: boolean;
  readonly why: string;
}

export interface JoinedParts {
  /** Everything that could be joined, on top of `now`. */
  readonly commit: string;
  readonly joined: readonly string[];
  readonly held: ReadonlyMap<string, HeldPart>;
}

/** Whether one of the paths is the other, or lies in it. */
const touches = (one: string, other: string): boolean =>
  one === other || one.startsWith(`${other}/`) || other.startsWith(`${one}/`);

/** Parts that have to do with each other: they changed the same file, or one a file where the other has a folder. */
interface Group {
  readonly parts: readonly PartToJoin[];
  /** Nobody else, and nothing that the folder has changed itself, is near what this one part changed. */
  readonly isAlone: boolean;
}

function groupsOf(
  heads: readonly PartToJoin[],
  pathsOf: (part: PartToJoin) => readonly string[],
  ofFolder: ReadonlySet<string>,
): readonly Group[] {
  const above = (file: string): string[] => {
    const folders: string[] = [];
    for (let at = path.posix.dirname(file); at !== "." && at !== "/"; at = path.posix.dirname(at))
      folders.push(at);
    return folders;
  };
  const leader = heads.map((_, at) => at);
  const leaderOf = (at: number): number => {
    let top = at;
    while (leader[top] !== top) top = leader[top]!;
    leader[at] = top;
    return top;
  };
  const owner = new Map<string, number>();
  const inside = new Map<string, Set<number>>();
  const all = heads.map(pathsOf);
  for (const [at, files] of all.entries())
    for (const file of files) {
      const first = owner.get(file);
      if (first === undefined) owner.set(file, at);
      else leader[leaderOf(at)] = leaderOf(first);
      for (const folder of above(file)) {
        const known = inside.get(folder);
        if (known === undefined) inside.set(folder, new Set([at]));
        else known.add(at);
      }
    }
  for (const [file, at] of owner)
    for (const other of inside.get(file) ?? []) leader[leaderOf(other)] = leaderOf(at);
  const insideFolder = new Set([...ofFolder].flatMap(above));
  const isNearFolder = (file: string): boolean =>
    ofFolder.has(file) || insideFolder.has(file) || above(file).some((one) => ofFolder.has(one));
  const groups = new Map<number, number[]>();
  for (const at of heads.keys()) {
    const key = leaderOf(at);
    groups.set(key, [...(groups.get(key) ?? []), at]);
  }
  return [...groups.values()].map((members) => ({
    parts: members.map((at) => heads[at]!),
    isAlone:
      members.length === 1 &&
      heads[members[0]!]!.holds.size === 0 &&
      !all[members[0]!]!.some(isNearFolder),
  }));
}

/** Two names that are one file on a disk that does not tell capitals apart. */
function sameOnDisk(parts: readonly PartToJoin[]): ReadonlyMap<string, HeldPart> {
  const names = new Map<string, Map<string, Set<string>>>();
  for (const { id, changes } of parts)
    for (const { path: file, status } of changes) {
      if (status === "deleted") continue;
      const key = file.normalize("NFC").toLowerCase();
      const spelled = names.get(key) ?? new Map<string, Set<string>>();
      spelled.set(file, (spelled.get(file) ?? new Set()).add(id));
      names.set(key, spelled);
    }
  const held = new Map<string, HeldPart>();
  for (const spelled of names.values()) {
    if (spelled.size < 2) continue;
    const ids = [...new Set([...spelled.values()].flatMap((set) => [...set]))];
    for (const id of ids)
      held.set(id, {
        paths: [...spelled.keys()].sort(),
        with: ids.filter((other) => other !== id),
        withFolder: false,
        why: "these names are one file on this disk",
      });
  }
  return held;
}

/**
 * Joins the work of the parts, in the order they are given, on top of `now`. Work that has nothing to do with any other is put
 * together at once; parts that touch the same files go through git's own merge, one after the other. Where that finds a conflict, every part
 * of it stays out, and with it the parts that were built on them.
 */
export async function joinParts(input: {
  readonly top: string;
  /** What the folder has now. A descendant of the commit that the parts began from. */
  readonly now: string;
  /** What the folder has changed itself since then. */
  readonly ofFolder: ReadonlySet<string>;
  readonly parts: readonly PartToJoin[];
  /** Parts that cannot come in, known before. */
  readonly heldBefore?: ReadonlyMap<string, HeldPart>;
  readonly foldsCase?: boolean;
}): Promise<JoinedParts> {
  const { top, now, ofFolder, parts } = input;
  const byId = new Map(parts.map((part) => [part.id, part]));
  const held = new Map<string, HeldPart>([
    ...(input.foldsCase === true ? sameOnDisk(parts) : []),
    ...(input.heldBefore ?? []),
  ]);
  const hold = (id: string, one: HeldPart): void => {
    const known = held.get(id);
    held.set(
      id,
      known === undefined
        ? one
        : {
            paths: [...new Set([...known.paths, ...one.paths])].sort(),
            with: [...new Set([...known.with, ...one.with])],
            withFolder: known.withFolder || one.withFolder,
            why: known.why,
          },
    );
  };
  /** The groups that fit together, by their parts. */
  const done = new Map<string, readonly WorktreeChange[]>();
  for (;;) {
    // What a held part holds too can come in alone; what holds a held part cannot, unless its agent has settled the conflict.
    for (const part of parts) {
      const missing = [...part.holds].filter((id) => held.has(id) && !settles(part, held.get(id)!));
      if (missing.length > 0 && !held.has(part.id))
        hold(part.id, {
          paths: [],
          with: missing,
          withFolder: false,
          why: `it was built on ${missing.join(", ")}`,
        });
    }
    const free = parts.filter(({ id }) => !held.has(id));
    const settled = [...held].filter(([id]) => free.some((part) => part.holds.has(id)));
    // A part that is in another one comes in with that one.
    const heads = free.filter(({ id }) => !free.some((other) => other.holds.has(id)));
    const withHeld = (part: PartToJoin): readonly PartToJoin[] => [
      part,
      ...[...part.holds].flatMap((id) => byId.get(id) ?? []),
    ];
    const groups = groupsOf(
      heads,
      (part) => withHeld(part).flatMap(({ changes }) => changes.map((one) => one.path)),
      ofFolder,
    );
    // Each group by itself: a conflict in one of them is no work for the others, and what is known stays known.
    const results = await eachWithGit(groups, async ({ parts: members, isAlone }) => {
      if (isAlone) return { changes: members[0]!.changes };
      const key = members.map(({ id }) => id).join("\0");
      const known = done.get(key);
      if (known !== undefined) return { changes: known };
      let commit = now;
      const before: PartToJoin[] = [];
      for (const part of members) {
        const merged = await mergeInMemory(top, commit, part.tip);
        if ("tree" in merged) {
          commit = await commitTree(top, merged.tree, [commit, part.tip], MESSAGE);
          before.push(...withHeld(part));
          continue;
        }
        const others = before.filter(({ id }) => id !== part.id && !part.holds.has(id));
        const paths = inConflict(
          merged.paths,
          part.changes.map((one) => one.path),
          [...ofFolder, ...others.flatMap(({ changes }) => changes.map((one) => one.path))],
        );
        const isIn = ({ changes }: PartToJoin): boolean =>
          changes.some((one) => paths.some((file) => touches(one.path, file)));
        return {
          conflict: {
            paths,
            why: merged.why,
            // What the part itself holds and that stands in the conflict stays out with it: else it would win after all.
            own: [
              part.id,
              ...withHeld(part)
                .slice(1)
                .filter(isIn)
                .map(({ id }) => id),
            ],
            rivals: [...new Set(others.filter(isIn).map(({ id }) => id))],
            withFolder: paths.some((file) =>
              [...ofFolder].some((changed) => touches(changed, file)),
            ),
          },
        };
      }
      const changes = await changesBetween(top, now, commit);
      done.set(key, changes);
      return { changes };
    });
    const conflicts = results.flatMap((one) => ("conflict" in one ? [one.conflict!] : []));
    for (const { own, rivals, ...rest } of conflicts) {
      for (const id of own) hold(id, { ...rest, with: rivals });
      for (const id of rivals) hold(id, { ...rest, with: own });
    }
    if (conflicts.length > 0) continue;
    const joined = new Set(heads.flatMap((part) => withHeld(part).map(({ id }) => id)));
    for (const [id] of settled) held.delete(id);
    const commit =
      heads.length === 0
        ? now
        : await commitWith({
            top,
            from: now,
            changes: results.flatMap((one) => one.changes ?? []),
            parents: [now, ...heads.map(({ tip }) => tip)],
            message: MESSAGE,
          });
    return { commit, joined: parts.map(({ id }) => id).filter((id) => joined.has(id)), held };
  }
}

const MESSAGE = "omega: the work of a swarm";

/**
 * The paths of a conflict. Git gives a file a new name (`thing~1a2b`) where the other side has a folder of that name, so every
 * name that nobody has written counts as the paths that both sides have to do with.
 */
function inConflict(
  named: readonly string[],
  own: readonly string[],
  others: readonly string[],
): readonly string[] {
  const all = new Set([...own, ...others]);
  const known = named.filter((file) => all.has(file));
  if (known.length === named.length && known.length > 0) return known;
  const shared = own.filter((file) => others.some((other) => touches(file, other)));
  const paths = [...new Set([...known, ...shared])].sort();
  return paths.length > 0 ? paths : own;
}

/** Whether a part holds all the work of a conflict: then its agent has brought both sides together. */
const settles = (part: PartToJoin, conflict: HeldPart): boolean =>
  !conflict.withFolder &&
  conflict.with.length > 0 &&
  conflict.with.every((id) => part.holds.has(id));

const SAME_LINES = "the same lines were changed in two ways";

async function mergeInMemory(
  top: string,
  ours: string,
  theirs: string,
): Promise<
  { readonly tree: string } | { readonly paths: readonly string[]; readonly why: string }
> {
  const args = ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", ours, theirs];
  try {
    return { tree: (await git(top, args)).split("\0")[0]!.trim() };
  } catch (error) {
    const ofThem = async (): Promise<string[]> =>
      (await changesBetween(top, await gitLine(top, ["merge-base", ours, theirs]), theirs)).map(
        (change) => change.path,
      );
    if (!(error instanceof GitExecError) || error.exitCode !== 1)
      // Git before 2.38 cannot join without a checkout.
      return { paths: await ofThem(), why: `git could not join it (${firstLine(error)})` };
    const names = (await git(top, args, { allowedExitCodes: [1] })).split("\0").slice(1);
    const paths = [...new Set(names.filter((name) => name !== ""))].sort();
    return { paths: paths.length > 0 ? paths : await ofThem(), why: SAME_LINES };
  }
}

export const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200);

/** A folder that work is brought into. */
export interface TargetFolder {
  /** The top of the repository, for git. */
  readonly top: string;
  readonly folder: string;
  /** Where the folder lies in the repository: `""` at its top, else `sub/`. */
  readonly prefix: string;
}

/** What the folder has now at the paths that the work wants to change. */
export interface FolderNow {
  /** The commit that the work began from, with what the folder has at these paths now. */
  readonly commit: string;
  readonly changed: ReadonlySet<string>;
  /** Paths where nothing may be written, with why. */
  readonly blocked: ReadonlyMap<string, string>;
  /** Files whose text git stores with other line ends. */
  readonly hasReturns: ReadonlySet<string>;
}

const placeIn = ({ folder, prefix }: TargetFolder, file: string): string | undefined =>
  file.startsWith(prefix) && file.length > prefix.length
    ? path.join(folder, ...file.slice(prefix.length).split("/"))
    : undefined;

/**
 * Why nothing may be written at this place: something else than a folder stands on the way to it. A file that the work itself
 * takes away (`goes`) is not in the way.
 */
async function whatIsOnTheWay(
  folder: string,
  place: string,
  goes: (place: string) => boolean,
): Promise<string | undefined> {
  const parts = path.relative(folder, path.dirname(place)).split(path.sep).filter(Boolean);
  let at = folder;
  for (const part of parts) {
    at = path.join(at, part);
    const found = await lstat(at).catch(() => undefined);
    if (found === undefined) return undefined;
    if (found.isSymbolicLink()) return "a folder on the way to it is a link in your folder";
    if (!found.isDirectory())
      return goes(at) ? undefined : "a file stands where its folder would be";
  }
  return undefined;
}

export async function folderNow(
  target: TargetFolder,
  base: string,
  paths: readonly string[],
): Promise<FolderNow> {
  const { top } = target;
  const files = [...new Set(paths)].sort();
  const before = new Map<string, { readonly mode: string; readonly blob: string }>();
  for (const entry of (await git(top, ["ls-tree", "-r", "-z", "--full-tree", base])).split("\0")) {
    const [, mode, blob, file] = /^(\d+) \w+ (\w+)\t(.+)$/su.exec(entry) ?? [];
    if (file !== undefined) before.set(file, { mode: mode!, blob: blob! });
  }
  const tellsMode =
    (await gitLine(top, ["config", "--type=bool", "--default=true", "core.fileMode"])) !== "false";
  const blocked = new Map<string, string>();
  const found: { file: string; place: string; mode: string }[] = [];
  const now = new Map<string, WorktreeChange>();
  const none = "0".repeat(base.length);
  const gone = (file: string): void => {
    if (before.has(file)) now.set(file, { path: file, status: "deleted", mode: "0", blob: none });
  };
  const places = new Set(files.map((file) => placeIn(target, file)));
  for (const file of files) {
    const place = placeIn(target, file);
    if (place === undefined) {
      blocked.set(file, "it lies outside the open folder");
      continue;
    }
    const inTheWay = await whatIsOnTheWay(target.folder, place, (one) => places.has(one));
    if (inTheWay !== undefined) {
      blocked.set(file, inTheWay);
      continue;
    }
    const own = await lstat(place).catch(() => undefined);
    if (own === undefined) gone(file);
    else if (own.isSymbolicLink()) {
      const blob = await gitLine(top, ["hash-object", "-w", "--no-filters", "--stdin"], {
        input: await readlink(place),
      });
      const was = before.get(file);
      if (was?.blob !== blob || was.mode !== IS_LINK)
        now.set(file, { path: file, status: "changed", mode: IS_LINK, blob });
    } else if (own.isDirectory() && [...before.keys()].some((one) => one.startsWith(`${file}/`))) {
      // The work makes a file of a folder. It goes with its last file, or the file is not written.
    } else if (!own.isFile()) blocked.set(file, "something that is no file stands there");
    else if (/[\r\n]/u.test(place)) blocked.set(file, "its name has a line break");
    else {
      const was = before.get(file)?.mode;
      const isProgram = (own.mode & 0o111) !== 0;
      const mode = tellsMode || was === undefined ? (isProgram ? "100755" : "100644") : was;
      found.push({ file, place, mode });
    }
  }
  const hasReturns = new Set<string>();
  if (found.length > 0) {
    const asTheyAre = (
      await git(top, ["hash-object", "-w", "--no-filters", "--stdin-paths"], {
        input: `${found.map(({ place }) => place).join("\n")}\n`,
      })
    )
      .trim()
      .split("\n");
    await eachWithGit([...found.entries()], async ([at, { file, place, mode }]) => {
      const was = before.get(file);
      let blob = asTheyAre[at]!;
      if (was?.blob !== blob) {
        // As git would store it: the line ends of the file can be other ones.
        const stored = await gitLine(top, ["hash-object", "-w", `--path=${file}`, "--", place]);
        if (stored !== blob) hasReturns.add(file);
        blob = stored;
      }
      if (was?.blob !== blob || was.mode !== mode)
        now.set(file, {
          path: file,
          status: was === undefined ? "added" : "changed",
          mode,
          blob,
        });
    });
  }
  const changed = files.flatMap((file) => now.get(file) ?? []);
  const commit =
    changed.length === 0
      ? base
      : await commitWith({
          top,
          from: base,
          changes: changed,
          parents: [base],
          message: "omega: the folder as it is now",
        });
  return { commit, changed: new Set(now.keys()), blocked, hasReturns };
}

/** What came of writing the files. */
export interface WrittenFiles {
  readonly written: readonly WorktreeChange[];
  /** Files that could not be written, with why. The folder keeps what it had there. */
  readonly failed: readonly { readonly path: string; readonly why: string }[];
}

/**
 * Writes the changes into the folder. Every file is made beside its place first and then put there, so that a full disk stops it
 * before anything has changed, and nobody ever reads half a file.
 */
export async function writeInto(input: {
  readonly target: TargetFolder;
  readonly changes: readonly WorktreeChange[];
  /** The blob with the bytes that the agent left, where git stores the file in another form. */
  readonly asLeft: (change: WorktreeChange) => string | undefined;
  readonly hasReturns: ReadonlySet<string>;
}): Promise<WrittenFiles> {
  const { target, changes, asLeft, hasReturns } = input;
  const ready: { change: WorktreeChange; place: string; made?: string }[] = [];
  const failed: { path: string; why: string }[] = [];
  await eachWithGit(changes, async (change) => {
    const place = placeIn(target, change.path)!;
    if (change.status === "deleted") {
      ready.push({ change, place });
      return;
    }
    const made = path.join(folderAbove(place), `.omega-${randomUUID()}.tmp`);
    try {
      if (change.mode === IS_REPOSITORY) throw new Error("it is a repository of its own");
      const blob = asLeft(change);
      const bytes = Buffer.from(
        await git(target.top, ["cat-file", "blob", blob ?? change.blob], { encoding: "latin1" }),
        "latin1",
      );
      const text =
        blob === undefined && hasReturns.has(change.path) ? await withReturns(bytes, place) : bytes;
      if (change.mode === IS_LINK) await symlink(text.toString("utf8"), made);
      else {
        const had = await lstat(place).catch(() => undefined);
        const isProgram = change.mode === "100755";
        await writeFile(made, text, { flag: "wx", mode: isProgram ? 0o777 : 0o666 });
        if (had?.isFile() === true && ((had.mode & 0o111) !== 0) === isProgram)
          await chmod(made, had.mode & 0o777);
      }
      ready.push({ change, place, made });
    } catch (error) {
      await rm(made, { force: true }).catch(() => undefined);
      failed.push({ path: change.path, why: firstLine(error) });
    }
  });
  if (failed.length > 0) {
    for (const { made } of ready)
      if (made !== undefined) await rm(made, { force: true }).catch(() => undefined);
    return { written: [], failed: sortedByPath(failed) };
  }
  const written: WorktreeChange[] = [];
  const isGone = ({ change }: { readonly change: WorktreeChange }): boolean =>
    change.status === "deleted";
  for (const { change, place } of ready.filter(isGone)) {
    try {
      await unlink(place);
      written.push(change);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") written.push(change);
      else failed.push({ path: change.path, why: firstLine(error) });
    }
  }
  // As git does it: a folder goes with the last file in it.
  for (const { place } of ready.filter(isGone))
    for (let at = path.dirname(place); at !== target.folder; at = path.dirname(at))
      if (
        !(await rmdir(at).then(
          () => true,
          () => false,
        ))
      )
        break;
  for (const { change, place, made } of ready.filter((one) => !isGone(one))) {
    try {
      await mkdir(path.dirname(place), { recursive: true });
      await rename(made!, place);
      written.push(change);
    } catch (error) {
      await rm(made!, { force: true }).catch(() => undefined);
      failed.push({ path: change.path, why: firstLine(error) });
    }
  }
  return { written: sortedByPath(written), failed: sortedByPath(failed) };
}

/** The nearest folder that is there: what is made in it can be moved to its place in one step. */
function folderAbove(place: string): string {
  let at = path.dirname(place);
  while (lstatSync(at, { throwIfNoEntry: false })?.isDirectory() !== true) at = path.dirname(at);
  return at;
}

const sortedByPath = <One extends { readonly path: string }>(all: readonly One[]): readonly One[] =>
  [...all].sort((one, other) => (one.path < other.path ? -1 : 1));

/** Joined text with the line ends that the file has in the folder. Throws where the file has both kinds. */
async function withReturns(joined: Buffer, place: string): Promise<Buffer> {
  const own = (await readFile(place)).toString("latin1");
  if (own.replace(/\r\n/gu, "").includes("\n") || !own.includes("\r\n"))
    throw new Error("git stores it in another form than it has in your folder");
  return Buffer.from(joined.toString("latin1").replace(/\r?\n/gu, "\r\n"), "latin1");
}

/**
 * Saves what lies between two commits as one patch in the project's own folder for such patches. It is named only when it is
 * proven: applied to `from` it gives `to`.
 */
export async function savePatchOf(input: {
  readonly top: string;
  readonly workspaceRoot: string;
  readonly from: string;
  readonly to: string;
  readonly name: string;
}): Promise<string | undefined> {
  const { top, workspaceRoot, from, to, name } = input;
  let file: string | undefined;
  try {
    const folder = containedWorkspaceDir(workspaceRoot, [".omega", "background-recovery"]);
    if (folder === undefined) return undefined;
    ensureOmegaDirGitignore(path.join(workspaceRoot, ".omega"));
    file = path.join(folder, `${name}-${randomUUID()}.patch`);
    if (existsSync(file)) return undefined;
    // Git writes the file itself: read as text here, a Latin-1 file would lose its bytes.
    await git(top, [
      "diff-tree",
      "-r",
      "-p",
      "--binary",
      "--full-index",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--no-renames",
      "-U3",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      `--output=${file}`,
      from,
      to,
    ]);
    await chmod(file, 0o600);
    const whole = await gitLine(top, ["rev-parse", `${to}^{tree}`]);
    const proven = await withOwnIndex(async (env) => {
      await git(top, ["read-tree", from], { env });
      await git(
        top,
        ["apply", "--cached", "--whitespace=nowarn", "--no-ignore-whitespace", file!],
        { env },
      );
      return gitLine(top, ["write-tree"], { env });
    });
    if (proven === whole) return file;
  } catch {
    // The branch still holds the work.
  }
  if (file !== undefined) await rm(file, { force: true }).catch(() => undefined);
  return undefined;
}
