/**
 * Windows: which version a new start of omega runs. npm makes no link there that an update could point at another copy, so
 * npm's own copy starts the one that `.omega-ready/use` names (scripts/launcher-starter.mjs). That copy can be older than
 * this file by years, so the form of `use` never changes.
 *
 * Two ways lead back to npm's own copy: OMEGA_PLAIN_START=1 for one start, and `omega update --plain on` for all of them.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { connectBaseHomeDir } from "../connect/store.js";
import { regExpExec, regExpTest } from "../own-fields.js";
import { ON_WINDOWS } from "../own-programs.js";

const READY_DIR = ".omega-ready";
const USE_FILE = "use";
const LAUNCHER = "omega-launch.cjs";
/** The first line of the starter: a launcher without it always runs its own copy. */
const STARTER_MARK = "// --- starter v1 ---";
/**
 * A launcher with it gives the start back when its version does not come up twice in a row. Without it a damaged version beside
 * npm's copy would be tried at every start, and nothing would come up.
 */
const GIVES_BACK_MARK = "goBackOnWindows";
/** In the home folder of omega: `omega update --plain on` made it. */
export const PLAIN_START_FILE = "plain-start";
export const PLAIN_START_FLAG = "--plain";
const FORM = /^omega-use-v1\n((\d+\.\d+\.\d+)-[A-Za-z0-9]{6})\n([0-9a-f]{64})\n(back\n)?$/;
/** A name that {@link FORM} can hold. A version with a label, such as 2.0.0-rc.1, never lies beside npm's copy on Windows. */
const CAN_BE_USED = /^\d+\.\d+\.\d+-[A-Za-z0-9]{6}$/u;

/** The profile folder of this person. Asked of the system, as the starter does: USERPROFILE can name any folder. */
function profileFolder(): string {
  try {
    return userInfo().homedir;
  } catch {
    return ""; // it cannot be told, so nothing lies in it
  }
}

/**
 * The package inside the ready copy `name`; undefined when it may not be used from there. It has to lie in npm's own folder,
 * with no link on the way, and that folder in the profile of the person who starts it: elsewhere another user of the computer
 * could have put it there, and Node cannot say on Windows whose a folder is.
 */
function packageBeside(npmCopy: string, name: string, home: string): string | undefined {
  const modules = npmCopy.lastIndexOf(`${path.sep}node_modules${path.sep}`);
  if (modules < 0) return undefined;
  const copy = path.join(npmCopy, READY_DIR, name, npmCopy.slice(modules + 1));
  const isInPlace =
    real(copy) === path.join(real(npmCopy), path.relative(npmCopy, copy).toLowerCase());
  return isInPlace && real(copy).startsWith(real(home) + path.sep) ? copy : undefined;
}

const sumOf = (packageDir: string): string =>
  createHash("sha256")
    .update(readFileSync(path.join(packageDir, "package.json")))
    .update(readFileSync(path.join(packageDir, LAUNCHER)))
    .digest("hex");

const versionIn = (packageDir: string): { readonly name: unknown; readonly version: string } =>
  JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));

/** `1.15.2` as a number that grows with it, as the starter counts. */
const rank = (version: string): number =>
  version
    .split(".")
    .slice(0, 3)
    .reduce((all, part) => all * 1e5 + Number.parseInt(part, 10), 0);

/**
 * `omega update --plain on|off`: whether new starts run npm's own copy, whatever an update puts beside it. The text to print
 * and the exit code. `npmCopy` is undefined where no such copy starts another one.
 */
