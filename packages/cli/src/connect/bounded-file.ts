/**
 * Reading a file that somebody else can have put there: never more of it than was asked for, and nothing that is no plain file. What counts is
 * the file that was opened, so none can take its place between a look at it and the reading.
 */
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

/** No link at the end of the path, and no waiting for somebody to write into a pipe. Windows knows neither. */
const AS_IT_IS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const isSame = (a: Stats, b: Stats): boolean => a.dev === b.dev && a.ino === b.ino;

/** The text of a plain file of up to `most` bytes; undefined for a link, a longer file and anything else. Throws where nothing can be opened. */
export async function plainFileText(file: string, most: number): Promise<string | undefined> {
  const seen = lstatSync(file);
  if (!seen.isFile() || seen.size > most) return undefined;
  const handle = await open(file, AS_IT_IS);
  try {
    const found = await handle.stat();
    if (!found.isFile() || !isSame(seen, found) || found.size > most) return undefined;
    // One byte more shows a file that has grown meanwhile.
    const bytes = Buffer.alloc(found.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length > most ? undefined : bytes.toString("utf8", 0, Math.min(length, found.size));
  } finally {
    await handle.close();
  }
}

/** The last `most` bytes of a plain file, from the beginning of a line on, and how long all of it is. Undefined for a link and anything else. */
export function endOfFile(
  file: string,
  most: number,
): { readonly text: string; readonly size: number } | undefined {
  const seen = lstatSync(file);
  if (!seen.isFile()) return undefined;
  const fd = openSync(file, AS_IT_IS);
  try {
    const found = fstatSync(fd);
    const { size } = found;
    if (!found.isFile() || !isSame(seen, found)) return undefined;
    if (size <= most) return { text: read(fd, 0, size).toString("utf8"), size };
    const bytes = read(fd, size - most, most);
    return { text: bytes.toString("utf8", bytes.indexOf(0x0a) + 1), size };
  } finally {
    closeSync(fd);
  }
}

/** Whether something else than a plain file stands at this place, a link to one included. False where nothing does. */
export function isNoPlainFile(file: string): boolean {
  const seen = lstatSync(file, { throwIfNoEntry: false });
  return seen !== undefined && !seen.isFile();
}

function read(fd: number, from: number, most: number): Buffer {
  const bytes = Buffer.alloc(most);
  let length = 0;
  while (length < most) {
    const got = readSync(fd, bytes, length, most - length, from + length);
    if (got === 0) break;
    length += got;
  }
  return bytes.subarray(0, length);
}

/**
 * Why a file of the person's home is not read. `outside`: it is not in the home folder, or a link leads out of it. `others`: somebody else can
 * have written it. `unfit`: it is no plain file, or too long.
 */
export type NotRead = "absent" | "outside" | "others" | "unfit";

/** Whether `place` lies in `folder`, and is not that folder itself. Both as they really are. */
export const liesIn = (folder: string, place: string): boolean => {
  const inside = path.relative(folder, place);
  return (
    inside !== "" &&
    inside !== ".." &&
    !inside.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(inside)
  );
};

/**
 * The text of a plain file of up to `most` bytes that really lies in the folder `home`. A link in the home folder may lead to another place in
 * it, as tools that keep settings in one folder make them, and never out of it.
 */
export function homeFileText(
  file: string,
  home: string,
  most: number,
): { readonly text: string } | { readonly why: NotRead } {
  if (!path.isAbsolute(file)) return { why: "outside" };
  let fd: number | undefined;
  try {
    const own = realpathSync(home);
    const place = realpathSync(file);
    if (!liesIn(own, place)) return { why: "outside" };
    fd = openSync(place, AS_IT_IS);
    const found = fstatSync(fd);
    // A folder on the way that became a link meanwhile leads elsewhere now.
    if (realpathSync(file) !== place || !isSame(lstatSync(place), found)) return { why: "unfit" };
    if (!found.isFile() || found.size > most) return { why: "unfit" };
    if (isOfOthers(found, own)) return { why: "others" };
    const bytes = read(fd, 0, found.size + 1);
    return bytes.length > most ? { why: "unfit" } : { text: bytes.toString("utf8") };
  } catch (error) {
    return { why: (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unfit" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Neither the person nor the owner of the home folder has it, or everybody may write it. Windows says neither. */
function isOfOthers({ uid, mode }: Stats, home: string): boolean {
  if (process.getuid === undefined) return false;
  return (mode & 0o002) !== 0 || (uid !== process.getuid() && uid !== statSync(home).uid);
}
