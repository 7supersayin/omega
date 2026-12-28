import { lstatSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { regExpTest } from "../own-fields.js";
import {
  exists,
  holdsSecrets,
  isFolder,
  lookOf,
  namesOfPattern,
  placeIn,
  placeOnDisk,
  type OpenFolder,
} from "./looking-commands.js";
import {
  readPlainCommandLine,
  withoutWrapper,
  type PlainCommand,
  type PlainWord,
} from "./plain-command-line.js";
import { DELETE_IS_FINAL } from "./approval-risk-gloss.js";
import { changesNoProgram, followCd, nameOfFolder } from "./yes-kinds.js";

/**
 * What a command line does to files, in the words of a person who does not know commands: `mkdir -p pictures && mv *.png pictures/` is
 * "move 3 pictures into the new folder pictures". The headline of its card says it, and the command stands below.
 *
 * It says something only when every part of the line was understood to its end: a card never says less than the line does. So this is a
 * closed list of commands (`mkdir`, `touch`, `mv`, `cp`, `rm`, and the output of commands that only look into a file), and every other line,
 * option or place gives nothing. The files are looked up as they are now, while the card is made. Nothing of the line is run.
 */
export interface LineInWords {
  /** Behind "Omega wants to ". */
  readonly title: string;
  /** What the person should know besides, a sentence without its end. */
  readonly beside?: string;
  /** The folder in which all of it happens; undefined when the title names it. */
  readonly place?: string;
  /** Something is deleted, as the title says. */
  readonly deletes?: true;
}

/** One thing the line does. Names stand as the line has them. */
type Act =
  | { readonly does: "folder"; readonly name: string; readonly at: string }
  | { readonly does: "empty file"; readonly name: string }
  | {
      readonly does: "delete";
      readonly files: readonly string[];
      readonly folders: readonly string[];
    }
  | {
      readonly does: "write";
      readonly name: string;
      readonly at: string;
      readonly how: "new" | "over" | "behind";
      /** The files that its text is made from, and the folders that are read whole for it. */
      readonly from: readonly string[];
    }
  | {
      readonly does: "move" | "copy";
      readonly names: readonly string[];
      readonly from: readonly string[];
      /** The folder they go into, or the one new name. */
      readonly to: string;
      readonly target: string;
      readonly isInto: boolean;
      /** `.`: the folder the line works in, which `to` calls by its name. */
      readonly isHere: boolean;
      /** The files that are there and that these take the place of. */
      readonly over: readonly { readonly name: string; readonly at: string }[];
    };

/** They print names and numbers, and nothing of what is in the files. */
const NAMES_ONLY = /^(?:basename|dirname|du|find|ls|pwd|realpath|stat|tree|wc)$/u;
/** They read the folder they are in when none is named. */
const READS_FOLDERS = /^(?:[ef]?grep|rg|ag)$/u;
/** More than this is not looked through for one sentence. */
const MOST_LOOKED_AT = 2_000;
/** What a card does not show as it is, a line break first of all: nobody could tell such a name from the sentence. */
const NOT_SHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** More than this in one sentence helps nobody. */
const MOST_ACTS = 3;
const LONGEST = 150;
const MOST_NAMES = 2;
const PICTURE = /\.(?:png|jpe?g|gif|webp|heic|bmp|tiff?|svg)$/iu;
const OPTIONS: Readonly<Record<"mkdir" | "touch" | "mv" | "cp" | "rm", RegExp>> = {
  mkdir: /^-p$/u,
  touch: /(?!)/u,
  mv: /^-[fv]+$/u,
  cp: /^-[rRapfv]+$/u,
  rm: /^-[rRfv]+$/u,
};

export function lineInWords(folder: OpenFolder, line: string, cwd = "."): LineInWords | undefined {
  const read = readLine(line);
  const start = placeOnDisk(path.resolve(folder.root, cwd));
  if (read === undefined || start === undefined || placeIn(folder.root, start) === undefined)
    return undefined;
  const reader = new Reader(folder, start, read.inBrackets);
  const acts = reader.actsOf(read.commands);
  if (acts === undefined || goesOverOldText(acts)) return undefined;
  const said = asWritten(acts);
  if (said.length === 0 || said.length > MOST_ACTS) return undefined;
  const title = listed(said.map((act) => phrase(act, acts)));
  if (title.length > LONGEST) return undefined;
  const beside = said.flatMap((act, index) => besideOf(act, said.slice(0, index))).join("; ");
  return {
    title,
    ...(beside === "" ? {} : { beside }),
    ...(said.some((act) => "isHere" in act && act.isHere) ? {} : { place: reader.dir }),
    ...(said.some(({ does }) => does === "delete") ? { deletes: true } : {}),
  };
}

/**
 * The commands of the line. `(head -1 a; tail -n +2 a | sort) > b && mv b a`: commands in brackets that only look and whose output goes
 * into one file stand for one command, and `inBrackets` holds them.
 */
function readLine(
  line: string,
):
  | { readonly commands: readonly PlainCommand[]; readonly inBrackets: readonly PlainCommand[] }
  | undefined {
  const plain = readPlainCommandLine(line);
  if (plain !== undefined) return { commands: plain, inBrackets: [] };
  const text = line.trim();
  if (!text.startsWith("(")) return undefined;
  for (let end = text.lastIndexOf(")"); end > 0; end = text.lastIndexOf(")", end - 1)) {
    const inBrackets = readPlainCommandLine(text.slice(1, end));
    const commands = readPlainCommandLine(`true${text.slice(end + 1)}`);
    // `(cp a b)` does what `cp a b` does.
    if (inBrackets !== undefined && end === text.length - 1)
      return { commands: inBrackets, inBrackets: [] };
    if (inBrackets === undefined || commands?.[0]?.output === undefined) continue;
    return inBrackets.every(({ output, endedBy }) => output === undefined && endedBy !== "||")
      ? { commands, inBrackets }
      : undefined;
  }
  return undefined;
}

/** Follows the line through the folder: what an earlier part made or took away is there, or gone, for the next one. */
class Reader {
  private readonly made = new Map<string, "file" | "folder">();
  private readonly gone = new Set<string>();
  private hasMovedFiles = false;

  constructor(
    private readonly folder: OpenFolder,
    public dir: string,
    private readonly inBrackets: readonly PlainCommand[],
  ) {}

  actsOf(commands: readonly PlainCommand[]): readonly Act[] | undefined {
    const acts: Act[] = [];
    let looked: readonly string[] | undefined = [];
    for (const [index, written] of commands.entries()) {
      // `env CI=1 cp a b` does what `cp a b` does.
      const { variables, ...own } = withoutWrapper(written);
      const command = { ...own, variables: [] };
      if (!variables.every(changesNoProgram)) return undefined;
      if (written.words[0].quoted || command.words[0].quoted || command.endedBy === "||")
        return undefined;
      if (command.words[0].text === "cd") {
        // The headline names one folder, so a line that does things in two of them is not told.
        const isFirst = command.endedBy === "&&" && acts.length === 0;
        const next = isFirst ? followCd(this.folder, command, this.dir) : undefined;
        if (next === undefined) return undefined;
        this.dir = next;
        continue;
      }
      const { output, adds, ...plain } = command;
      const isLook = lookOf(this.folder, plain, this.dir).looks;
      if (isLook) {
        const reads = index === 0 && this.inBrackets.length > 0 ? this.inBrackets : [plain];
        for (const one of reads) {
          if (!lookOf(this.folder, one, this.dir).looks) return undefined;
          const files = this.filesOf(one);
          looked = looked === undefined || files === undefined ? undefined : [...looked, ...files];
        }
        if (command.endedBy === "|" && output === undefined) continue;
        if (output !== undefined) {
          const act =
            command.endedBy === "|" || looked === undefined
              ? undefined
              : this.write(output, adds === true, looked);
          if (act === undefined) return undefined;
          acts.push(act);
        }
        looked = [];
        continue;
      }
      if (output !== undefined || command.afterPipe || command.endedBy === "|") return undefined;
      const more = this.change(plain);
      if (more === undefined) return undefined;
      acts.push(...more);
    }
    return acts;
  }

  /** The place of a name in the open folder, and undefined for every other one. */
  private place(name: string, mayBeHere = false): string | undefined {
    // `..` says little to a person, and `link/../a.txt` is not where it looks to be. `cp -r a/. b` copies what is in `a`.
    if (regExpTest(/(?:^|\/)\.\.(?:\/|$)/u, name) || regExpTest(NOT_SHOWN, name)) return undefined;
    if (!mayBeHere && regExpTest(/(?:^|\/)\.\/*$/u, name)) return undefined;
    const at = placeOnDisk(path.resolve(this.dir, name));
    const way = at === undefined ? undefined : placeIn(this.folder.root, at);
    if (at === undefined || way === undefined || holdsSecrets(way)) return undefined;
    // `mkdir Pictures && mv a.png pictures`: one folder on some disks, and two names on others.
    const isUnclear = [...this.made.keys(), ...this.gone].some(
      (one) => one !== at && inOneForm(one) === inOneForm(at),
    );
    const isMoved = [...this.gone].some((one) => one !== at && placeIn(one, at) !== undefined);
    return isUnclear || isMoved ? undefined : at;
  }
  private isThere(at: string): boolean {
    return this.made.has(at) || (exists(at) && !this.gone.has(at));
  }
  private isFolder(at: string): boolean {
    return (
      this.made.get(at) === "folder" || (!this.made.has(at) && !this.gone.has(at) && isFolder(at))
    );
  }

  /**
   * The files and folders that a command that only looks gets its text from. Undefined when that is not known, or when a file with
   * secrets can be among them: then the new file holds more than a sentence about its name would say.
   */
  private filesOf({ words: [program, ...rest] }: PlainCommand): readonly string[] | undefined {
    if (regExpTest(NAMES_ONLY, program.text)) return [];
    const read: string[] = [];
    for (const { text, pattern } of rest) {
      const names = pattern ? namesOfPattern(this.dir, text) : [text];
      if (names === undefined) return undefined;
      for (const name of names) {
        const at = this.place(name, true);
        if (at !== undefined && this.isThere(at)) read.push(at);
        else if (pattern) return undefined;
      }
    }
    const isDeep = rest.some(({ text }) => regExpTest(/^(?:-[A-Za-z]*[rR]|--.*recursive)/u, text));
    if (
      regExpTest(READS_FOLDERS, program.text) &&
      (isDeep || program.text !== "grep") &&
      !read.length
    )
      read.push(this.dir);
    return read.some((at) => this.mayHoldSecrets(at)) ? undefined : read;
  }

  /** Whether a file with secrets is in a folder, at any depth, or the folder is too large to know. */
  private mayHoldSecrets(at: string): boolean {
    if (this.made.has(at) || !isFolder(at)) return false;
    let looked = 0;
    for (const folders = [at]; folders.length > 0; ) {
      const folder = folders.pop()!;
      try {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          const way = placeIn(this.folder.root, path.join(folder, entry.name));
          looked += 1;
          if (looked > MOST_LOOKED_AT || way === undefined || holdsSecrets(way)) return true;
          if (entry.isDirectory()) folders.push(path.join(folder, entry.name));
        }
      } catch {
        return true;
      }
    }
    return false;
  }

  private write(output: PlainWord, adds: boolean, from: readonly string[]): Act | undefined {
    // A file with `/` at its end: that fails.
    const at = output.pattern || output.text.endsWith("/") ? undefined : this.place(output.text);
    if (at === undefined || this.isFolder(at) || !this.isFolder(path.dirname(at))) return undefined;
    // Through a link another file is written, and one file with two names changes under both.
    if (this.isLink(output.text) || hasOtherNames(at)) return undefined;
    const how = !this.isThere(at) ? "new" : adds ? "behind" : "over";
    // What the line itself has written just before is no old text.
    if (how === "over" && this.made.has(at)) return undefined;
    this.made.set(at, "file");
    // `sort a.csv > a.csv`: the shell empties a.csv before sort has read it.
    return { does: "write", name: output.text, at, how, from: how === "over" ? [] : from };
  }

  private change({ words: [program, ...rest] }: PlainCommand): readonly Act[] | undefined {
    const name = program.text;
    if (name !== "mkdir" && name !== "touch" && name !== "mv" && name !== "cp" && name !== "rm")
      return undefined;
    const options = rest.filter(({ text, quoted }) => !quoted && text.startsWith("-"));
    const words = rest.filter((word) => !options.includes(word));
    if (words.length === 0 || words.some(({ text }) => text.startsWith("-"))) return undefined;
    if (options.some(({ text }) => !regExpTest(OPTIONS[name], text))) return undefined;
    if (name === "mkdir") return this.makeFolders(words, options.length > 0);
    if (name === "touch") return this.makeEmpty(words);
    if (name === "rm") return this.remove(words, options);
    return this.carry(name === "mv" ? "move" : "copy", words, options);
  }

  private makeFolders(
    words: readonly PlainWord[],
    withParents: boolean,
  ): readonly Act[] | undefined {
    const acts: Act[] = [];
    for (const { text, pattern } of words) {
      const at = pattern ? undefined : this.place(text);
      if (at === undefined) return undefined;
      if (this.isThere(at)) {
        if (!withParents || !this.isFolder(at)) return undefined; // it fails
        continue;
      }
      if (!withParents && !this.isFolder(path.dirname(at))) return undefined;
      for (let one = at; !this.isFolder(one); one = path.dirname(one)) {
        if (this.isThere(one)) return undefined; // a file is in the way
        this.made.set(one, "folder");
      }
      acts.push({ does: "folder", name: withoutEnd(text), at });
    }
    return acts;
  }

  private makeEmpty(words: readonly PlainWord[]): readonly Act[] | undefined {
    const acts: Act[] = [];
    for (const { text, pattern } of words) {
      const at = pattern || text.endsWith("/") ? undefined : this.place(text);
      if (at === undefined || this.isThere(at) || !this.isFolder(path.dirname(at)))
        return undefined;
      this.made.set(at, "file");
      acts.push({ does: "empty file", name: text });
    }
    return acts;
  }

  private remove(
    words: readonly PlainWord[],
    options: readonly PlainWord[],
  ): readonly Act[] | undefined {
    const names = this.namesOf(words);
    if (names === undefined) return undefined;
    const isDeep = options.some(({ text }) => regExpTest(/[rR]/u, text));
    const files: string[] = [];
    const folders: string[] = [];
    for (const name of names) {
      const at = this.place(name);
      if (at === undefined || !this.isThere(at) || this.isLink(name)) return undefined;
      // What the line works in, or has made just before.
      if (placeIn(at, this.dir) !== undefined || this.made.has(at)) return undefined;
      const isDeepOne = this.isFolder(at);
      if (isDeepOne && !isDeep) return undefined; // it fails
      (isDeepOne ? folders : files).push(name);
      this.gone.add(at);
    }
    this.hasMovedFiles = true;
    return [{ does: "delete", files, folders }];
  }

  /** `mv` and `rm` take the link and not the file that it leads to, and `cp` writes into that file. */
  private isLink(name: string): boolean {
    try {
      return lstatSync(path.resolve(this.dir, name)).isSymbolicLink();
    } catch {
      return false;
    }
  }

  private carry(
    does: "move" | "copy",
    words: readonly PlainWord[],
    options: readonly PlainWord[],
  ): readonly Act[] | undefined {
    const to = words.at(-1)!;
    const names = this.namesOf(words.slice(0, -1));
    const target = to.pattern ? undefined : this.place(to.text, true);
    const isHere = regExpTest(/^\.\/*$/u, to.text);
    if (names === undefined || names.length === 0 || target === undefined) return undefined;
    const isInto = this.isFolder(target);
    if (
      !isInto &&
      (names.length > 1 || to.text.endsWith("/") || !this.isFolder(path.dirname(target)))
    )
      return undefined;
    // With a `/` at its end some systems copy the folder, and others what is in it.
    if (does === "copy" && isInto && words.slice(0, -1).some(({ text }) => text.endsWith("/")))
      return undefined;
    const from: string[] = [];
    const targets: string[] = [];
    const isDeep = does === "move" || options.some(({ text }) => regExpTest(/[rRa]/u, text));
    for (const name of names) {
      const at = this.place(name);
      if (at === undefined || !this.isThere(at) || (this.isFolder(at) && !isDeep)) return undefined;
      const goesTo = isInto ? path.join(target, path.basename(at)) : target;
      if (this.isLink(name) || this.isLink(isInto ? goesTo : to.text)) return undefined;
      if (from.some((one) => placeIn(one, at) !== undefined)) return undefined; // it is gone by then
      if (this.mayHoldSecrets(at) || hasOtherNames(goesTo)) return undefined;
      // A folder that is there would take the other one in, or refuse it. Nothing goes into itself.
      if (this.isFolder(goesTo) || placeIn(at, goesTo) !== undefined) return undefined;
      if (this.isFolder(at) && this.isThere(goesTo)) return undefined; // it fails
      if (targets.some((one) => inOneForm(one) === inOneForm(goesTo))) return undefined;
      // `mv a.txt A.txt` on a disk that takes both for one name, or two names of one file: nothing is replaced there.
      if (this.isThere(goesTo) && isSameFile(at, goesTo)) return undefined;
      from.push(at);
      targets.push(goesTo);
    }
    const over = targets
      .filter((at) => this.isThere(at))
      .map((at) => ({ name: isInto ? path.basename(at) : to.text, at }));
    // What the line itself has written just before is not "already there".
    if (over.some(({ at }) => this.made.has(at))) return undefined;
    for (const [index, at] of from.entries()) {
      this.made.set(targets[index]!, this.isFolder(at) ? "folder" : "file");
      if (does === "copy") continue;
      this.made.delete(at);
      this.gone.add(at);
    }
    this.hasMovedFiles = true;
    const called = isHere ? nameOfFolder(this.folder, target) : withoutEnd(to.text);
    return [{ does, names, from, to: called, target, isInto, isHere, over }];
  }

  /** The names that the words stand for, with patterns opened as the shell will open them. */
  private namesOf(words: readonly PlainWord[]): readonly string[] | undefined {
    const names: string[] = [];
    for (const { text, pattern } of words) {
      if (!pattern) {
        const at = this.place(text);
        if (at === undefined || (text.endsWith("/") && !this.isFolder(at))) return undefined;
        names.push(withoutEnd(text));
        continue;
      }
      // What the line itself has made or moved before is not on the disk yet.
      const found = this.hasMovedFiles ? undefined : namesOfPattern(this.dir, text);
      const around = path.resolve(this.dir, path.dirname(text));
      const isOwn = [...this.made.keys()].some(
        (at) => path.dirname(at) === around && matches(path.basename(text), path.basename(at)),
      );
      if (found === undefined || found.length === 0 || isOwn) return undefined;
      if (found.some((name) => name.startsWith("-"))) return undefined;
      names.push(...found);
    }
    return names;
  }
}

/** Many disks take `A.txt` and `a.txt` for one name. */
const inOneForm = (at: string): string => at.normalize("NFC").toLowerCase();
/** Whether a file has more names than one (`ln a b`). */
function hasOtherNames(at: string): boolean {
  try {
    const found = statSync(at);
    return found.isFile() && found.nlink > 1;
  } catch {
    return false;
  }
}
/** Whether two names on the disk lead to one file. A file that the line itself makes is not there yet. */
function isSameFile(one: string, other: string): boolean {
  try {
    const [first, second] = [statSync(one), statSync(other)];
    return first.ino === second.ino && first.dev === second.dev;
  } catch {
    return exists(one) && exists(other);
  }
}

/** Whether a pattern of `*` and `?` stands for a name. In doubt it does. */
function matches(pattern: string, name: string): boolean {
  const [first = "", ...rest] = pattern.split(/[*?]+/u);
  return (
    name.startsWith(first) &&
    name.endsWith(rest.at(-1) ?? "") &&
    !(name.startsWith(".") && first === "")
  );
}

const withoutEnd = (name: string): string =>
  name.length > 1 && name.endsWith("/") ? name.replace(/\/+$/u, "") : name;

/** A file in between that was there before and is gone afterwards: no headline here says that. */
const goesOverOldText = (acts: readonly Act[]): boolean =>
  acts.some(
    (act) =>
      act.does === "write" &&
      act.how !== "new" &&
      acts.some((one) => one.does === "move" && one.from.includes(act.at)),
  );

/** The acts as a person would tell them: the new folder that things go into is told with them, and so is a file that only stands in between. */
function asWritten(acts: readonly Act[]): readonly Act[] {
  const told: Act[] = [];
  for (const act of acts) {
    const before = told.at(-1);
    // The text goes into a file of its own, and that file takes the place of the old one.
    if (
      act.does === "move" &&
      act.over.length === 1 &&
      act.names.length === 1 &&
      before?.does === "write" &&
      before.how === "new" &&
      before.at === act.from[0] &&
      !act.isInto
    ) {
      told.pop();
      told.push({ ...before, name: act.to, at: act.target, how: "over" });
      continue;
    }
    if (
      (act.does === "move" || act.does === "copy") &&
      act.isInto &&
      before?.does === "folder" &&
      before.at === act.target
    )
      told.pop();
    told.push(act);
  }
  return told;
}

function phrase(act: Act, all: readonly Act[]): string {
  switch (act.does) {
    case "folder":
      return `make the folder ${named(act.name)}`;
    case "empty file":
      return `make the empty file ${named(act.name)}`;
    case "delete":
      return `delete ${listed([
        ...(act.files.length === 0 ? [] : [things(act.files, [])]),
        ...(act.folders.length === 0 ? [] : [foldersOf(act.folders)]),
      ])}`;
    case "write":
      return act.how === "new"
        ? `write the new file ${named(act.name)}`
        : act.how === "behind"
          ? `add something to ${named(act.name)}`
          : `replace what is in ${named(act.name)}`;
    default: {
      const what = things(act.names, act.from);
      if (act.isInto) {
        const isNew = all.some((one) => one.does === "folder" && one.at === act.target);
        return `${act.does} ${what} into the ${isNew ? "new " : ""}folder ${act.isHere ? act.to : named(act.to)}`;
      }
      if (act.over.length > 0)
        return act.does === "move"
          ? `replace ${named(act.to)} with ${what}`
          : `replace ${named(act.to)} with a copy of ${what}`;
      const isSameFolder = path.dirname(act.from[0]!) === path.dirname(act.target);
      return `${act.does === "copy" ? "copy" : isSameFolder ? "rename" : "move"} ${what} to ${named(act.to)}`;
    }
  }
}

/** `the folder old with all its files`. */
const foldersOf = (names: readonly string[]): string =>
  names.length > MOST_NAMES
    ? `${names.length} folders with all their files`
    : `the folder${names.length === 1 ? "" : "s"} ${listed(names.map(named))} with all ${names.length === 1 ? "its" : "their"} files`;

/** `3 pictures`, `2 folders`, `a.txt and b.txt`. */
function things(names: readonly string[], places: readonly string[]): string {
  if (names.length <= MOST_NAMES) return listed(names.map(named));
  const kind = names.every((name) => regExpTest(PICTURE, name))
    ? "pictures"
    : places.length > 0 && places.every((at) => isFolder(at))
      ? "folders"
      : places.some((at) => isFolder(at))
        ? "files and folders"
        : "files";
  return `${names.length} ${kind}`;
}

/** What is lost with it. The headline alone does not say that for a file that is already there. */
function besideOf(act: Act, before: readonly Act[]): readonly string[] {
  // `cp a.csv old.csv && sort b.csv > a.csv`: the old text stands in the copy.
  const isKept = (at: string): boolean =>
    before.some(
      (one) => one.does === "copy" && one.from.some((from) => placeIn(from, at) !== undefined),
    );
  const isLost = (name: string): string => `what is in ${named(name)} now will be lost`;
  if (act.does === "write" && act.how === "over" && !isKept(act.at))
    return act.from.some((one) => placeIn(one, act.at) !== undefined)
      ? [
          `the new text of ${named(act.name)} is made from the old one, and Omega cannot tell whether all of it stays`,
        ]
      : [isLost(act.name)];
  if (act.does === "delete")
    return [
      act.files.length + act.folders.length === 1
        ? DELETE_IS_FINAL
        : DELETE_IS_FINAL.replace(" it ", " them "),
    ];
  if (act.does !== "move" && act.does !== "copy") return [];
  const over = act.over.filter(({ at }) => !isKept(at)).map(({ name }) => name);
  if (over.length === 0) return [];
  if (!act.isInto) return [isLost(act.to)];
  return over.length > MOST_NAMES
    ? [`this replaces ${over.length} files that are already there`]
    : [
        `this replaces ${listed(over.map(named))}, which ${over.length === 1 ? "is" : "are"} already there`,
      ];
}

/** A name in a sentence stands between marks when it could be read as a part of it. */
const named = (name: string): string => {
  const plain = name.replace(/^(?:\.\/)+(?=.)/u, "");
  return regExpTest(/^[\w./@+-]+$/u, plain) ? plain : `“${plain.replace(/[“”]/gu, '"')}”`;
};
const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