export function switchPlainStart(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  npmCopy: string | undefined,
): readonly [string, number] {
  const choice = args[1];
  if (args.length !== 2 || (choice !== "on" && choice !== "off"))
    return [`omega update — say on or off: omega update ${PLAIN_START_FLAG} on\n`, 2];
  if (npmCopy === undefined)
    return [
      `omega update — ${PLAIN_START_FLAG} is only for an install by npm on Windows. Nothing was changed.\n`,
      1,
    ];
  const file = path.join(connectBaseHomeDir(env), PLAIN_START_FILE);
  try {
    if (choice === "on") {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, "", { mode: 0o600 });
      putUse(npmCopy, "");
    } else rmSync(file, { force: true });
  } catch (error) {
    if (choice === "on") rmSync(file, { force: true });
    const { code = "failed", path: at = file } = error as NodeJS.ErrnoException;
    return [`omega update — could not write ${at} (${code}). Nothing was changed.\n`, 1];
  }
  const { version } = versionIn(npmCopy);
  return [
    choice === "on"
      ? `omega update — from now on omega starts the copy that npm installed (omega ${version}). omega update replaces that copy when you run it, and nothing is updated by itself.\n`
      : "omega update — from now on an update puts the new version beside the one that npm installed, and the next start runs it.\n",
    0,
  ];
}

/** The real path of `dir`, to compare: Windows does not tell small letters from capitals. */
const real = (dir: string): string => realpathSync.native(dir).toLowerCase();

/** Does `dir` lie in the profile of this person, where no other user of the computer may write? */
export function isInProfile(dir: string, home = profileFolder()): boolean {
  try {
    return real(dir).startsWith(real(home) + path.sep);
  } catch {
    return false;
  }
}

/**
 * For `omega doctor` on Windows: what a new start runs, where that is not simply npm's own copy, or why an update cannot go
 * beside that copy. Undefined elsewhere, and where nothing needs a word.
 */
export function startNote(
  env: NodeJS.ProcessEnv,
  entry: string | undefined = process.argv[1],
): string | undefined {
  if (!ON_WINDOWS || entry === undefined || path.basename(entry) !== "omega.mjs") return undefined;
  const [npmCopy = ""] = path.dirname(entry).split(`${path.sep}${READY_DIR}${path.sep}`);
  const at = npmCopy.lastIndexOf(`${path.sep}node_modules${path.sep}`);
  if (at < 0 || isOfProject(npmCopy.slice(0, at))) return undefined;
  try {
    const own = `npm's own copy (omega ${versionIn(npmCopy).version})`;
    const why = plainStart(npmCopy, env);
    if (why !== undefined)
      return `${own}. An update cannot go beside it, because ${why}: close your Omega windows before you run omega update`;
    const name = usedCopy(npmCopy);
    if (name !== undefined)
      return `omega ${name.slice(0, -7)}, beside ${own}; omega update ${PLAIN_START_FLAG} on goes back to npm's`;
    return useText(npmCopy)
      ? `${own}. The version beside it is not used, because it did not start or is not whole; the next update puts a new one there`
      : undefined;
  } catch {
    return undefined; // no install by npm
  }
}

/** Is `folder`, which holds a `node_modules`, a project or the folder of npx? npm keeps a list only there. */
export const isOfProject = (folder: string): boolean =>
  existsSync(path.join(folder, "package.json")) ||
  existsSync(path.join(folder, "node_modules", ".package-lock.json"));

const isPlain = (env: NodeJS.ProcessEnv): boolean =>
  existsSync(path.join(connectBaseHomeDir(env), PLAIN_START_FILE));

/** Why an update may not put a new version beside npm's own copy here; undefined when it may. */
export function plainStart(
  npmCopy: string,
  env: NodeJS.ProcessEnv,
  home = profileFolder(),
): string | undefined {
  if (env["OMEGA_PLAIN_START"]) return "OMEGA_PLAIN_START is set";
  if (isPlain(env))
    return `omega update ${PLAIN_START_FLAG} on was run (${PLAIN_START_FLAG} off ends that)`;
  if (!isInProfile(npmCopy, home)) return "npm's folder is not in your own user profile";
  return hasStarter(npmCopy)
    ? undefined
    : "npm installed a version that cannot start another one yet";
}

/** Can npm's own copy start a version that an update puts beside it? */
export function hasStarter(npmCopy: string): boolean {
  try {
    return readFileSync(path.join(npmCopy, LAUNCHER), "utf8").includes(STARTER_MARK);
  } catch {
    return false;
  }
}

/**
 * The name of the ready copy that a start runs in place of npm's own; undefined when npm's own runs. The same rules as in the
 * starter: launcher-starter.test.mjs asks both.
 */
