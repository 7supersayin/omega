/**
 * The files of the open project for the `@` menu, so that `@cart` finds src/cart.js. In a git repository git names them, elsewhere
 * all folders are read, once and to the end. What git leaves out is found too and stands last, unless this chat made it: a chart
 * lands in just such a folder. The names are kept as a few long texts and searched in memory at each letter, a part of them at a
 * time, so that no key waits for it. Only names are read here: what a message may take is decided when it is sent.
 */
import type { Dirent } from "node:fs";
import { lstat, opendir, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  LocalSandbox,
  type SandboxDirectoryEntry,
  type SandboxListEntriesOptions,
} from "@omega/core";
import { spawn } from "../own-programs.js";
import { NO_GIT_FETCH, NO_GIT_PROGRAMS } from "./git-programs.js";
import {
  type ChatCompletionFolder,
  type ChatCompletionListPathEntries,
  type ChatCompletionPathEntry,
  classifyCompletionEntry,
} from "./input-completion.js";
import { type Asked, askedFor, bestHits, type FoundHits, type Hit, order, rankOf } from "./match-paths.js";
import { CHAT_FORBIDDEN_NAMES, chatForbiddenPaths } from "./sandbox-policy.js";
import {
  isInFolderOf,
  kindOfFile,
  LEFT_OUT,
  type NamesOfChat,
  whyOfChat,
} from "./tui/files-of-chat.js";

type PathKind = ChatCompletionPathEntry["kind"];

/** What stands at a path now. */
export interface LookedAt {
  /** `closed`: it is there, and Omega does not read it. */
  readonly kind: PathKind | "closed";
  /** What is closed: it can be a folder around it. */
  readonly closed?: string;
  /** When it was made and when it was last changed, in milliseconds. */
  readonly madeAt?: number;
  readonly changedAt?: number;
}

type Looks = Map<string, LookedAt | undefined>;

interface InFolder {
  readonly name: string;
  readonly kind: string;
}
const inFolder = (entry: Dirent): InFolder => ({
  name: entry.name,
  kind: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
});

export interface ProjectFilesSource {
  /** Names and kinds of one folder of the project (`.` is its root); `goesOn` with each piece of a large one. Throws where it cannot be read. */
  readonly list: (folder: string, goesOn?: () => void) => Promise<readonly InFolder[]>;
  /**
   * Gives the files that git names as they come, a repository of its own with `/` at its end. `isKept`: git keeps the file, else it is
   * new. `part`: git broke off. `none`: it names nothing here.
   */
  readonly named: (
    take: (names: readonly string[], isKept: boolean) => void,
  ) => Promise<"all" | "part" | "none">;
  /** What git leaves out: a folder ends with `/` and stands for all that is in it. Undefined where git cannot say. */
  readonly leftOut: () => Promise<readonly string[] | undefined>;
  /** Undefined when nothing is there, and for a link: it can lead out of the project. */
  readonly lookAt: (path: string) => Promise<LookedAt | undefined>;
  /** The path as the disk writes it: most disks of a Mac take `readme.md` for README.md. Undefined when nothing is there. */
  readonly spelled?: (path: string) => Promise<string | undefined>;
  /** Which of these git leaves out, for names that are newer than the last reading. */
  readonly whichLeftOut?: (paths: readonly string[]) => Promise<ReadonlySet<string>>;
}

export interface FoundPaths {
  readonly entries: readonly ChatCompletionPathEntry[];
  /** False while there is more to read or to look at: asking again finds more. */
  readonly complete: boolean;
  /** Whether every file of the project was looked at. */
  readonly all: boolean;
  /** Names read so far, while they are read for the first time. */
  readonly read?: number;
  /** More fit than the list holds. */
  readonly isCut?: true;
  /** Why the list is empty, once that is known: the longest sentence first, a short one for a small window last. */
  readonly nothing?: readonly string[];
}

export interface ProjectFiles {
  readonly find: (query: string) => Promise<FoundPaths>;
  /** Reads the names when that is due. Nobody waits for it. */
  readonly begin: () => void;
}

/** Of a project with more files the first ones are found, and the answer says so. */
export const MOST_NAMES = 500_000;
/** Rows of one search. */
const MOST_ROWS = 1_000;
/** Before an answer so many of them are looked at, and more of them as long as that takes no time: then the number is right at once. */
const FIRST_ROWS = 24;
const ROWS_AT_ONCE = 100;
const LOOK_MS = 80;
/** Files of this chat that are looked at before an answer, the newest: their time is part of the order. */
const FILES_OF_CHAT = 200;
/** Who asks again for the same letters later than that has closed the list meanwhile. */
const PAUSE_MS = 1_000;
/** Names in one text. */
const NAMES_AT_ONCE = 5_000;
/** From this size on a folder has many thousand names and comes in pieces. For all others that would take four times as long. */
const LARGE_FOLDER_BYTES = 256 * 1024;
const NAMES_IN_A_PIECE = 1_000;
/** A program has four hands for its files, and a folder that does not answer holds one of them: one hand stays free for the chat. */
const FOLDERS_AT_ONCE = 3;
/** A folder that says nothing for so long is left out. */
const SILENT_FOLDER_MS = 3_000;
/** So long a search goes on before keys and the screen get their turn. */
const HOLD_MS = 6;
/** An answer waits this long for a reading that is not at its end. */
const WAIT_MS = 200;
/** After this time the next search reads the names again, and goes on with the old ones until that is done. */
const FRESH_MS = 5_000;
/** Reading again may take a tenth of the time at the most. */
const REST = 10;
/** A git that says nothing for so long has broken off. */
const SILENT_GIT_MS = 60_000;
/** Neither read nor offered. */
const NEVER = new Set([".git", ".omega"]);
/** Full of other people's files. The folder itself is a row, and Enter walks into it; it is not searched. */
const STORES = new Set([
  "node_modules",
  "bower_components",
  ".pnpm-store",
  ".venv",
  "venv",
  ".tox",
  "__pycache__",
  ".gradle",
]);
/** `vendor` is one too where git leaves it out. Where git keeps it, it is a part of the project. */
const isStore = (name: string, standing: Standing): boolean =>
  STORES.has(name) || (standing === "last" && name === "vendor");
