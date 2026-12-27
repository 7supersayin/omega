/** The files that a search of Omega passes over because they can hold secrets, by name, and the sentence that says so. */
import { readdirSync, type Dirent } from "node:fs";
import path from "node:path";
import { printableName } from "../consent-text.js";
import { regExpTest } from "../own-fields.js";
import {
  exists,
  holdsSecrets,
  isPassedOver,
  isTemplate,
  type OpenFolder,
} from "./looking-commands.js";

/** So many names of a folder are looked at, and so many files are named. */
const MOST_NAMES = 5_000;
const MOST_NAMED = 3;
/** Folders in which nobody looks for a file of their own. `.git` and what Omega writes are left out of every search. */
const NOT_NAMED = /^(?:\.git|\.omega|\.tool-output|node_modules)$/u;

export class LeftOutNames {
  private readonly found = new Set<string>();
  private readonly leavesSecrets: boolean;
  private left = MOST_NAMES;

  /** `opened`: folders that the person has added for reading. They are searched, and so is the way to them. */
  constructor(
    private readonly folder: OpenFolder,
    private readonly opened: readonly string[] = [],
  ) {
    this.leavesSecrets = exists(path.join(folder.root, "secrets"));
  }

  add(file: string): void {
    this.found.add(path.relative(this.folder.root, file));
  }

  /** Adds what a search through `folders` passes over. `withDots`: it reads names with a dot in front. `endings`: it asks for these alone. */
  addBelow(
    folders: readonly string[],
    { withDots, endings }: { readonly withDots: boolean; readonly endings: readonly string[] },
  ): void {
    const queue = [...folders];
    for (const place of queue) {
      if (this.left < 0) break;
      for (const entry of entriesOf(place)) {
        this.left -= 1;
        if (this.left < 0) break;
        if (regExpTest(NOT_NAMED, entry.name) || (!withDots && entry.name.startsWith(".")))
          continue;
        const file = path.join(place, entry.name);
        const name = path.relative(this.folder.root, file);
        if (entry.isDirectory() && this.opened.some((one) => isIn(one, file) || isIn(file, one)))
          queue.push(file);
        else if (!entry.isDirectory() && isTemplate(entry.name)) continue;
        else if (
          holdsSecrets(
            (this.opened.some((one) => isIn(file, one)) ? entry.name : name)
              .split(path.sep)
              .join("/"),
          ) ||
          isPassedOver(entry.name, entry.isDirectory()) ||
          (this.leavesSecrets && regExpTest(/^secrets$/iu, entry.name) && entry.isDirectory())
        ) {
          if (endings.length === 0 || endings.some((one) => name.endsWith(one)))
            this.found.add(name);
        } else if (entry.isDirectory()) queue.push(file);
      }
    }
  }

  /** Undefined when nothing was passed over. Without the sentence "found nothing" would read as "stands nowhere". */
  sentence(): string | undefined {
    if (this.found.size === 0) return undefined;
    const names = [...this.found].sort();
    const more = names.length - MOST_NAMED;
    // The names do not stand behind "secrets:", where the screen would take the first one for a secret and hide it.
    const others = this.left < 0 ? " and more" : more > 0 ? ` and ${more} more` : "";
    return `Not searched: ${names.slice(0, MOST_NAMED).map(printableName).join(", ")}${others}. ${names.length === 1 && others === "" ? "It" : "They"} can hold secrets; the person can look there.`;
  }
}

function isIn(place: string, folder: string): boolean {
  const way = path.relative(folder, place);
  return way.split(path.sep)[0] !== ".." && !path.isAbsolute(way);
}

function entriesOf(folder: string): readonly Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}
