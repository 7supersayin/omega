/**
 * The versions of omega kept inside one global npm install, and the one a new start runs.
 *
 * npm makes `<prefix>/lib/node_modules/<package>` ("npm's copy") and the link `<prefix>/bin/omega`. An update that must
 * not touch a running omega puts its tested copy in `<npm's copy>/.omega-ready/<version>-<random>/`, laid out as npm
 * filled it, and points the link at it in one step. The link alone says what a new start runs; a ready copy it does not
 * name is just disk space. Because the copies are inside npm's folder and the link keeps pointing into it, npm stays in
 * charge: `npm i -g`, `npm update -g` and `npm uninstall -g` replace or remove all of it.
 *
 * On Windows npm makes no such link. There the file `.omega-ready/use` says what a new start runs, and npm's own copy reads it
 * (use-file.ts). {@link StartPointer} is what the two have in common; `before` holds the text of either.
 *
 * A ready copy keeps what the link said before it (`before`). When it does not start twice in a row, its launcher puts
 * that back by itself and marks the copy as broken (scripts/launcher-env-file.mjs).
 *
 * Every omega process leaves `.omega-sessions/<pid>` in the copy it runs from (scripts/launcher-env-file.mjs,
 * session-marker.ts). A ready copy is removed only when it is omega's own, the link does not name it, it is not the
 * version before the linked one, it was left more than ten minutes ago, and no process uses it.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  chmodSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { regExpExec } from "../own-fields.js";
import { ON_WINDOWS } from "../own-programs.js";
import { markerDirs } from "../session-marker.js";
import { isNewerVersion } from "./release-source.js";
import {
  canBeNamed,
  clearHalfWritten,
  isInProfile,
  move,
  nameInUse,
  plainStart,
  hasStarter,
  putUse,
  usedCopy,
  useCopy,
  useText,
} from "./use-file.js";

export const READY_DIR = ".omega-ready";
const LAUNCHER = "omega-launch.cjs";
/** The file that proves a staging or ready directory is omega's. */
export const COPY_MARK = "owner";
const RETIRED_MARK = "retired";
/** What the link said before it named this copy: read by the launcher of the copy when it does not start. */
export const BEFORE_FILE = "before";
/** The launcher leaves it in a copy that did not start twice in a row. */
export const BROKEN_MARK = "broken";
const COPY_MARK_TEXT = "omega update staging directory";
const READY_NAME = /^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-[A-Za-z0-9]{6}$/u;
/** A start that read the link just before it moved has its marker in place long before this. */
const RETIRED_AGE_MS = 10 * 60 * 1000;

/** The package directory of a global npm install, or of a directory npm filled with `--prefix`. */
export function npmPackageDir(prefix: string, packageName: string): string {
  return path.join(prefix, ...(ON_WINDOWS ? [] : ["lib"]), "node_modules", packageName);
}

/** `packageDir` itself, or npm's copy when it is a ready copy inside it. */
export function npmCopyOf(packageDir: string, packageName: string): string {
  const inside = npmPackageDir(".", packageName).split(path.sep);
  const root = path.resolve(packageDir, ...inside.map(() => ".."));
  const kept = path.dirname(root);
  return path.basename(kept) === READY_DIR && npmPackageDir(root, packageName) === packageDir
    ? path.dirname(kept)
    : packageDir;
}

/**
 * The path to write into a service file or a plan for an omega that runs from `entry`: a ready copy goes away after a
 * later update, and npm's own copy stays at the version npm installed. So the install's own command stands in for both,
 * and the service runs the newest version after each restart.
 */
export function lastingEntry(entry: string): string {
  if (ON_WINDOWS) {
    const [npmCopy = entry, kept] = path.dirname(entry).split(`${path.sep}${READY_DIR}${path.sep}`);
    return kept !== undefined || hasStarter(npmCopy) ? path.join(npmCopy, LAUNCHER) : entry;
  }
  const [, prefix, packageName] =
    regExpExec(
      /^(.*?)\/lib\/node_modules\/((?:@[^/]+\/)?[^/]+)\/(?:\.omega-ready\/.*\/)?omega\.mjs$/u,
      entry,
    ) ?? [];
  if (prefix === undefined || packageName === undefined) return entry;
  const command = path.join(prefix, "bin", "omega");
  const isReady = entry.includes(`/${READY_DIR}/`);
  return isReady || linkedCopy(prefix, packageName) !== undefined ? command : entry;
}