/** With one of these in it a folder says itself that it is such a store: a Python environment, a cache of builds. */
const STORE_SIGNS = new Set(["pyvenv.cfg", "CACHEDIR.TAG"]);
/** Between two names in one text: no name holds it. */
const END = "\0";

const letOthersRun = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const parentOf = (where: string): string => where.slice(0, Math.max(0, where.lastIndexOf("/")));
const nameOf = (where: string): string => where.slice(where.lastIndexOf("/") + 1);
/** `cart` of cart.js, of cart.d.ts and of cart.js.map: what a build makes keeps the name. */
const stemOf = (name: string): string => {
  const at = name.indexOf(".", 1);
  return at < 0 ? name : name.slice(0, at);
};
/** A name in small letters, with ä as one sign: two spellings that many disks take for one name are the same then. */
const inOneForm = (lower: string): string =>
  /[^ -~]/u.test(lower) ? lower.normalize("NFC") : lower;

// ── the names ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `last`: git leaves it out, or it is a store. `new`: a file that git does not keep yet; where there is no git every file is one. */
type Standing = "kept" | "new" | "last";

/** Some thousand names of one sort in one text. 200,000 names take some megabytes this way, and a multiple of it one by one. */
interface NamesInOne {
  readonly text: string;
  /** In small letters: the same text where it has no others. */
  readonly lower: string;
  readonly kind: PathKind;
  readonly standing: Standing;
}

class ProjectNames {
  count = 0;
  /** Whether every name is in it. */
  isWhole = true;
  hasGit = false;
  private readonly parts: NamesInOne[] = [];
  private readonly open: Record<`${PathKind} ${Standing}`, string[]> = {
    "file kept": [],
    "file new": [],
    "file last": [],
    "directory kept": [],
    "directory new": [],
    "directory last": [],
  };

  get isFull(): boolean {
    return this.count >= MOST_NAMES;
  }

  add(where: string, kind: PathKind, standing: Standing): void {
    if (this.isFull) {
      this.isWhole = false;
      return;
    }
    this.count += 1;
    const open = this.open[`${kind} ${standing}`];
    open.push(where);
    if (open.length >= NAMES_AT_ONCE) this.close(open, kind, standing);
  }

  private close(open: string[], kind: PathKind, standing: Standing): void {
    const text = open.join(END);
    const lower = text.toLowerCase();
    this.parts.push({ text, lower: lower === text ? text : lower, kind, standing });
    open.length = 0;
  }

  all(): readonly NamesInOne[] {
    for (const [sort, open] of Object.entries(this.open)) {
      const [kind, standing] = sort.split(" ") as [PathKind, Standing];
      if (open.length > 0) this.close(open, kind, standing);
    }
    return this.parts;
  }
}

/** Shows `look` the names of a part that can fit: those that hold what was typed, or its letters one behind the other where words count. */
function showNames(
  { text, lower }: NamesInOne,
  { letters, words }: Asked,
  look: (where: string, lower: string) => void,
): void {
  // Some capital letters have two small ones: then no place in one text is the same place in the other.
  if (lower.length !== text.length) {
    const small = lower.split(END);
    for (const [index, where] of text.split(END).entries()) look(where, small[index]!);
    return;
  }
  if (words !== undefined) {
    /** Where each of the letters stands next. Every text is gone through once for each letter, however many names are in it. */
    const next = [...words].map(() => -1);
    for (let from = 0; from < lower.length; ) {
      const end = lower.indexOf(END, from);
      const to = end < 0 ? lower.length : end;
      let at = from - 1;
      let count = 0;
      for (; count < next.length; count += 1) {
        if (next[count]! <= at) {
          const found = lower.indexOf(words[count]!, at + 1);
          next[count] = found < 0 ? lower.length : found;
        }
        at = next[count]!;
        if (at >= to) break;
      }
      if (count === next.length) look(text.slice(from, to), lower.slice(from, to));
      // No name before that place holds the letter.
      from =
        count === next.length ? to + 1 : at >= lower.length ? at : lower.lastIndexOf(END, at) + 1;
    }
    return;
  }
  for (let at = lower.indexOf(letters); at >= 0; ) {
    const from = at === 0 ? 0 : lower.lastIndexOf(END, at - 1) + 1;
    const end = lower.indexOf(END, at);
    const to = end < 0 ? lower.length : end;
    look(text.slice(from, to), lower.slice(from, to));
    at = end < 0 ? -1 : lower.indexOf(letters, to);
  }
}

