/**
 * The folder in which a team writes when Omega was started in the home folder.
 *
 * Agents that write work in a copy of the open folder. The home folder is none to copy: it holds everything a person owns, and
 * files that a shell or the computer starts by itself. So a team that writes there gets ONE folder below it, the one the
 * person named or a new one named after the work, and only that folder is copied, read and written. The question before the
 * start says which one. In every other folder nothing of this holds, and the team works in the open folder.
 */
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { JsonObject } from "@omega/core";
import { ownField, regExpTest } from "../own-fields.js";
import { goesOnFrom } from "./goes-on.js";
import { placeOnDisk } from "./looking-commands.js";
import { objectionToSpelling } from "./windows-names.js";

/** Whether this folder is the person's home folder, whatever links lead to it. */
export function isHomeFolder(folder: string = process.cwd()): boolean {
  const home = homedir();
  return path.resolve(folder) === path.resolve(home) || placeOnDisk(folder) === placeOnDisk(home);
}

/** Where a team works. */
export interface TeamFolder {
  /** The folder itself. */
  readonly folder: string;
  /** From the home folder, with `/`: `space-game`, `work/shop`. */
  readonly name: string;
  /** It is made for this work. */
  readonly isNew: boolean;
  /** The person named it in the message, or this chat has worked in it already. A folder of theirs that they did not name is asked about. */
  readonly isKnown: boolean;
  /** A file as the call names it, from the top of this folder. */
  readonly inside: (file: string) => string;
}
/** No folder can be taken, and why, in words for the model. */
export interface NoTeamFolder {
  readonly why: string;
}

const HERE =
  "The home folder itself is none for agents that write: they would work in a copy of everything the person owns, beside the files that start with each login. " +
  "Say so in one sentence, and that a folder of its own is needed; then name a new one after the work in `newFolder`.";

/** Of the system and of installed programs, on any of the three systems, and what the shell finds programs in. */
const NOT_THE_PERSONS =
  /(?:^|\/)(?:library|applications|appdata|application data|local settings|scoop|snap|bin|sbin|node_modules)(?:\/|$)/iu;
/** Folders that hold all of something. One below them is fine. */
const HOLDS_EVERYTHING =
  /^(?:desktop|documents|downloads|music|movies|pictures|videos|public|templates|onedrive[^/]*|dropbox|google drive|icloud drive|creative cloud files)$/iu;
/** Folders of nearly every project: `src/main.js` is a file of the project that is asked for, and none of `~/src`. */
const OF_A_PROJECT =
  /^(?:src|lib|libs|app|apps|test|tests|spec|public|static|assets|images|img|styles|css|js|scripts|server|client|packages|components|pages|docs|data|config|include|cmd|internal)$/iu;
/** Words of a wish that say nothing about the work. */
const FILLERS = new Set(
  "a an the me us my our your this that it some please can could you i we want need to for of with and in on using use create make build write develop code program do give get new small simple nice good fast quick real complete full whole best awesome cool many lots agents agent swarm team".split(
    " ",
  ),
);

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const WRITES = /^(?:implement|fix|package)$/u;
const LIKE_A_FILE = /[/\\]|\.[a-z][a-z0-9]{0,11}$/iu;

/** The files that the parts of a call write: in the short form `files`, in the long one the paths in `scope` of a part that writes. */
function filesOfCall(given: JsonObject): readonly string[] {
  return list(ownField(given, "children")).flatMap((part) => {
    if (!isObject(part)) return [];
    const files = list(ownField(part, "files"));
    const named =
      files.length > 0
        ? files
        : regExpTest(WRITES, text(ownField(part, "role")))
          ? list(ownField(part, "scope")).filter((one) => regExpTest(LIKE_A_FILE, text(one)))
          : [];
    return named.map(text).filter((one) => one !== "");
  });
}