export function manifestOf(dir: string): {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly optionalDependencies?: unknown;
} {
  try {
    const value = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as unknown;
    return value !== null && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/**
 * What says which copy a new start runs: npm's link, and on Windows the file `use`, which npm's own copy reads. An empty text
 * stands for npm's own copy there.
 */
interface StartPointer {
  /** The file that starts omega: running it shows whether the right copy comes up. */
  readonly bin: string;
  /** Undefined when it is not one that npm or omega made. */
  readonly read: () => string | undefined;
  readonly put: (text: string) => void;
  readonly name: (copy: KeptCopy, command: string, isBack: boolean) => void;
  /** The package directory that a text of it names. */
  readonly dirOf: (text: string) => string;
}

function startPointer(prefix: string, packageName: string): StartPointer {
  const live = npmPackageDir(prefix, packageName);
  if (ON_WINDOWS)
    return {
      bin: path.join(live, LAUNCHER),
      read: () => useText(live),
      put: (text) => putUse(live, text),
      name: ({ root }, _command, isBack) =>
        useCopy(live, root === undefined ? undefined : path.basename(root), isBack),
      dirOf: (text) => {
        const name = nameInUse(text);
        return name === undefined
          ? live
          : npmPackageDir(path.join(live, READY_DIR, name), packageName);
      },
    };
  const bin = path.join(prefix, "bin", "omega");
  return {
    bin,
    read: () => linkText(bin),
    put: (text) => replaceLink(bin, text),
    name: (_copy, command) => replaceLink(bin, path.relative(path.dirname(bin), command)),
    dirOf: (text) => path.dirname(path.resolve(path.dirname(bin), text)),
  };
}

/** Does a new start run the copy in `root`, whether or not it can? */
export const isNamed = (root: string, prefix: string, packageName: string): boolean =>
  startPointer(prefix, packageName).read()?.includes(path.basename(root)) === true;

/** The package directory a new start of omega runs, when it is this package's; undefined when it is something else. */
export function linkedCopy(prefix: string, packageName: string): string | undefined {
  if (ON_WINDOWS) {
    const live = npmPackageDir(prefix, packageName);
    if (useText(live) === undefined) return undefined;
    const name = usedCopy(live);
    const dir =
      name === undefined ? live : npmPackageDir(path.join(live, READY_DIR, name), packageName);
    return manifestOf(dir).name === packageName ? dir : undefined;
  }
  try {
    const live = realpathSync(npmPackageDir(prefix, packageName));
    let dir = path.dirname(realpathSync(path.join(prefix, "bin", "omega")));
    while (dir === live || dir.startsWith(live + path.sep)) {
      if (manifestOf(dir).name === packageName) return dir;
      dir = path.dirname(dir);
    }
  } catch {
    // no command, or not one we can read
  }
  return undefined;
}

/** The version a new start of omega runs in this npm install; undefined when it cannot be told. */
export function startVersionOf(prefix: string, packageName: string): string | undefined {
  const { version } = manifestOf(
    linkedCopy(prefix, packageName) ?? npmPackageDir(prefix, packageName),
  );
  return typeof version === "string" ? version : undefined;
}

export interface KeptCopy {
  readonly version: string;
  /** The directory npm filled; undefined for npm's own copy. */
  readonly root?: string;
  readonly packageDir: string;
  /** Its launcher found that it does not start on this computer. */
  readonly broken?: true;
}

/** The ready copies of this install, whether or not the link names one. */
export function readyCopies(
  prefix: string,
  packageName: string,
): readonly (KeptCopy & { readonly root: string })[] {
  const dir = path.join(npmPackageDir(prefix, packageName), READY_DIR);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const root = path.join(dir, name);
    if (regExpExec(READY_NAME, name) === null || !isOurs(root)) return [];
    const packageDir = npmPackageDir(root, packageName);
    const manifest = manifestOf(packageDir);
    // A copy whose manifest is gone is half removed: keep it listed so the clean-up finishes it.
    const version = typeof manifest.version === "string" ? manifest.version : "";
    const broken = existsSync(path.join(root, BROKEN_MARK));
    return [{ root, packageDir, version, ...(broken ? { broken: true as const } : {}) }];
  });
}

