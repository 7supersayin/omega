/**
 * What the search tools of the chat pass over: the files that can hold secrets, from the same list and with the same sentence as the
 * searches that run in a shell (looking-commands.ts, left-out-names.ts).
 */
import path from "node:path";
import type { SandboxSearchProtection } from "@omega/core";
import { regExpExec } from "../own-fields.js";
import { LeftOutNames } from "./left-out-names.js";
import {
  folderForEdits,
  isFolder,
  isPassedOver,
  leftOutPatterns,
  placeOnDisk,
} from "./looking-commands.js";

/** Read by the search tool of core (`left-out-of-searches.ts`), and by `file_search` here. */
export const LEFT_OUT_OF_SEARCHES: symbol = Symbol.for("omega.sandbox.left-out-of-searches");

/**
 * The files that the engine itself passes over, besides the folders: a project can have many or long ones, and their rows would fill up
 * the most that a result holds. It reads the others, and {@link searchesLeaveOut} takes their rows out by the whole list. A pattern for
 * each name made a search with `grep` through a large folder take twice as long.
 */
const FOR_THE_ENGINE = ["*.tfstate*", "*.pem", "*.key"];

const partsOf = (place: string): readonly string[] =>
  place.split(/[\\/]/u).filter((part) => part !== "");

/**
 * What a search at a place of the workspace `root` leaves out; nothing at a file, or in a folder of that kind, because whoever names it
 * means it. `opened`: folders that the person has added for reading. They are searched wherever they lie.
 */
export function searchesLeaveOut(root: string, opened: readonly string[] = []) {
  const hidesPlace = (parts: readonly string[]): boolean =>
    parts.some((name, at) => isPassedOver(name, at < parts.length - 1));
  return (fromRoot: string) => {
    // Links are followed on both sides: the folder of the chat or an added one can be reached through one, as `/tmp` of a Mac.
    const top = placeOnDisk(root) ?? root;
    const added = opened.map((one) => placeOnDisk(one) ?? one);
    const searched = path.join(top, fromRoot);
    if (!isFolder(searched) || partsOf(fromRoot).some((name) => isPassedOver(name, true)))
      return undefined;
    const onTheWay = added.flatMap((one) => partsOf(path.relative(top, one)));
    const { folders } = leftOutPatterns(onTheWay);
    return {
      ripgrepGlobs: [...FOR_THE_ENGINE, ...folders].map((one) => `!${one}`),
      grepOptions: [
        ...FOR_THE_ENGINE.map((one) => `--exclude=${one}`),
        ...folders.map((one) => `--exclude-dir=${one}`),
      ],
      hides: (fromSearched: string): boolean => {
        const file = path.join(searched, fromSearched);
        const within = added
          .map((one) => path.relative(one, file))
          .find((one) => partsOf(one)[0] !== ".." && !path.isAbsolute(one));
        return hidesPlace(partsOf(within ?? fromSearched));
      },
      says: ({ hidden, glob }: { readonly hidden: boolean; readonly glob?: string }) => {
        // Also on Windows, where Omega changes no search in a line of the shell: this one is its own.
        const at = folderForEdits(root);
        if (at === undefined) return undefined;
        const names = new LeftOutNames(at, added);
        const only = glob === undefined ? undefined : regExpExec(/^\*(\.\w+)$/u, glob)?.[1];
        names.addBelow([path.join(at.root, fromRoot)], {
          withDots: hidden,
          endings: only === undefined ? [] : [only],
        });
        return names.sentence();
      },
    };
  };
}

export type LeftOutOfSearch = NonNullable<ReturnType<ReturnType<typeof searchesLeaveOut>>>;

/** What a search with this protection leaves out besides what no read may reach. */
export const leftOutOf = (
  protection: SandboxSearchProtection | undefined,
): LeftOutOfSearch | undefined =>
  protection === undefined || !Object.hasOwn(protection, LEFT_OUT_OF_SEARCHES)
    ? undefined
    : (protection as unknown as { readonly [key: symbol]: LeftOutOfSearch | undefined })[
        LEFT_OUT_OF_SEARCHES
      ];
