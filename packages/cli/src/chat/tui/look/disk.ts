/**
 * Asks the disk about one file beside the drawing, one question after the other.
 *
 * A folder of another computer can stop answering. Its question then holds one of the few threads that Node has for all files, and for finding
 * the computers of the network, too. So no file holds more than one of them. And while {@link MOST_HANGING} files wait for such a disk,
 * nobody asks a further question here: the rest of Omega keeps its threads.
 */
import { lstat } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ON_WINDOWS, spawn } from "../../../own-programs.js";
import { after } from "./after.js";

const lstatOf = promisify(lstat);

/** A disk that takes longer for one answer counts as one that hangs, until it answers. */
const HANGS_AFTER_MS = 400;
const MOST_HANGING = 2;

let hanging = 0;
const resting: (() => void)[] = [];

export class Disk {
  private readonly first: (() => Promise<void>)[] = [];
  private readonly later: (() => Promise<void>)[] = [];
  private isAsking = false;

  /** `isFirst`: a person waits for it. */
  ask<T>(lookUp: () => Promise<T>, isFirst = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      (isFirst ? this.first : this.later).push(() => lookUp().then(resolve, reject));
      void this.goOn();
    });
  }

  private async goOn(): Promise<void> {
    if (this.isAsking) return;
    this.isAsking = true;
    const next = (): (() => Promise<void>) | undefined => this.first.shift() ?? this.later.shift();
    for (let question = next(); question !== undefined; question = next()) await asked(question);
    this.isAsking = false;
  }
}

async function asked(lookUp: () => Promise<void>, isOutside = false): Promise<void> {
  while (hanging >= MOST_HANGING)
    await new Promise<void>((goOn) => {
      resting.push(goOn);
    });
  let isHanging = false;
  const forgets = after(HANGS_AFTER_MS, () => {
    isHanging = true;
    hanging += 1;
    if (!isOutside) threads(1);
  });
  try {
    await lookUp();
  } finally {
    forgets();
    if (isHanging) {
      hanging -= 1;
      if (!isOutside) threads(-1);
      for (const goOn of resting.splice(0)) goOn();
    }
  }
}

let threadsHanging = 0;
/** Node waits for its threads before it ends. One that hangs at a disk would keep the shell from a person who has left Omega. */
function threads(more: 1 | -1): void {
  threadsHanging += more;
  process.off("exit", endAnyway);
  if (threadsHanging > 0) process.on("exit", endAnyway);
}
function endAnyway(code: number): void {
  // Whoever came later has something to do, too, such as saying how one goes on with the chat.
  const all = process.rawListeners("exit");
  for (const later of all.slice(all.indexOf(endAnyway) + 1)) {
    try {
      Reflect.apply(later, process, [code]);
    } catch {
      // The end does not wait for it.
    }
  }
  // As by Ctrl+C: for that a shell says nothing.
  process.removeAllListeners("SIGINT");
  process.kill(process.pid, "SIGINT");
  process.kill(process.pid, "SIGKILL");
}

/**
 * Waits until the disk has answered for every folder on the way to a file, so that who asks about it right behind this does not wait where
 * Omega draws. A link is not followed: it decides nothing here, and the look behind this one has its own rules for it. False when nothing
 * lies there.
 */
export async function untilItAnswers(file: string): Promise<boolean> {
  if (!ON_WINDOWS) await asked(() => askedOutside(file), true);
  const disk = new Disk();
  const { root } = path.parse(file);
  let at = root;
  for (const name of file.slice(root.length).split(path.sep)) {
    at = path.join(at, name);
    const found = await disk.ask(() => lstatOf(at).catch(whyNot), true);
    if (found === "nothing") return false;
    if (found === undefined || found.isSymbolicLink()) return true;
  }
  return true;
}

/** The first question goes to a program of its own: when the disk does not answer at all, that one hangs, and no thread of Omega does. */
function askedOutside(file: string): Promise<void> {
  return new Promise((answered) => {
    const child = spawn("sh", ["-c", '[ -L "$1" ]; :', "omega-asks-the-disk", file], {
      cwd: "/",
      env: { PATH: process.env["PATH"] ?? "" },
      stdio: "ignore",
    });
    child.once("error", () => answered());
    child.once("exit", () => answered());
    child.unref();
  });
}

function whyNot(error: NodeJS.ErrnoException): "nothing" | undefined {
  return error.code === "ENOENT" || error.code === "ENOTDIR" ? "nothing" : undefined;
}
