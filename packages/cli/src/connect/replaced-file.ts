/**
 * A file to which several windows append, and that one of them shortens or tidies from time to time. While that goes on, a second file beside it,
 * `….new`, says so: only one window at a time can make it. Nobody ever finds the file empty or half written, not when the process ends and not
 * with a full disk, and what another window adds meanwhile stays. Every window opens the file by its name for each write.
 */
import {
  appendFileSync,
  type BigIntStats,
  closeSync,
  fchmodSync,
  fchownSync,
  fstatSync,
  ftruncateSync,
  futimesSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";

/**
 * A shortening takes some tens of milliseconds, on Windows up to two hundred. Nobody waits longer than this for the window that is at it. For a
 * sign that is older nobody waits at all.
 */
const LONGEST_MS = 1_000;
/** A sign that is still there after so long was left by a window that has ended. The next one takes it away. */
const LEFT_BEHIND_MS = 10_000;

const signOf = (file: string): string => `${realpathSync(file)}.new`;

/** Since when the sign stands there, in milliseconds; undefined without one. What no window has made, a link or a folder, and a time that is still to come count as left behind. */
function ageOf(sign: string): number | undefined {
  const made = lstatSync(sign, { throwIfNoEntry: false });
  if (made === undefined) return undefined;
  const age = Date.now() - made.mtimeMs;
  return made.isFile() && age > -LONGEST_MS ? age : Number.POSITIVE_INFINITY;
}
const isWorkedOn = (file: string): boolean => (ageOf(signOf(file)) ?? LONGEST_MS) < LONGEST_MS;

/** Waits while another window works on `file`. */
function untilFree(file: string): void {
  for (const from = Date.now(); isWorkedOn(file) && Date.now() - from < LONGEST_MS; )
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
}

/** Stands in the sign while a shorter text is written over the beginning of the file. Left behind, it says that lines stand twice there. */
const WRITING_OVER = "writing over the beginning\n";
function wasWritingOver(sign: string): boolean {
  try {
    const made = lstatSync(sign);
    return (
      made.isFile() &&
      made.size === WRITING_OVER.length &&
      readFileSync(sign, "utf8") === WRITING_OVER
    );
  } catch {
    return false; // there is none, or it is one that this person may not read
  }
}

/** Takes away a sign that was left behind, and says whether its window has ended in the middle of writing over the file. It throws where it cannot be done. */
function clearSign(sign: string): boolean {
  if ((ageOf(sign) ?? 0) <= LEFT_BEHIND_MS) return false;
  if (lstatSync(sign).isDirectory()) {
    rmdirSync(sign);
    return false;
  }
  const isTwice = wasWritingOver(sign);
  rmSync(sign);
  return isTwice;
}

function readFrom(fd: number, at: number): Buffer {
  const bytes = Buffer.alloc(Math.max(0, fstatSync(fd).size - at));
  return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, at));
}

function writeAt(fd: number, bytes: Buffer, at: number): void {
  for (let done = 0; done < bytes.length; )
    done += writeSync(fd, bytes, done, bytes.length - done, at + done);
}

/**
 * Adds `line` to `file`. When another window works on the file in just that moment, this one waits for it, looks for the line, also as
 * `shortened`, the way it stands in a shorter file, and adds it once more when it is missing.
 */
export function appendToFile(file: string, line: string, shortened: string, mode: number): void {
  for (let tries = 0; tries < 3; tries += 1) {
    const isNew = statSync(file, { throwIfNoEntry: false }) === undefined;
    const wasWorkedOn = !isNew && isWorkedOn(file);
    const fd = openSync(file, "a", mode);
    let mine: BigIntStats;
    try {
      writeFileSync(fd, line);
      mine = fstatSync(fd, { bigint: true });
    } finally {
      closeSync(fd); // Windows puts no file in the place of one that is open
    }
    const here = statSync(file, { bigint: true, throwIfNoEntry: false });
    const isMine = here?.ino === mine.ino && here.dev === mine.dev && here.size >= mine.size;
    if (isMine && !wasWorkedOn && !isWorkedOn(file)) return;
    if (here !== undefined) untilFree(file);
    const now =
      statSync(file, { throwIfNoEntry: false }) === undefined ? "" : readFileSync(file, "utf8");
    if (now.includes(line) || now.includes(shortened)) return;
  }
}

/**
 * Does `work` on `file` while no other window does. `work` gets the sign, open for writing; when it puts the sign in the place of the file, it
 * says so with "taken". False when it was not done: another window is at it, or it failed.
 */
export function workOnFile(
  file: string,
  work: (sign: {
    readonly name: string;
    readonly fd: number;
    readonly isTwice: boolean;
  }) => boolean | "taken",
): boolean {
  let fd: number | undefined;
  let name = "";
  let isTwice = false;
  let done: boolean | "taken" = false;
  try {
    name = signOf(file);
    isTwice = clearSign(name);
    fd = openSync(name, "wx", 0o600);
    done = work({ name, fd, isTwice });
    return done !== false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      const isMine = done !== "taken" && isSameFile(name, fd);
      const isStillTwice = done === false && (isTwice || wasWritingOver(name));
      if (isMine && isStillTwice) leaveWritingOver(fd);
      closeSync(fd);
      if (isMine && !isStillTwice) rmSync(name, { force: true });
    }
  }
}

