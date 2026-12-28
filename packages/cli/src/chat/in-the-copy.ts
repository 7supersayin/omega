/**
 * What is true while an agent works in the copy of the open folder (writing-team.ts).
 *
 * The copy lies in `.omega/society-copies/<run>/root`, and a file in it is named there like nowhere else. So whoever judges a
 * call has to see the name that the file has in the person's folder: a rule for `src/police*`, the company's hooks, the list
 * of files that programs start by themselves. The path of a call is therefore turned into one from the top of the folder
 * once, before anybody reads it, as home-path.ts does it for `~`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  builtInToolIdentity,
  type JsonObject,
  type LocalSandbox,
  type RuntimeMiddleware,
  type ToolDefinition,
} from "@omega/core";
import { ownField } from "../own-fields.js";
import { goesOnFrom } from "./goes-on.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";

/** The copy that a team works in. */
export interface CopyOfFolder {
  /** The top of the copy. */
  readonly root: string;
  /** The person's folder that it is a copy of. */
  readonly folder: string;
  /** Its name in the open folder, `space-game`, when it is not the open one (team-folder.ts). */
  readonly name?: string;
}

/** What a hook wants to do for a file that has changed, once that file is in the person's folder. */
interface Later {
  readonly file: string;
  readonly run: () => Promise<void>;
}

interface Work extends CopyOfFolder {
  readonly later: Later[];
  sandbox?: LocalSandbox;
}

const atWork = new AsyncLocalStorage<Work>();

/** Runs the work of an agent in the copy. Everybody who asks here while it runs is told so. */
export function inTheCopy(copy: CopyOfFolder): {
  readonly run: <Result>(work: () => Promise<Result>) => Promise<Result>;
  /** Runs what waited for these files, the newest call for each of them. */
  readonly arrived: (files: ReadonlySet<string>) => Promise<void>;
} {
  const work: Work = { ...copy, later: [] };
  return {
    run: async (task) => atWork.run(work, task),
    arrived: async (files) => {
      const newest = new Map(work.later.splice(0).map((one) => [one.file, one]));
      const waiting = [...newest.values()].filter(({ file }) => files.has(file));
      const next = async (): Promise<void> => {
        for (let one = waiting.shift(); one !== undefined; one = waiting.shift())
          await one.run().catch(() => undefined);
      };
      await Promise.all(Array.from({ length: RUN_SIDE_BY_SIDE }, next));
    },
  };
}

/** So many files have their hooks run at the same time. */
const RUN_SIDE_BY_SIDE = 4;

/** The chat's level as the approval gate reads it: an edit in the copy does not ask by itself. Every rule still holds. */
export const levelInTheCopy = <Level extends string>(level: Level): Level | "auto-edit" =>
  level === "default" && atWork.getStore() !== undefined ? "auto-edit" : level;

/** Asks something as the chat itself, also in the middle of an agent's step. */
export const asTheChat = <Result>(ask: () => Result): Result => atWork.exit(ask);

/** Where the names of the call that is judged now count from: the person's folder that the copy is of, else `root`. */
export const folderOfNames = (root: string): string => atWork.getStore()?.folder ?? root;

/** Why an agent in a copy never writes this file: it would start by itself. The person is not asked, for no yes would hold. */
export function neverByAgents(file: string | undefined): string | undefined {
  const folder = atWork.getStore()?.folder;
  const starts = folder === undefined ? undefined : goesOnFrom(folder, file);
  return starts === undefined
    ? undefined
    : `Agents do not write ${file}: ${starts}. Say in your answer what has to stand in it; Omega asks the person about such a file by itself.`;
}

/** Where the file tools of the call that is judged now will look: the copy while an agent works in it, else `chats`. */
export function sandboxOfTheCall(chats: LocalSandbox): LocalSandbox {
  const work = atWork.getStore();
  if (work === undefined) return chats;
  work.sandbox ??= createReadRootSandbox({ primaryRoot: work.root, getExtraReadDirs: () => [] });
  return work.sandbox;
}

/**
 * Whether a delete or a move is only about files that the agents themselves have made: they are nowhere but in the copy, and
 * what is left of them stands on the card at the end. Of a file that the person has it is asked as everywhere.
 */
export function isAboutOwnFiles(tool: string, args: unknown): boolean {
  const work = atWork.getStore();
  if (work === undefined || args === null || typeof args !== "object") return false;
  const names = tool === "file_delete" ? ["path"] : tool === "file_move" ? ["from", "to"] : [];
  return (
    names.length > 0 &&
    names.every((name) => {
      const file = ownField(args as JsonObject, name);
      return (
        typeof file === "string" && file.trim() !== "" && !isThere(path.resolve(work.folder, file))
      );
    })
  );
}