export function usedCopy(npmCopy: string, home = profileFolder()): string | undefined {
  try {
    const text = readFileSync(path.join(npmCopy, READY_DIR, USE_FILE), "utf8");
    const [, name, version, sum, isBack] = regExpExec(FORM, text) ?? [];
    const copy = name === undefined ? undefined : packageBeside(npmCopy, name, home);
    if (name === undefined || version === undefined || copy === undefined) return undefined;
    if (existsSync(path.join(npmCopy, READY_DIR, name, "broken"))) return undefined;
    const [has, gets] = [versionIn(npmCopy), versionIn(copy)];
    if (sumOf(copy) !== sum || gets.name !== has.name || gets.version !== version) return undefined;
    return isBack !== undefined || rank(gets.version) > rank(has.version) ? name : undefined;
  } catch {
    return undefined;
  }
}

/** Can a start run the version in `packageDir` from beside npm's own copy? One from before this cannot. */
export function canBeNamed(packageDir: string): boolean {
  try {
    return (
      regExpTest(CAN_BE_USED, `${versionIn(packageDir).version}-aaaaaa`) &&
      readFileSync(path.join(packageDir, LAUNCHER), "utf8").includes(GIVES_BACK_MARK)
    );
  } catch {
    return false;
  }
}

/**
 * What `use` says; empty when nothing is named, and npm's own copy runs. Undefined when it cannot be read: another program
 * can hold a file for a moment on Windows, and what it names is not known then.
 */
export function useText(npmCopy: string): string | undefined {
  try {
    return readFileSync(path.join(npmCopy, READY_DIR, USE_FILE), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "" : undefined;
  }
}

/** The name in a text of {@link useText}. */
export const nameInUse = (text: string): string | undefined => regExpExec(FORM, text)?.[1];

/**
 * Let new starts run the ready copy `name`, or npm's own without one. `isBack`: a person goes back to a version older than
 * npm's own.
 */
export function useCopy(
  npmCopy: string,
  name: string | undefined,
  isBack = false,
  home = profileFolder(),
): void {
  if (name === undefined) return putUse(npmCopy, "");
  const version = regExpExec(CAN_BE_USED, name)?.[0].slice(0, -7);
  const copy = version === undefined ? undefined : packageBeside(npmCopy, name, home);
  if (copy === undefined || versionIn(copy).version !== version || !canBeNamed(copy))
    throw new Error(`${name} is no copy that can be used`);
  // The starter does not see that 1.16.0 is newer than npm's own 1.16.0-rc.1.
  const isAsHigh = version !== undefined && rank(version) === rank(versionIn(npmCopy).version);
  putUse(npmCopy, `omega-use-v1\n${name}\n${sumOf(copy)}\n${isBack || isAsHigh ? "back\n" : ""}`);
}

/** Write what {@link useText} reads. In one step: a start reads the old text or the new one. */
export function putUse(npmCopy: string, text: string): void {
  const file = path.join(npmCopy, READY_DIR, USE_FILE);
  if (text === "") return rmSync(file, { force: true, maxRetries: 5, retryDelay: 100 });
  const next = `${file}.${process.pid}`;
  const at = openSync(next, "w", 0o600);
  try {
    writeSync(at, text);
    fsyncSync(at);
  } finally {
    closeSync(at);
  }
  move(next, file);
}

/** Remove what {@link putUse} left when it was killed. Call it under the install lock. */
export function clearHalfWritten(npmCopy: string): void {
  const dir = path.join(npmCopy, READY_DIR);
  try {
    for (const name of readdirSync(dir))
      if (/^use\.\d+$/u.test(name)) rmSync(path.join(dir, name), { force: true });
  } catch {
    // there is none, or the next update tries again
  }
}

/** On Windows a virus scanner or an indexer can hold a new file for a moment, and a folder with it. */
export function move(from: string, to: string): void {
  for (const end = Date.now() + 3_000; ; ) {
    try {
      return renameSync(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!["EACCES", "EBUSY", "EPERM"].includes(code) || process.platform !== "win32") throw error;
      if (Date.now() > end) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