/** `~/work/shop/a.js` and `/home/sam/work/shop/a.js` as `work/shop/a.js`; undefined for a path that is written from another place. */
function belowHome(entry: string, home: string): string | undefined {
  const bare = entry.replace(/^["'`]|["'`]$/gu, "").replaceAll("\\", "/");
  if (bare === "~") return "";
  if (bare.startsWith("~/")) return path.posix.normalize(bare.slice(2)).replace(/\/$/u, "");
  if (!path.isAbsolute(bare)) return undefined;
  for (const one of [home, placeOnDisk(home) ?? home]) {
    const own = path.relative(one, path.resolve(bare)).split(path.sep).join("/");
    if (own !== ".." && !own.startsWith("../") && !path.isAbsolute(own)) return own;
  }
  return undefined;
}

/** A name for a folder out of the words for the work: `space-game`. */
export function folderName(words: string): string {
  const all = words
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
  const own = all.filter((word) => !FILLERS.has(word));
  const name = (own.length > 0 ? own : all).slice(0, 3).join("-").slice(0, 40).replace(/-+$/u, "");
  return name === "" ? "omega-project" : name;
}

/** Whether `real` coincides with, lies inside, or contains a directory on PATH below `realHome`. */
function isPathDirectory(real: string, realHome: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env["PATH"] ?? env["Path"] ?? "";
  for (const entry of raw.split(path.delimiter)) {
    const trimmed = entry.trim();
    if (trimmed === "" || trimmed === ".") continue;
    const expanded =
      trimmed === "~"
        ? realHome
        : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
          ? path.join(realHome, trimmed.slice(2))
          : trimmed;
    const resolved = placeOnDisk(expanded) ?? path.resolve(expanded);
    if (resolved === realHome) continue;
    const relToPath = path.relative(resolved, real).split(path.sep).join("/");
    if (relToPath === "" || (relToPath !== ".." && !relToPath.startsWith("../") && !path.isAbsolute(relToPath)))
      return true;
    const pathInHome = path.relative(realHome, resolved).split(path.sep).join("/");
    const isBelowHome =
      pathInHome !== "" && pathInHome !== ".." && !pathInHome.startsWith("../") && !path.isAbsolute(pathInHome);
    if (isBelowHome) {
      const pathInCandidate = path.relative(real, resolved).split(path.sep).join("/");
      if (pathInCandidate === "" || (pathInCandidate !== ".." && !pathInCandidate.startsWith("../") && !path.isAbsolute(pathInCandidate)))
        return true;
    }
  }
  return false;
}

/** Why agents may not write in this folder below home; undefined when they may. */
function objectionTo(name: string, home: string): string | undefined {
  if (path.isAbsolute(name) || /^[a-z]:/iu.test(name) || name === ".." || name.startsWith("../"))
    return "it lies outside the home folder";
  const hidden = name.split("/").find((part) => part.startsWith("."));
  if (hidden !== undefined)
    return `~/${name} is hidden, and hidden folders hold settings of programs`;
  if (/[\p{Cc}\p{Cf}<>:"|?*]/u.test(name)) return "its name has signs that no folder should have";
  if (regExpTest(NOT_THE_PERSONS, name)) return `~/${name} belongs to the system or to programs`;
  if (regExpTest(HOLDS_EVERYTHING, name))
    return `~/${name} holds everything of its kind that the person has; a folder below it is fine`;
  const odd = objectionToSpelling(name);
  if (odd !== undefined) return odd;
  const folder = path.join(home, name);
  const [real, realHome] = [placeOnDisk(folder), placeOnDisk(home)];
  if (real === undefined || realHome === undefined) return `~/${name} cannot be looked at`;
  const own = path.relative(realHome, real).split(path.sep).join("/");
  if (own === "" || own === ".." || own.startsWith("../") || path.isAbsolute(own))
    return `~/${name} is a link that leads out of the folders below home`;
  if (own !== name) return objectionTo(own, realHome);
  if (isPathDirectory(real, realHome))
    return `~/${name} is on PATH, where the shell finds programs`;
  if (goesOnFrom(home, name) !== undefined) return `what lies in ~/${name} starts by itself`;
  return existsSync(folder) && !lstatSync(real).isDirectory() ? `~/${name} is a file` : undefined;
}

/** What stands at the top of a project. */
const TOP_OF_A_PROJECT = [
  ".git",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "index.html",
  "Makefile",
];

/** The folder of a project that all these files share; undefined when they are named from the top of one. */
function folderOfFiles(files: readonly string[], home: string): string | undefined {
  const all = files.map((file) =>
    (belowHome(file, home) ?? file.replaceAll("\\", "/").replace(/^\.\//u, "")).split("/"),
  );
  const first = all[0]!;
  let deepest: string | undefined;
  for (let at = 0; at < first.length; at += 1) {
    if (!all.every((parts) => parts.length > at + 1 && parts[at] === first[at])) break;
    if (regExpTest(OF_A_PROJECT, first[at]!)) break;
    deepest = first.slice(0, at + 1).join("/");
    const folder = path.join(home, deepest);
    if (!existsSync(folder) || TOP_OF_A_PROJECT.some((name) => existsSync(path.join(folder, name))))
      break;
  }
  return deepest;
}

/** Something lies in this folder. One that is there and empty can be taken like a new one. */
function isInUse(folder: string): boolean {
  try {
    return readdirSync(folder).length > 0;
  } catch {
    return existsSync(folder);
  }
}

/** `space-game`, or `space-game-2` when that is there. */
function freeName(name: string, home: string): string {
  for (let nth = 1; ; nth += 1) {
    const one = nth === 1 ? name : `${name}-${nth}`;
    if (!isInUse(path.join(home, one))) return one;
  }
}

/** Where the teams of one chat work. It keeps what it once said for a call: the question names the folder before it is there. */
export class TeamPlaces {
  /** Folders this chat has worked in, or was allowed to. */
  private readonly known = new Set<string>();
  private readonly said = new Map<string, TeamFolder>();
  /** The folders this chat has made, by the names it was asked for. */
  private readonly made = new Map<string, string>();
  /** Calls whose folder a question has named. */
  private readonly shown = new Set<string>();

  /** The open folder of the chat. */
  open: string = process.cwd();

  /** `wish`: what the person wrote in the message that is answered now. */
  constructor(private readonly wish: () => string = () => "") {}

  /** The folder for a call whose agents write, in a chat whose open folder is home; undefined for every other one. */
  of(given: JsonObject): TeamFolder | NoTeamFolder | undefined {
    const files = filesOfCall(given);
    if (files.length === 0 || !isHomeFolder(this.open)) return undefined;
    const key = keyOf(given);
    const before = this.said.get(key);
    // Something can have come there since the question: then it is no new folder any more.
    if (
      before !== undefined &&
      !(before.isNew && isInUse(before.folder) && !this.known.has(before.folder))
    )
      return { ...before, isKnown: this.isKnown(before) };
    if (before !== undefined) this.made.clear();
    const found = this.find(given, files, path.resolve(this.open));
    if (!("why" in found)) this.said.set(key, found);
    return found;
  }

  private find(
    given: JsonObject,
    files: readonly string[],
    home: string,
  ): TeamFolder | NoTeamFolder {
    const [asked, wanted] = ["folder", "newFolder"].map((field) => {
      const entry = text(ownField(given, field)).replace(/(?<=.)[/\\]+$/u, "");
      if (entry === "") return undefined;
      return belowHome(entry, home) ?? path.posix.normalize(entry.replaceAll("\\", "/"));
    });
    if ([asked, wanted].some((one) => one === "" || one === "." || one === "here"))
      return { why: HERE };
    const isThere = (name: string | undefined): name is string =>
      name !== undefined && !path.isAbsolute(name) && !/^[a-z]:/iu.test(name) && isInUse(path.join(home, name));
    const ofFiles = asked ?? wanted ?? folderOfFiles(files, home);
    // What this chat has made for the same name is meant again, and nothing else that is there.
    const fresh =
      wanted ??
      ofFiles ??
      folderName(text(ownField(given, "name")) || text(ownField(given, "task")) || this.wish());
    const existing = [wanted === undefined ? ofFiles : asked, this.made.get(fresh)].find(isThere);
    const objection = objectionTo(existing ?? fresh, home);
    if (objection !== undefined)
      return {
        why: `Agents cannot write there: ${objection}. Name a folder of a project in \`folder\`, or a new one in \`newFolder\`.`,
      };
    const name = existing ?? freeName(fresh, home);
    const folder = path.join(home, name);
    const place = { folder, name, isNew: existing === undefined };
    if (place.isNew) this.made.set(fresh, name);
    const prefixes = [...new Set([name, fresh])].map((one) => `${one}/`);
    const inside = (file: string): string => {
      const own = belowHome(file, home);
      const whole = own ?? file.replaceAll("\\", "/").replace(/^\.\//u, "");
      // A project `shop` can have a folder `shop` in it: then `shop/a.js` is meant from its top.
      const prefix = prefixes.find(
        (one) =>
          whole.startsWith(one) && (own !== undefined || !existsSync(path.join(folder, one))),
      );
      if (prefix !== undefined) return whole.slice(prefix.length);
      // Another place of home stays another place: it is none that this team reaches.
      return own === undefined ? file : path.join(home, own);
    };
    return { ...place, isKnown: this.isKnown(place), inside };
  }

  private isKnown({ folder, name, isNew }: Pick<TeamFolder, "folder" | "name" | "isNew">): boolean {
    if (isNew || this.known.has(folder)) return true;
    const last = path.posix.basename(name).toLowerCase();
    const wish = this.wish().toLowerCase();
    return wish.split(/[^\p{L}\p{N}._-]+/u).some((word) => word.replace(/[._-]+$/u, "") === last);
  }

  /** The person said yes to this folder, or a team has worked in it. */
  worksIn({ folder }: TeamFolder): void {
    this.known.add(folder);
  }
  /** The person said yes to this call. */
  isAllowed(given: JsonObject): void {
    const place = this.of(given);
    if (place !== undefined && !("why" in place)) this.worksIn(place);
  }

  /** The person has read on a card what the agents of this call do, and said yes. */
  isShown(given: JsonObject): void {
    this.shown.add(keyOf(given));
  }
  wasShown(given: JsonObject): boolean {
    return this.shown.has(keyOf(given));
  }

  /** Whether the person already declined bringing kept files in during this message. */
  private bringInRefused = false;
  refuseBringIn(): void {
    this.bringInRefused = true;
  }
  isBringInRefused(): boolean {
    return this.bringInRefused;
  }
  resetBringInRefusal(): void {
    this.bringInRefused = false;
  }

  /** The team of this call has ended: the same words later mean new work, unless the folder is there now. */
  isOver(given: JsonObject): void {
    this.said.delete(keyOf(given));
    this.shown.delete(keyOf(given));
  }
}

/** The question can leave parts out behind the first ten, and nothing else. */
const keyOf = (given: JsonObject): string =>
  [
    ...["folder", "newFolder", "name", "task"].map((name) => text(ownField(given, name))),
    ...firstPart(given),
  ].join("\0");

function firstPart(given: JsonObject): readonly string[] {
  const part = list(ownField(given, "children"))[0];
  return isObject(part)
    ? [
        text(ownField(part, "goal")),
        ...["files", "scope"].flatMap((name) => list(ownField(part, name)).map(text)),
      ]
    : [];
}

/** What agents that write do, for the person: where, and whether the person sees the files before they are there. */
export function whatTheyDo(place: TeamFolder | undefined, filesAsk: boolean): string {
  const where =
    place === undefined
      ? "your folder"
      : place.isNew
        ? `~/${place.name}, a new folder`
        : `your folder ~/${place.name}`;
  if (!filesAsk) return `They write straight into ${where}.`;
  return place === undefined
    ? "They work in a copy. You see their changes before they come into your folder."
    : `They work in ${place.isNew ? where : `a copy of ${where}`}. You see their changes before they come into it.`;
}