/** The copy of `version` that is already on this computer: npm's own first, then a ready one. */
export function keptCopyOf(
  prefix: string,
  packageName: string,
  version: string,
): KeptCopy | undefined {
  const own = npmPackageDir(prefix, packageName);
  const { name, version: has } = manifestOf(own);
  if (name === packageName && has === version) return { version, packageDir: own };
  return readyCopies(prefix, packageName).find(
    (copy) => copy.version === version && copy.broken !== true,
  );
}

function sameDir(a: string, b: string): boolean {
  try {
    return a === b || realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function isOurs(root: string): boolean {
  try {
    const stat = lstatSync(root);
    return (
      stat.isDirectory() &&
      (ON_WINDOWS ? isInProfile(root) : stat.uid === process.getuid?.()) &&
      readFileSync(path.join(root, COPY_MARK), "utf8").startsWith(COPY_MARK_TEXT)
    );
  } catch {
    return false;
  }
}

/**
 * Remove a staging or ready directory. Its manifest goes first: stopped half way, it is no version any more that a
 * rollback could put back in use. Its marks go last, so the next clean-up still knows it as omega's and goes on.
 */
export function removeCopy(root: string, packageName: string): void {
  const packageDir = npmPackageDir(root, packageName);
  rmSync(path.join(packageDir, "package.json"), { force: true });
  syncDir(packageDir);
  const rest = readdirSync(root).filter((name) => name !== COPY_MARK && name !== RETIRED_MARK);
  if (rest.map((name) => removeTree(path.join(root, name))).every(Boolean))
    rmSync(root, { recursive: true, force: true });
}

/**
 * Delete `dir` as far as this account may, and say whether all of it is gone. One refused entry does not keep the rest.
 * Links go with `unlinkSync`, which never looks at what they point to: since Node 24 `rmSync` does, and leaves a link
 * to a folder, or to nothing, where it is.
 */
export function removeTree(dir: string): boolean {
  if (linkText(dir) !== undefined) return attempt(() => unlinkSync(dir));
  try {
    // On Windows a virus scanner or an indexer can hold a file for a moment.
    rmSync(dir, { recursive: true, force: true, maxRetries: ON_WINDOWS ? 5 : 0, retryDelay: 100 });
    return true;
  } catch {
    // something in it may not be read or deleted: go on entry by entry
  }
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) removeTree(full);
      else attempt(() => unlinkSync(full));
    }
  } catch {
    // a directory that cannot be read can still be deleted when it is empty
  }
  return attempt(() => rmdirSync(dir));
}

/** Run `action`; false when it failed. */
export function attempt(action: () => void): boolean {
  try {
    action();
    return true;
  } catch {
    return false;
  }
}

export function linkText(file: string): string | undefined {
  try {
    return readlinkSync(file);
  } catch {
    return undefined;
  }
}

/** The file that starts the omega in `packageDir`, as its manifest names it. */
export function commandOf(packageDir: string): string | undefined {
  const { bin } = manifestOf(packageDir) as { readonly bin?: unknown };
  const named =
    typeof bin === "string"
      ? bin
      : (bin as Readonly<Record<string, unknown>> | null | undefined)?.["omega"];
  return typeof named === "string" ? path.join(packageDir, named) : undefined;
}

/** Point the symlink `file` at `target` in one step, so the command is never missing. */
export function replaceLink(file: string, target: string): void {
  const next = `${file}.omega-update-${process.pid}`;
  mkdirSync(path.dirname(file), { recursive: true });
  attempt(() => unlinkSync(next)); // one that an update with the same process id left behind
  symlinkSync(target, next);
  renameSync(next, file);
}