/**
 * A hook that runs after a change finds the file at its place only when it has come there. While an agent works in the copy
 * `run` therefore waits: true, and it is called when the file is in the person's folder, or never.
 */
export function waitsForFile(file: string, run: () => Promise<void>): boolean {
  const work = atWork.getStore();
  if (work === undefined) return false;
  work.later.push({ file: plainName(file), run });
  return true;
}

/** `./src/a.js` and `src//a.js` are `src/a.js`. */
export const plainName = (file: string): string =>
  path.posix.normalize(file.split(path.sep).join("/")).replace(/(?<=.)\/$/u, "");

/** The arguments of Omega's own tools that name a file or folder. */
const PLACES = ["path", "from", "to"] as const;

/** Names every file of a call from the top of the folder while an agent works in the copy. */
export function copyPathMiddleware(tools: readonly ToolDefinition[]): RuntimeMiddleware {
  const own = new Set(
    tools
      .filter((tool) => builtInToolIdentity(ownField(tool, "annotations")) === tool.name)
      .map((tool) => tool.name),
  );
  const changed = (name: string, args: unknown): JsonObject | undefined => {
    const work = atWork.getStore();
    return work === undefined || !own.has(name) ? undefined : withPlainPlaces(args, work);
  };
  return {
    name: "chat-path-in-the-copy",
    editsArguments: (call) => changed(call.name, ownField(call, "arguments")) !== undefined,
    beforeTool(call) {
      const args = changed(call.name, ownField(call, "arguments"));
      return args === undefined ? undefined : { arguments: args };
    },
  };
}

function withPlainPlaces(args: unknown, copy: CopyOfFolder): JsonObject | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const places = PLACES.flatMap((name) => {
    const written = ownField(args as JsonObject, name);
    if (typeof written !== "string") return [];
    const plain = fromTheTop(written, copy);
    return plain === written ? [] : [[name, plain] as const];
  });
  return places.length === 0
    ? undefined
    : { ...(args as JsonObject), ...Object.fromEntries(places) };
}

/** Whether a path has to be looked at: it begins at the top of the disk, or leaves the folder it starts from. */
const isPlain = (written: string): boolean =>
  !path.isAbsolute(written) && !/^\.\.(?:\/|$)/u.test(plainName(written));

/** A place in the copy or in the person's folder, however it is written, as a path from the top. Any other place as it is written. */
export function fromTheTop(asWritten: string, { root, folder, name }: CopyOfFolder): string {
  const written = /^~[/\\]/u.test(asWritten) ? path.join(homedir(), asWritten.slice(2)) : asWritten;
  if (isPlain(written)) {
    // `space-game/a.js`, as the chat itself names it from the home folder. A project can hold a folder of its own name.
    const plain = plainName(written);
    const isFromAbove =
      name !== undefined && plain.startsWith(`${name}/`) && !isThere(path.join(root, name));
    return isFromAbove ? plain.slice(name.length + 1) : written;
  }
  const place = path.resolve(root, written);
  return (
    insideOf(root, place) ??
    insideOf(folder, place) ??
    // By another way to the same place: `/proc/self/cwd`, a link, other capital letters.
    insideOf(realPlace(root), realPlace(place)) ??
    insideOf(realPlace(folder), realPlace(place)) ??
    written
  );
}

/** `place` from `root`, with `/`; undefined when it does not lie in it. */
function insideOf(root: string, place: string): string | undefined {
  const inside = path.relative(root, place);
  if (inside === "") return ".";
  return inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)
    ? undefined
    : inside.split(path.sep).join("/");
}

/** The place with every link on the way followed, as far as there is something. */
function realPlace(place: string): string {
  const missing: string[] = [];
  for (let at = place; ; at = path.dirname(at)) {
    try {
      return path.join(realpathSync.native(at), ...missing);
    } catch {
      if (path.dirname(at) === at) return place;
      missing.unshift(path.basename(at));
    }
  }
}

/** The file that a name in the copy leads to, from its top: another one where a link stands on the way. Undefined outside of the copy. */
export const realNameIn = (root: string, file: string): string | undefined =>
  insideOf(realPlace(root), realPlace(path.resolve(root, file)));

/**
 * Whether a name leads to the same file in the copy as in the person's folder, where the rules were asked about it. It does
 * not when a link was moved in the copy.
 */
export const leadsToTheSame = (file: string, { root, folder }: CopyOfFolder): boolean => {
  const real = realNameIn(root, file);
  return real === undefined || real === plainName(file) || real === realNameIn(folder, file);
};

const isThere = (place: string): boolean =>
  lstatSync(place, { throwIfNoEntry: false }) !== undefined;
