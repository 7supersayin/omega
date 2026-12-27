/**
 * The parts of a chat that load behind its first screen, once more in ONE plain file (scripts/start-pack.mjs makes it).
 *
 * Windows' virus scanner looks at every file again after a restart and after each new set of its definitions, and who opens
 * the file waits. For the more than 300 parts that took 20 s; for one file it is a few. So a chat's start on Windows takes
 * them from here. The same parts lie beside it as files: other systems, other commands and a start for which this file is
 * missing, cut short, damaged or of another version load those, as before.
 *
 * The launcher contains this file (scripts/bundle.mjs), so it may import only what Node ships.
 */
import { close, open, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";

export const START_PACK = "start-parts.txt";
/** Beside the program: Node's compiled form of the parts, several hundred small files (compile-cache-folder.ts). */
const INSTALL_CACHE = ".omega-compile-cache";
/** Counted from its reading: a start is long over by then, also one that does not ask for every part. */
const GIVEN_BACK_AFTER_MS = 60_000;

/**
 * The first line names the version, the sum of all that follows, and each part with its length; the parts follow as they
 * are. Undefined for a file that does not fit.
 */
export function partsOfPack(pack: Buffer, version: string): Map<string, Buffer> | undefined {
  const end = pack.indexOf(10);
  const head = JSON.parse(pack.toString("utf8", 0, end)) as {
    readonly version: string;
    readonly sum: number;
    readonly parts: readonly (readonly [string, number])[];
  };
  if (head.version !== version || crc32(pack.subarray(end + 1)) !== head.sum) return undefined;
  const parts = new Map<string, Buffer>();
  let at = end + 1;
  for (const [name, length] of head.parts) {
    parts.set(name, pack.subarray(at, at + length));
    at += length;
  }
  return at === pack.length ? parts : undefined;
}

/** Asks for all of them at once: the scanner looks at several at a time. */
function openCompiled(folder: string): void {
  try {
    for (const perNode of readdirSync(folder)) {
      for (const name of readdirSync(path.join(folder, perNode))) {
        open(path.join(folder, perNode, name), "r", (error, fd) => {
          if (!error) close(fd, () => undefined);
        });
      }
    }
  } catch {
    // There is none yet.
  }
}

/** `omega`, `omega chat` and an option in front, such as `-p`, but not what is answered at once. */
function isChat(args: readonly string[]): boolean {
  const [command = "chat"] = args;
  if (args.some((arg) => ["--version", "-v", "--help", "-h"].includes(arg))) return false;
  return command === "chat" || command.startsWith("-");
}

/**
 * The parts come from the pack, if it fits, as soon as one of `begins` is asked for: they begin what loads behind the first
 * screen. Until then each part comes from its own file, so nothing before that screen waits for the pack. Never throws.
 */
export function useStartPack(
  programFolder: string,
  version: string,
  args: readonly string[],
  begins: readonly string[],
  giveBackAfterMs = GIVEN_BACK_AFTER_MS,
): void {
  if (!isChat(args)) return;
  try {
    const file = path.join(programFolder, START_PACK);
    // The scanner begins with it now, while the first screen loads from files of its own.
    open(file, "r", (error, fd) => {
      if (!error) close(fd, () => undefined);
    });
    const chunks = `${pathToFileURL(path.join(programFolder, "chunks")).href}/`;
    let pack: Buffer | undefined;
    let parts: Map<string, Buffer> | undefined;
    let timer: NodeJS.Timeout | undefined;
    const read = (): Map<string, Buffer> => {
      openCompiled(path.join(programFolder, INSTALL_CACHE));
      timer = setTimeout(giveBack, giveBackAfterMs).unref();
      try {
        // Read whole and closed again: npm cannot exchange a folder in which a file is open.
        pack = readFileSync(file);
        return partsOfPack(pack, version) ?? new Map();
      } catch {
        return new Map();
      }
    };
    const giveBack = (): void => {
      clearTimeout(timer);
      hooks.deregister();
      parts = new Map();
      // At once, and not when memory is tidied up some day: an open chat may rest for hours. Node keeps small files in memory
      // that it shares with others, so only when all of it is this file.
      if (pack !== undefined && pack.buffer.byteLength === pack.byteLength)
        (pack.buffer as { transfer?: (length: number) => unknown }).transfer?.(0);
      pack = undefined;
    };
    const hooks = registerHooks({
      load(url, context, next) {
        const name = url.startsWith(chunks) ? url.slice(chunks.length) : "";
        if (parts === undefined && begins.includes(name)) parts = read();
        if (parts === undefined) return next(url, context);
        // As text of its own, so that nothing of the pack is needed once it is given back.
        const source = parts.get(name)?.toString();
        if (parts.delete(name) && parts.size === 0) setImmediate(giveBack);
        return source === undefined
          ? next(url, context)
          : { format: "module", shortCircuit: true, source };
      },
    });
  } catch {
    // Omega starts from the files.
  }
}