/** Make a change inside `dir` reach the disk before what depends on it. Not every file system can; then it is skipped. */
export function syncDir(dir: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // no way to sync a directory here
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The folders an update writes to put a new copy beside the old one: the omega command's (npm's link), and npm's copy. */
export function besideFolders(prefix: string, packageName: string): readonly string[] {
  const live = npmPackageDir(prefix, packageName);
  const ready = path.join(live, READY_DIR);
  return [...(ON_WINDOWS ? [] : [path.join(prefix, "bin")]), existsSync(ready) ? ready : live];
}

/**
 * May an update put a new version beside npm's own copy, so that the open windows keep every file they have? On Windows it
 * needs a copy that can start it, and a version in `stagedDir` that can be started so (use-file.ts).
 */
export function canGoBeside(
  prefix: string,
  packageName: string,
  env: NodeJS.ProcessEnv,
  writable: (dir: string) => boolean,
  platform: NodeJS.Platform = process.platform,
  stagedDir?: string,
): boolean {
  if (platform === "win32") {
    if (plainStart(npmPackageDir(prefix, packageName), env) !== undefined) return false;
    if (stagedDir !== undefined && !canBeNamed(stagedDir)) return false;
  }
  return besideFolders(prefix, packageName).every((dir) => writable(dir));
}

/** Move a filled and tested staging directory in among the ready copies. */
export function keepAsReady(
  staging: string,
  prefix: string,
  packageName: string,
  version: string,
): KeptCopy & { readonly root: string } {
  const live = npmPackageDir(prefix, packageName);
  const mode = statSync(live).mode & 0o777;
  const dir = path.join(live, READY_DIR);
  if (!existsSync(dir)) {
    mkdirSync(dir, { mode });
    chmodSync(dir, statSync(dir).mode | mode); // the umask can take the group's right to write, which npm's folder gives
  }
  chmodSync(staging, mode); // made with 0700, and a second user of this prefix must be able to start it
  const root = path.join(dir, `${version}-${staging.slice(-6)}`);
  move(staging, root);
  syncDir(dir);
  return { version, root, packageDir: npmPackageDir(root, packageName) };
}

/**
 * Let new starts run `copy`: point `<prefix>/bin/omega` at it, or name it in `use`, and check that omega answers with its
 * version. When it does not, all is put back as it was. Returns why it could not be done, or undefined; `broken` says that
 * the copy itself was tried and did not start. `isBack`: a person goes back to it.
 */