/** The lines still stand twice after a shortening that failed: the sign goes on saying so, as one that was left behind. */
function leaveWritingOver(fd: number): void {
  try {
    ftruncateSync(fd);
    writeAt(fd, Buffer.from(WRITING_OVER), 0);
    futimesSync(fd, 1, 1);
  } catch {
    // a disk that takes nothing at all: then the next one counts them twice
  }
}

/**
 * Does `work` on `file` in any case: a line that must not stay has to go. It waits for a window that is at it, and where the sign cannot be made
 * it works without one.
 */
export function tidyFile(file: string, work: () => void): void {
  untilFree(file);
  let isDone = false;
  // That lines stand twice is for the next shortening to know: such a sign stays.
  const isFree = !wasWritingOver(signOf(file));
  if (isFree)
    workOnFile(file, () => {
      isDone = true;
      work();
      return true;
    });
  if (!isDone) work();
}

/** On Windows a new file has the rights of its folder, and nothing takes the place of one that is open. A second name would keep the old file. */
const staysTheSameFile = ({ nlink }: BigIntStats): boolean =>
  process.platform === "win32" || nlink > 1n;

/**
 * Makes `file` shorter: `shorten` gets its whole lines and gives those that stay, in their order, or undefined for none of it. Rights and owner
 * stay, and a link goes on pointing to it. False when it was not done, and then every line is still there: another window is at it, or the disk
 * is full.
 *
 * The shorter text takes the place of the file in one step. Where the file has to stay the same one (`inPlace`), the text is written over its
 * beginning and the rest is cut off. It is shorter and in the same order, so a line is written over only when it stands further in front already.
 * A window that ends in the middle of that leaves lines that stand twice: the next `shorten` is told so (`isTwice`).
 * Where it ended inside a line, one line can stand there that is made of two; it counts as one, so the oldest one may go for it.
 */
export function shortenFile(
  file: string,
  shorten: (lines: string, isTwice: boolean) => string | undefined,
  inPlace = staysTheSameFile,
): boolean {
  return workOnFile(file, ({ name, fd, isTwice }) => {
    const real = realpathSync(file);
    const old = openSync(real, "r");
    let same: number | undefined;
    try {
      const state = fstatSync(old, { bigint: true });
      if (!state.isFile()) return false;
      const isSame = inPlace(state);
      const bytes = readFrom(old, 0);
      const whole = bytes.lastIndexOf("\n") + 1; // the last line can still be on its way
      const left = shorten(bytes.toString("utf8", 0, whole), isTwice);
      if (left === undefined || Buffer.byteLength(left, "utf8") > whole) return false;
      const added = readFrom(old, whole);
      const taken = whole + added.length;
      const text = Buffer.concat([Buffer.from(left, "utf8"), added]);
      if (isSame) {
        same = openSync(real, "r+");
        if (!isSameFile(real, old) || !isSameFile(real, same)) return false;
        if (fstatSync(same).size < taken) return false;
        writeFileSync(fd, WRITING_OVER);
        writeAt(same, text, 0);
        let end = text.length;
        for (
          let seen = taken, late = readFrom(same, seen);
          late.length > 0;
          late = readFrom(same, seen)
        ) {
          writeAt(same, late, end);
          end += late.length;
          seen += late.length;
        }
        // Who adds a line from here on sees the sign and looks for it. A window of an older version may have emptied the file: then nothing is cut.
        if (fstatSync(same).size > end) ftruncateSync(same, end);
        return true;
      }
      const made = fstatSync(fd, { bigint: true });
      if (made.uid !== state.uid || made.gid !== state.gid)
        fchownSync(fd, Number(state.uid), Number(state.gid));
      fchmodSync(fd, Number(state.mode) & 0o777);
      writeFileSync(fd, text);
      // A window of an older version shortens the file where it stands.
      if (!isSameFile(real, old) || fstatSync(old).size < taken) return false;
      if (!isSameFile(name, fd)) return false; // this window stood still for so long that another one took its sign away
      renameSync(name, real);
      const late = readFrom(old, taken); // written while the names changed
      if (late.length > 0) appendFileSync(real, late);
      return "taken";
    } finally {
      closeSync(old);
      if (same !== undefined) closeSync(same);
    }
  });
}

/** Whether `file` is the one that is open as `fd`, and no other has taken its place. */
export function isSameFile(file: string, fd: number): boolean {
  const here = statSync(file, { bigint: true, throwIfNoEntry: false });
  const open = fstatSync(fd, { bigint: true });
  return here !== undefined && here.ino === open.ino && here.dev === open.dev;
}