/** Reads all names into `names`. `silent`: the folders that were asked and have not answered yet, also of a reading before this one. */
async function readNames(
  source: ProjectFilesSource,
  names: ProjectNames,
  silent: Set<string>,
): Promise<void> {
  /** One folder. When it does not answer it is left out, and a later reading asks it again. */
  const entriesOf = (folder: string, isStart: boolean): Promise<readonly InFolder[]> =>
    new Promise((resolve) => {
      const wait = setTimeout(() => {
        names.isWhole = false;
        silent.add(folder);
        resolve([]);
      }, SILENT_FOLDER_MS).unref();
      const goesOn = (): void => {
        if (!silent.has(folder)) wait.refresh();
      };
      const answer = async (): Promise<readonly InFolder[]> => {
        // git names it, and what stands there can be something else than a folder of the project.
        if (isStart && folder !== "." && (await source.lookAt(folder))?.kind !== "directory")
          return [];
        return source.list(folder, goesOn);
      };
      void answer()
        .catch((error: unknown) => {
          // Gone meanwhile is nothing missed; a folder that may not be read is.
          const code = error instanceof Error && "code" in error ? error.code : undefined;
          if (code !== "ENOENT" && code !== "ENOTDIR") names.isWhole = false;
          return [];
        })
        .then((entries) => {
          clearTimeout(wait);
          silent.delete(folder);
          resolve(entries);
        });
    });
  /** Folder by folder, the nearest first, to the end. */
  const walk = (
    from: readonly string[],
    standing: Standing,
    had?: ReadonlySet<string>,
  ): Promise<void> => {
    const folders = [...from];
    const take = async (folder: string, isStart: boolean): Promise<void> => {
      const entries = await entriesOf(folder, isStart);
      if (folder !== "." && entries.some(({ name }) => STORE_SIGNS.has(name))) return;
      for (const [index, { name, kind }] of entries.entries()) {
        if (index % NAMES_AT_ONCE === NAMES_AT_ONCE - 1) await letOthersRun();
        // A link can lead out of the project, or to another computer: it is not followed and not offered.
        if (NEVER.has(name) || (kind !== "file" && kind !== "directory")) continue;
        const where = folder === "." ? name : `${folder}/${name}`;
        const isRow = kind === "directory" && isStore(name, standing);
        if (had?.has(where) !== true) names.add(where, kind, isRow ? "last" : standing);
        if (kind === "directory" && !isRow) folders.push(where);
      }
    };
    return new Promise((resolve) => {
      let next = 0;
      let open = 0;
      const go = (): void => {
        while (next < folders.length && !names.isFull && open + silent.size < FOLDERS_AT_ONCE) {
          const folder = folders[next]!;
          const isStart = next < from.length;
          next += 1;
          if (silent.has(folder)) {
            names.isWhole = false;
            continue;
          }
          open += 1;
          void take(folder, isStart).finally(() => {
            open -= 1;
            go();
          });
        }
        if (open > 0) return;
        if (next < folders.length) names.isWhole = false;
        resolve();
      };
      go();
    });
  };

  const folders = new Set<string>();
  /** Repositories of their own: git names the folder and nothing in it. */
  const others: string[] = [];
  let before = "";
  const git = await source.named((some, isKept) => {
    for (const file of some) {
      const isFolder = file.endsWith("/");
      const where = isFolder ? file.slice(0, -1) : file;
      // git names a file in the middle of a merge more than once, one behind the other.
      if (where === before || where === "") continue;
      before = where;
      if (isFolder) others.push(where);
      else names.add(where, "file", isKept ? "kept" : "new");
      for (let one = isFolder ? where : parentOf(where); one !== "" && !folders.has(one); ) {
        folders.add(one);
        names.add(one, "directory", "kept");
        one = parentOf(one);
      }
    }
  });
  // Also in a folder that a repository around it leaves out as a whole: git has no word for what is in it.
  if (git === "none") return walk(["."], "new");
  names.hasGit = true;
  if (git === "part") names.isWhole = false;
  await walk(others, "new");
  const leftOut = await source.leftOut();
  if (leftOut === undefined) {
    const had = new Set<string>();
    for (const { text } of names.all()) {
      for (const one of text.split(END)) had.add(one);
      await letOthersRun();
    }
    return walk(["."], "last", had);
  }
  const inside: string[] = [];
  for (const one of leftOut) {
    const isFolder = one.endsWith("/");
    const where = isFolder ? one.slice(0, -1) : one;
    if (NEVER.has(nameOf(where)) || folders.has(where)) continue;
    names.add(where, isFolder ? "directory" : "file", "last");
    if (isFolder && !isStore(nameOf(where), "last")) inside.push(where);
  }
  return walk(inside, "last");
}

// ── the search ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A file that the chat names. */
interface Named {
  /** As the chat writes it. */
  readonly as: string;
  /** As the names of the project have it, once it was met there. */
  hit: Hit;
  isRead: boolean;
  /** git does not keep it. */
  isNew: boolean;
}