export function startWith(
  copy: KeptCopy,
  prefix: string,
  packageName: string,
  probe: (bin: string) => string | undefined,
  isBack = false,
): { readonly why: string; readonly broken: boolean } | undefined {
  const start = startPointer(prefix, packageName);
  const { bin } = start;
  const before = start.read();
  const old = linkedCopy(prefix, packageName);
  const command = commandOf(copy.packageDir);
  if (before === undefined || old === undefined || command === undefined)
    return {
      why: ON_WINDOWS
        ? "another program holds a file that says which version starts"
        : `${bin} is not the link npm made for this install`,
      broken: false,
    };
  try {
    if (copy.root !== undefined) {
      rmSync(path.join(copy.root, RETIRED_MARK), { force: true });
      if (!sameDir(old, copy.packageDir)) writeFileSync(path.join(copy.root, BEFORE_FILE), before);
    }
    start.name(copy, command, isBack);
    const reported = probe(bin);
    if (reported !== copy.version) {
      start.put(before);
      return {
        why: `the new copy did not start from its place (it reported ${reported ?? "no version"})`,
        broken: true,
      };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "failed";
    return { why: `the omega command ${bin} could not be changed (${code})`, broken: false };
  }
  attempt(() => rmdirSync(markerDirs(copy.packageDir)[0]!)); // the tests above were no start (unstartedCopy)
  syncDir(path.dirname(bin));
  for (const left of readyCopies(prefix, packageName))
    if (sameDir(left.packageDir, old) && !sameDir(old, copy.packageDir)) markRetired(left.root);
  return undefined;
}

function markRetired(root: string, isRetired = true): void {
  const mark = path.join(root, RETIRED_MARK);
  try {
    if (isRetired) writeFileSync(mark, "");
    else rmSync(mark, { force: true });
  } catch {
    // the next clean-up does it
  }
}

/**
 * The package directories of the version a new start runs and of the one that was in use before it. Undefined when that
 * cannot be read now. On Windows the name counts, not whether that version could start: another program can hold a file of it.
 */
function copiesToKeep(
  prefix: string,
  packageName: string,
): readonly [linked: string, before?: string] | undefined {
  const start = startPointer(prefix, packageName);
  const text = start.read();
  const linked =
    ON_WINDOWS && text !== undefined ? start.dirOf(text) : linkedCopy(prefix, packageName);
  if (linked === undefined) return undefined;
  if (sameDir(linked, npmPackageDir(prefix, packageName))) return [linked];
  const root = readyCopies(prefix, packageName).find((copy) =>
    sameDir(copy.packageDir, linked),
  )?.root;
  if (root === undefined) return undefined;
  try {
    return [linked, start.dirOf(readFileSync(path.join(root, BEFORE_FILE), "utf8"))];
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [linked] : undefined;
  }
}

/** The ready copy a new start runs, when nobody has started it yet: each start leaves the folder of its session marker there. */
export function unstartedCopy(
  prefix: string,
  packageName: string,
): (KeptCopy & { readonly root: string }) | undefined {
  const linked = linkedCopy(prefix, packageName);
  return readyCopies(prefix, packageName).find(
    ({ packageDir }) =>
      linked !== undefined &&
      sameDir(packageDir, linked) &&
      !existsSync(markerDirs(packageDir)[0]!),
  );
}

/**
 * Let new starts run the version before `version` again, when that one is ready and nobody has started it. False when it
 * was started, or when the version before is no older one: then a person went back to it.
 */
export function leaveUnstarted(
  prefix: string,
  packageName: string,
  version: string,
  inUse: (packageDir: string) => boolean,
): boolean {
  const copy = unstartedCopy(prefix, packageName);
  if (copy?.version !== version || inUse(copy.packageDir)) return false;
  const start = startPointer(prefix, packageName);
  const before = copiesToKeep(prefix, packageName)?.[1];
  const kept = readyCopies(prefix, packageName).find(
    ({ packageDir, broken }) =>
      before !== undefined && sameDir(packageDir, before) && broken !== true,
  );
  const packageDir = kept?.packageDir ?? npmPackageDir(prefix, packageName);
  const command = commandOf(packageDir);
  const { version: has } = manifestOf(packageDir);
  if (command === undefined || typeof has !== "string" || !isNewerVersion(has, version))
    return false;
  start.name(kept ?? { version: has, packageDir }, command, true);
  syncDir(path.dirname(start.bin));
  markRetired(copy.root);
  return true;
}

/**
 * Remove the ready copies nothing needs any more. Returns how many are left beside the one a new start runs and the one
 * before it: those that open windows still use, or that were left a moment ago.
 */
export function removeOldCopies(
  prefix: string,
  packageName: string,
  inUse: (packageDir: string) => boolean,
): number {
  if (ON_WINDOWS) clearHalfWritten(npmPackageDir(prefix, packageName));
  const [linked, before] = copiesToKeep(prefix, packageName) ?? [];
  let left = 0;
  for (const copy of readyCopies(prefix, packageName)) {
    if (linked !== undefined && sameDir(copy.packageDir, linked)) {
      markRetired(copy.root, false);
      continue;
    }
    if (before !== undefined && sameDir(copy.packageDir, before) && copy.broken !== true) continue;
    // What cannot be read may name any copy.
    if (linked === undefined || inUse(copy.packageDir)) {
      left += 1;
      continue;
    }
    try {
      const since = statSync(path.join(copy.root, RETIRED_MARK), {
        throwIfNoEntry: false,
      })?.mtimeMs;
      if (since === undefined) markRetired(copy.root);
      if (since === undefined || Date.now() - since < RETIRED_AGE_MS) {
        left += 1;
        continue;
      }
      removeCopy(copy.root, packageName);
    } catch {
      left += 1;
    }
  }
  return left;
}