export function createProjectFiles(source: ProjectFilesSource, chat?: NamesOfChat): ProjectFiles {
  let known: ProjectNames | undefined;
  /** What stood at the paths that were looked at since the last reading. An answer goes on with the ones it began with. */
  let looks: Looks = new Map();
  let reading: { readonly names: ProjectNames; readonly done: Promise<void> } | undefined;
  let freshUntil = 0;
  const silent = new Set<string>();
  /** How the disk writes names that were not read, until the names are read again. */
  let spelt = new Map<string, string>();
  /** The letters that were asked for last. */
  let asked = "";
  /** The answer for them, so that asking on for the rest costs nothing. */
  let last:
    | {
        readonly query: string;
        readonly of: ProjectNames;
        readonly count: number;
        readonly ofChat: number;
        readonly found: FoundHits;
      }
    | undefined;
  /** The rows of an answer that was not the whole one: who asks on for the rest has them on the screen, and none moves under the mark. */
  let shown:
    | { readonly query: string; readonly names: readonly string[]; readonly at: number }
    | undefined;

  const begin = (): void => {
    if (reading !== undefined || performance.now() < freshUntil) return;
    if (silent.size >= FOLDERS_AT_ONCE) return; // it could read nothing, and what is known is more
    const from = performance.now();
    const names = new ProjectNames();
    const done = readNames(source, names, silent)
      .catch(() => {
        names.isWhole = false;
      })
      .then(() => {
        known = names;
        looks = new Map();
        spelt = new Map();
        last = undefined;
        reading = undefined;
        const now = performance.now();
        freshUntil = now + Math.max(FRESH_MS, REST * (now - from));
      });
    reading = { names, done };
  };
  /** What does not answer counts as not there, and in its folder nothing more is asked until it has. */
  const lookAtAll = async (into: Looks, names: readonly string[]): Promise<void> => {
    const some = new Set(names.filter((name) => !into.has(name)));
    const ask = (name: string): Promise<LookedAt | undefined> | LookedAt | undefined => {
      // The folder around it named it, so it is there.
      if (silent.has(name)) return { kind: "directory" };
      return isInFolderOf(silent, name) ? undefined : source.lookAt(name);
    };
    const looking = [...some].map(async (name) => {
      const is = await ask(name);
      if (some.delete(name)) into.set(name, is);
      else silent.delete(parentOf(name));
    });
    let wait: ReturnType<typeof setTimeout> | undefined;
    const isOver = new Promise((resolve) => {
      wait = setTimeout(resolve, SILENT_FOLDER_MS).unref();
    });
    await Promise.race([Promise.all(looking), isOver]);
    clearTimeout(wait);
    for (const name of some) {
      into.set(name, undefined);
      if (parentOf(name) !== "") silent.add(parentOf(name));
    }
    some.clear();
  };

  /** What fits, the best first; undefined when other letters are asked for meanwhile: nobody waits for these any more. */
  const search = async (
    names: ProjectNames,
    query: string,
    seen: Looks,
  ): Promise<FoundHits | undefined> => {
    const ofChat = chat?.names() ?? new Set<string>();
    if (
      last?.query === query &&
      last.of === names &&
      last.count === names.count &&
      last.ofChat === ofChat.size
    )
      return last.found;
    asked = query;
    const letters = askedFor(query);
    const best = bestHits(MOST_ROWS);
    // What the chat names is looked up by itself: it can be newer than the last reading, or lie in a store.
    const named = new Map<string, Named>();
    const spellings = new Map<string, Named>();
    for (const as of ofChat) {
      const lower = as.toLowerCase();
      const rank = rankOf(as, lower, letters);
      if (rank === undefined) continue;
      const hit: Hit = { name: as, kind: "file", rank: rank * 2, isLast: true };
      const one = { as, hit, isRead: false, isNew: false };
      named.set(as, one);
      spellings.set(inOneForm(lower), one);
    }
    /** What git leaves out in a folder that the chat names, and one looks at it. */
    const beside = bestHits(MOST_ROWS);
    /** The files that fit and git does not leave out, in small letters. */
    const others: string[] = [];
    let since = performance.now();
    for (const part of names.all()) {
      const { kind, standing } = part;
      showNames(part, letters, (where, lower) => {
        const rank = rankOf(where, lower, letters);
        if (rank === undefined) return;
        const isLast = standing === "last";
        const hit = {
          name: where,
          kind,
          // A folder comes behind the files that fit as well.
          rank: rank * 2 + (kind === "directory" ? 1 : 0),
          isLast,
        };
        if (ofChat.size === 0) return best.look(hit);
        if (kind === "directory") {
          if (named.get(where)?.isRead === false) {
            named.delete(where);
            spellings.delete(inOneForm(lower));
          }
          return best.look(hit);
        }
        if (!isLast) others.push(lower);
        const one = named.get(where) ?? spellings.get(inOneForm(lower));
        if (one !== undefined && (!one.isRead || one.as === where)) {
          if (one.isRead) best.look(one.hit); // that was another file: this disk tells capital letters apart
          Object.assign(one, { hit, isRead: true, isNew: standing !== "kept" });
        } else if (isLast && kindOfFile(where) !== undefined && isInFolderOf(ofChat, where))
          beside.look(hit);
        else best.look(hit);
      });
      if (performance.now() - since < HOLD_MS) continue;
      await letOthersRun();
      if (asked !== query) return undefined;
      since = performance.now();
    }
    /** Their names, with and without the ending. */
    const kept = new Set<string>();
    /**
     * A build makes many files out of those that git keeps, and after it `@cart` is still src/cart.js. So what git leaves out stands
     * first only when the chat names the file and git keeps none of that name, or when it is something one looks at.
     */
    const isBuilt = (name: string, isNamed: boolean): boolean => {
      const what = kindOfFile(name);
      if (what === undefined && !isNamed) return true;
      if (what !== undefined && isNamed) return false;
      const own = nameOf(name).toLowerCase();
      return kept.has(what === undefined || what === "page" ? stemOf(own) : own);
    };
    const begun = chat?.since() ?? Infinity;
    const isOfChat = (look: LookedAt | undefined): look is LookedAt =>
      look?.kind === "file" && look.changedAt !== undefined && look.changedAt >= begun;
    const show = (hit: Hit, isNew: boolean, as = hit.name): void => {
      const look = seen.get(hit.name);
      if (!isOfChat(look)) {
        if (look !== undefined || !seen.has(hit.name)) best.look(hit);
        return;
      }
      const isMade =
        look.madeAt !== undefined &&
        look.madeAt >= begun &&
        (isNew || hit.isLast === true) &&
        !chat!.isEdited(as);
      best.look({
        name: hit.name,
        kind: "file",
        rank: hit.rank,
        changedAt: look.changedAt!,
        why: whyOfChat(hit.name, isMade, look.changedAt!),
      });
    };
    /** One of them can be a moment old, so what is known of it does not count. */
    const lookAgainAt = (some: readonly string[]): Promise<void> => {
      for (const name of some) seen.delete(name);
      return lookAtAll(seen, some);
    };

    const newest = [...named.values()].slice(-FILES_OF_CHAT);
    const older = [...named.values()].slice(0, -FILES_OF_CHAT);
    await lookAgainAt(newest.map(({ hit }) => hit.name));
    const isThere = ({ hit }: Named): boolean => seen.get(hit.name) !== undefined;
    const unread = newest.filter((one) => !one.isRead && isThere(one));
    await Promise.all(
      unread.map(async (one) => {
        const name = spelt.get(one.as) ?? (await (source.spelled ?? (async (as) => as))(one.as));
        if (name !== undefined) spelt.set(one.as, name);
        if (name === one.as) return;
        one.hit = { ...one.hit, name: name ?? one.as };
        seen.set(one.hit.name, name === undefined ? undefined : await source.lookAt(name));
      }),
    );
    const { hits, isCut } = beside.take();
    // Only what git leaves out is compared with them.
    if (hits.length > 0 || newest.some((one) => one.hit.isLast === true && isThere(one))) {
      for (const [index, lower] of others.entries()) {
        if (index % NAMES_AT_ONCE === NAMES_AT_ONCE - 1) await letOthersRun();
        const name = nameOf(lower);
        kept.add(name).add(stemOf(name));
      }
    }
    const unsure = unread
      .map(({ hit }) => hit.name)
      .filter((name) => names.hasGit && isOfChat(seen.get(name)) && isBuilt(name, true));
    const out = unsure.length === 0 ? undefined : await source.whichLeftOut?.([...new Set(unsure)]);
    const had = new Set<string>();
    for (const one of [...newest, ...older.filter(({ isRead }) => isRead)]) {
      const { hit, isNew, isRead, as } = one;
      if (had.has(hit.name)) continue; // the chat writes it in two ways
      had.add(hit.name);
      const isLeftOut = isRead ? hit.isLast === true : out?.has(hit.name) === true;
      if (isLeftOut && isBuilt(hit.name, true)) best.look(hit);
      else show(hit, isNew, as);
    }

    const toLookAt: Hit[] = [];
    for (const hit of hits) {
      if (isBuilt(hit.name, false)) best.look(hit);
      else toLookAt.push(hit);
    }
    const until = performance.now() + LOOK_MS;
    for (let at = 0; at < toLookAt.length; at += FILES_OF_CHAT) {
      const some = toLookAt.slice(at, at + FILES_OF_CHAT);
      if (at === 0 || performance.now() < until) await lookAgainAt(some.map(({ name }) => name));
      for (const hit of some) show(hit, true);
    }
    if (asked !== query) return undefined;
    const all = best.take();
    const found = { hits: all.hits, isCut: all.isCut || isCut };
    last = { query, of: names, count: names.count, ofChat: ofChat.size, found };
    return found;
  };

  return {
    begin,
    async find(query) {
      begin();
      const isAgain = shown?.query === query && performance.now() - shown.at < PAUSE_MS;
      if (!isAgain) {
        shown = undefined;
        last = undefined;
      }
      if (reading !== undefined && (known === undefined || isAgain)) {
        await Promise.race([reading.done, new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
      }
      const isFirst = known === undefined;
      const names = known ?? reading?.names ?? new ProjectNames();
      const seen = looks;
      const found = await search(names, query, seen);
      if (found === undefined || asked !== query)
        return { entries: [], complete: false, all: false };
      const stay = isAgain ? shown!.names : [];
      const order = [...new Set([...stay, ...found.hits.map(({ name }) => name)])];
      // A path that nothing here knows is offered when all of it is typed.
      const rows = order.length > 0 ? order.slice(0, MOST_ROWS) : [query];
      const until = performance.now() + LOOK_MS;
      for (let at = 0; at < rows.length && (at === 0 || performance.now() < until); ) {
        const next = rows.findIndex((name, index) => index >= at && !seen.has(name));
        if (next < 0) break;
        at = next + (next < FIRST_ROWS ? FIRST_ROWS : ROWS_AT_ONCE);
        await lookAtAll(seen, rows.slice(next, at));
        if (asked !== query) return { entries: [], complete: false, all: false };
      }
      const end = rows.findIndex((name) => !seen.has(name));
      const hits = new Map(found.hits.map((hit) => [hit.name, hit]));
      let closed: string | undefined;
      const entries = rows.slice(0, end < 0 ? rows.length : end).flatMap((name) => {
        const look = seen.get(name);
        if (look?.kind === "closed") closed ??= look.closed ?? name;
        if (look === undefined || look.kind === "closed") return [];
        const { isLast, changedAt, why } = hits.get(name) ?? {};
        return [
          {
            name,
            kind: look.kind,
            ...(isLast === true ? { isLast } : {}),
            ...(changedAt === undefined ? {} : { changedAt }),
            ...(why !== undefined ? { why } : isLast && names.hasGit ? { why: LEFT_OUT } : {}),
          },
        ];
      });
      const complete = reading === undefined && names === known && end < 0;
      const all = !isFirst && names.isWhole;
      shown = complete
        ? undefined
        : {
            query,
            names: isFirst ? [] : entries.map(({ name }) => name),
            at: performance.now(),
          };
      return {
        entries,
        complete,
        all,
        ...(isFirst ? { read: names.count } : {}),
        ...(found.isCut ? { isCut: true } : {}),
        ...(complete && entries.length === 0 ? { nothing: nothingFor(query, closed, all) } : {}),
      };
    },
  };
}

const SENT_AS_IT_IS = "Enter sends it as you wrote it.";
const SENT = "Enter sends it.";
function nothingFor(query: string, closed: string | undefined, all: boolean): readonly string[] {
  if (closed !== undefined) {
    const isClosed = `${nameOf(closed)} stays closed.`;
    return [`${isClosed} ${SENT_AS_IT_IS}`, `${isClosed} ${SENT}`];
  }
  const nothing = `Nothing found for “${query}”`;
  return all
    ? [`${nothing}. ${SENT_AS_IT_IS}`, `Nothing found. ${SENT}`]
    : [
        `${nothing}, but not every folder could be read. ${SENT_AS_IT_IS}`,
        `Not found in what could be read. ${SENT}`,
      ];
}

// ── the project of a chat ─────────────────────────────────────────────────────────────────────────────────────────────────

interface LooksIntoFolders {
  listEntries(
    folder: string,
    options?: SandboxListEntriesOptions,
  ): Promise<readonly SandboxDirectoryEntry[]>;
  listFiles(folder: string): Promise<readonly string[]>;
}

export interface ChatProjectFiles {
  readonly findPaths: ProjectFiles["find"];
  /** One folder, with the kinds. What git leaves out stands last. Throws where the chat may not look. */
  readonly listPathEntries: ChatCompletionListPathEntries;
}

/** Names of one folder that are listed. */
const MOST_IN_A_FOLDER = 10_000;
/** No file has a longer path. Each folder on the way to one is looked at, and tens of thousands of them are more than fit on the stack. */
const LONGEST_PATH = 4_096;
/** What was seen of the folders on the way to a file holds so long. */
const FOLDERS_FRESH_MS = 5_000;
/** A chat that is not ready after this time does not get ready for one list. */
const STARTING_MS = 60_000;

/**
 * The files for the `@` list of a chat in the folder `root`. `looks` is the chat's own way into folders, and undefined until it has
 * started; until then the same rules hold for a way of its own, so that the list is there from the first moment. `leftOut` says which
 * of some paths git leaves out.
 */
export function chatProjectFiles(
  root: string,
  looks: () => LooksIntoFolders | undefined,
  chat?: NamesOfChat,
  leftOut: (root: string, paths: readonly string[]) => Promise<ReadonlySet<string>> = async () =>
    new Set(),
): ChatProjectFiles {
  // A home folder is no project: its folders are many, and macOS asks the person before a program reads some of them.
  const inside = path.relative(path.resolve(root), homedir());
  const holdsHome = !inside.startsWith("..") && !path.isAbsolute(inside);
  const closedPaths = chatForbiddenPaths(root);
  let own: LooksIntoFolders | undefined;
  const look = (): LooksIntoFolders =>
    looks() ??
    (own ??= new LocalSandbox({
      mode: "local",
      root,
      antiLeak: { forbiddenPaths: closedPaths, forbiddenNames: [...CHAT_FORBIDDEN_NAMES] },
    }));
  // Asking about one path costs milliseconds. Only what has the name of a closed one is asked about, for a search can find a thousand.
  const closedNames = new Set(
    [...closedPaths, ...CHAT_FORBIDDEN_NAMES].map((one) => path.basename(one).toLowerCase()),
  );
  const isClosed = async (where: string): Promise<boolean> =>
    closedNames.has(nameOf(where).toLowerCase()) &&
    (await classifyCompletionEntry(where, (one) => look().listFiles(one))) === "denied";

  type FolderState = "open" | { readonly closed: string } | undefined;
  let folders = new Map<string, Promise<FolderState>>();
  const waiting = new Set<string>();
  let foldersUntil = 0;
  /** Undefined for a folder that is not there or is a link: a link can lead to another computer, and nobody asked for that. */
  const stateOf = (folder: string): Promise<FolderState> => {
    const known = folders.get(folder);
    if (known !== undefined) return known;
    const state = (async (): Promise<FolderState> => {
      if (folder === "")
        return (await classifyCompletionEntry(".", (one) => look().listFiles(one))) === "denied"
          ? { closed: path.basename(root) }
          : "open";
      const around = await stateOf(parentOf(folder));
      if (around !== "open") return around;
      if (!(await lstat(path.join(root, folder))).isDirectory()) return undefined;
      return (await isClosed(folder)) ? { closed: folder } : "open";
    })().catch(() => undefined);
    folders.set(folder, state);
    waiting.add(folder);
    void state.then((is) => {
      waiting.delete(folder);
      // What is not there can be made in the next moment, and a chart in it.
      if (is === undefined) folders.delete(folder);
    });
    return state;
  };
  const lookAt = async (asked: string): Promise<LookedAt | undefined> => {
    const where = asked.replace(/\/{2,}/gu, "/"); // for the disk a run of slashes is one
    if (where.length > LONGEST_PATH) return undefined;
    if (where.split(path.sep === "/" ? "/" : /[\\/]/u).includes("..") || path.isAbsolute(where))
      return undefined;
    if (performance.now() > foldersUntil) {
      // Who has not answered yet is not asked a second time.
      folders = new Map([...folders].filter(([folder]) => waiting.has(folder)));
      foldersUntil = performance.now() + FOLDERS_FRESH_MS;
    }
    const around = await stateOf(parentOf(where));
    if (around !== "open") return around && { kind: "closed", closed: around.closed };
    try {
      const found = await lstat(path.join(root, where));
      if (!found.isFile() && !found.isDirectory()) return undefined;
      if (await isClosed(where)) return { kind: "closed", closed: where };
      return {
        kind: found.isDirectory() ? "directory" : "file",
        madeAt: found.birthtimeMs,
        // A command can give a file its old date, but not the time of that.
        changedAt: Math.max(found.mtimeMs, found.ctimeMs),
      };
    } catch {
      return undefined;
    }
  };

  const isThere = (where: string): Promise<boolean> =>
    lstat(path.join(root, where)).then(
      () => true,
      () => false,
    );
  /** Of a path that is there. The folder is read only where another spelling leads to something too. */
  const spelled = async (where: string): Promise<string | undefined> => {
    let so = "";
    for (const name of where.split("/")) {
      const before = so === "" ? "" : `${so}/`;
      const others = [
        name.toUpperCase(),
        name.toLowerCase(),
        name.normalize("NFC"),
        name.normalize("NFD"),
      ];
      const isOther = others.map((one) => one !== name && isThere(before + one));
      let is: string | undefined = name;
      if ((await Promise.all(isOther)).includes(true)) {
        const all: readonly string[] = await readdir(path.join(root, so)).catch(() => []);
        const form = inOneForm(name.toLowerCase());
        is = all.includes(name) ? name : all.find((one) => inOneForm(one.toLowerCase()) === form);
      }
      if (is === undefined) return undefined;
      so = before + is;
    }
    return so;
  };

  const files = createProjectFiles(
    {
      async list(folder, goesOn) {
        if (folder !== "." && (await isClosed(folder))) return [];
        const at = path.join(root, folder);
        const isLarge = (await lstat(at)).size > LARGE_FOLDER_BYTES;
        if (!isLarge) return (await readdir(at, { withFileTypes: true })).map(inFolder);
        const entries: InFolder[] = [];
        for await (const entry of await opendir(at, { bufferSize: NAMES_IN_A_PIECE }))
          if (entries.push(inFolder(entry)) % NAMES_IN_A_PIECE === 0) goesOn?.();
        return entries;
      },
      named: (take) => namedByGit(root, take),
      async leftOut() {
        const names: string[] = [];
        const isDone = await askGit(
          root,
          ["-o", "-i", "--exclude-standard", "--directory"],
          (some) => names.push(...some),
        );
        return isDone ? names : undefined;
      },
      lookAt,
      spelled,
      async whichLeftOut(paths) {
        const out = await leftOut(root, [".", ...paths]);
        // Where a repository around it leaves out the whole project, that says nothing about a file.
        return out.has(".") ? new Set() : out;
      },
    },
    chat,
  );

  /** The names of the last folder that was cut: each further letter asks for them again, and reading them can take a second. */
  let large:
    | {
        readonly from: LooksIntoFolders;
        readonly folder: string;
        readonly names: readonly SandboxDirectoryEntry[];
      }
    | undefined;
  let forgetLarge: ReturnType<typeof setTimeout> | undefined;
  const namesIn = async (
    from: LooksIntoFolders,
    folder: string,
    start: string,
  ): Promise<readonly SandboxDirectoryEntry[]> => {
    if (start !== "" && large?.from === from && large.folder === folder) return large.names;
    const names = await from.listEntries(folder, { maxFileMetadataEntries: 0 });
    if (names.length > MOST_IN_A_FOLDER) {
      large = { from, folder, names };
      clearTimeout(forgetLarge);
      forgetLarge = setTimeout(() => (large = undefined), FOLDERS_FRESH_MS).unref();
    }
    return names;
  };
  const listed = async (
    from: LooksIntoFolders,
    folder: string,
    start: string,
  ): Promise<ChatCompletionFolder> => {
    const fits = (await namesIn(from, folder, start))
      .filter(({ name }) => name !== "" && name.startsWith(start))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    const all = fits.slice(0, MOST_IN_A_FOLDER);
    // The look-behind lets a long run of slashes be read once, not again from each slash.
    const below = folder.replace(/^(?:\.\/+)+/u, "").replace(/(?<!\/)\/+$/u, "");
    const pathOf = (name: string): string =>
      below === "" || below === "." ? name : `${below}/${name}`;
    const kinds = await Promise.all(
      all.map(async ({ name, kind }) =>
        (kind === "file" || kind === "directory") && !closedNames.has(name.toLowerCase())
          ? kind
          : classifyCompletionEntry(pathOf(name), (one) => from.listFiles(one)),
      ),
    );
    const out = await leftOut(root, [".", ...all.map(({ name }) => pathOf(name))]);
    const rows = all.flatMap(({ name }, index): ChatCompletionPathEntry[] => {
      const kind = kinds[index]!;
      if (kind === "denied") return [];
      // Where a repository around it leaves out the whole project, that says nothing about a file.
      const isLast = !out.has(".") && out.has(pathOf(name));
      return [{ name, kind, ...(isLast ? { isLast, why: LEFT_OUT } : {}) }];
    });
    return fits.length > all.length ? Object.assign(rows, { isCut: true as const }) : rows;
  };

  return {
    async listPathEntries(folder, start = "") {
      const isStarting = looks() === undefined;
      if (!holdsHome) files.begin();
      try {
        return await listed(look(), folder, start);
      } catch (error) {
        // Folders outside the project can be open to the chat, and it says so once it has started.
        for (let waited = 0; isStarting && waited < STARTING_MS; waited += WAIT_MS) {
          const ready = looks();
          if (ready !== undefined) return listed(ready, folder, start);
          await new Promise((resolve) => setTimeout(resolve, WAIT_MS).unref());
        }
        throw error;
      }
    },
    async findPaths(query) {
      if (!holdsHome) return files.find(query);
      const nothing = [
        `Omega searches in a project, not in your home folder. ${SENT_AS_IT_IS}`,
        `No search in your home folder. ${SENT}`,
      ];
      return { entries: [], complete: true, all: false, nothing };
    },
  };
}

/** The files that git keeps, then the new ones that it does not leave out. Only names: git reads no file for it. */
async function namedByGit(
  root: string,
  take: (names: readonly string[], isKept: boolean) => void,
): Promise<"all" | "part" | "none"> {
  let count = 0;
  const others = await repositoriesInside(root);
  const kept = await askGit(root, ["-c"], (names) => {
    count += names.length;
    take(others.size === 0 ? names : names.map((one) => (others.has(one) ? `${one}/` : one)), true);
  });
  if (!kept && count === 0) return "none";
  const isDone = await askGit(root, ["-o", "--exclude-standard"], (names) => {
    count += names.length;
    take(names, false);
  });
  return count === 0 ? "none" : kept && isDone ? "all" : "part";
}

/** Nobody has a longer list of repositories. */
const LONGEST_LIST_BYTES = 1024 * 1024;

/** The folders that `.gitmodules` names. git keeps each of them as one name, as if it were a file. */
async function repositoriesInside(root: string): Promise<ReadonlySet<string>> {
  const file = path.join(root, ".gitmodules");
  // Only a plain file: a link can lead to one without an end.
  const found = await lstat(file).catch(() => undefined);
  if (found?.isFile() !== true || found.size > LONGEST_LIST_BYTES) return new Set();
  const text = await readFile(file, "utf8").catch(() => "");
  return new Set(
    text.split("\n").flatMap((line) => {
      const [key, ...value] = line.split("=");
      return key?.trim() === "path" ? [value.join("=").trim()] : [];
    }),
  );
}

/** `git ls-files`, whose names are handed on as they come. False when it did not get to its end. */
function askGit(
  root: string,
  which: readonly string[],
  take: (names: readonly string[]) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn("git", [...NO_GIT_PROGRAMS, "ls-files", ...which, "-z"], {
        cwd: root,
        env: { ...process.env, ...NO_GIT_FETCH },
        stdio: ["ignore", "pipe", "ignore"],
      });
      const text = new StringDecoder("utf8");
      let rest = "";
      const silent = setTimeout(() => child.kill(), SILENT_GIT_MS);
      child.stdout?.on("data", (chunk: Buffer) => {
        silent.refresh();
        const names = (rest + text.write(chunk)).split(END);
        rest = names.pop()!;
        if (names.length > 0) take(names);
      });
      const end = (isDone: boolean): void => {
        clearTimeout(silent);
        resolve(isDone);
      };
      child.on("error", () => end(false));
      child.on("close", (code) => end(code === 0));
    } catch {
      resolve(false);
    }
  });
}
