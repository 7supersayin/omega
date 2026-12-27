/**
 * `/save` for a person: the last answer goes where they said, and one sentence names the true place. `~` is their home
 * folder, never a folder of the project. A script keeps the words and the ways it always had (context-files.ts).
 *
 * Inside the project the file goes through the sandbox of the chat, as ever. Outside it the rules are those of a copy of the
 * chat (`/export`): only a new file, in a folder that is there, and only its owner may read it. Settings, keys, programs and
 * other people's folders stay closed there, by the same list as for a change that Omega asks about.
 */
import { lstatSync } from "node:fs";
import path from "node:path";
import { isPathInsideRoot, type LocalSandbox } from "@omega/core";
import { realExistingPrefix } from "./approval-write-scope.js";
import { shownPlace, typedPlace } from "./home-path.js";
import { isFolder } from "./looking-commands.js";
import { whyNot } from "./outside-file-yes.js";
import {
  isChangedByHand,
  isOnAnotherComputer,
  mayBeAskedAbout,
  realFolder,
} from "./outside-folder-refusal.js";
import { changePinned, NotChanged } from "./pinned-file.js";
import { ReadRootSandbox } from "./read-root-sandbox.js";
import { nameOnScreen } from "./terminal-text-sanitizer.js";
import { textAndBytes } from "./utils.js";
import { isLoadedAlone } from "./yes-kinds.js";

export interface AnswerToSave {
  /** What stands behind `/save`, without the flags. */
  readonly typed: string;
  readonly text: string;
  readonly sandbox: LocalSandbox;
  readonly isForced: boolean;
  /** For /undo: the file of the project that this one replaced. */
  readonly onReplaced?:
    | ((old: { readonly path: string } & ReturnType<typeof textAndBytes>) => void)
    | undefined;
}

/** Saves it and gives back the sentence for the person. */
export async function saveAnswer({
  typed,
  text,
  sandbox,
  isForced,
  onReplaced,
}: AnswerToSave): Promise<string> {
  const place = typedPlace(withoutQuotes(typed));
  const { root } = sandbox;
  const target = path.resolve(root, place);
  const shop = nameOnScreen(path.basename(root)) || "this folder";
  const name = shownPlace(target);
  const roots = sandbox instanceof ReadRootSandbox ? sandbox.fileToolWriteRoots() : [root];
  if (isOnAnotherComputer(target, roots)) return `Not saved: ${name} lies on another computer.`;
  if (/[\\/]$/u.test(place) || isFolder(target)) {
    if (!isFolder(target)) return `Not saved: there is no folder ${name}.`;
    return `Not saved: ${name} is a folder. Give the file a name too: /save ${shownPlace(path.join(target, "answer.md"))}`;
  }
  const inside = placeInProject(target, roots, root);
  if (inside === undefined)
    return (
      writeOutside({ target, text, shop, example: "/save ", name: "answer.md" }) ??
      `Saved the answer as ${name}.`
    );

  const shown = nameOnScreen(inside);
  const old = await sandbox.readFileBytes(inside).then(textAndBytes, () => undefined);
  if (old !== undefined && !isForced)
    return `Not saved: ${shown} is there already. Give another name, or write over it: /save ${shown} --force`;
  try {
    await sandbox.writeFile(inside, text);
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).slice(0, 160);
    return `Not saved as ${shown}: ${why}`;
  }
  if (old !== undefined) onReplaced?.({ path: inside, ...old });
  const undo =
    old !== undefined && onReplaced !== undefined ? " /undo brings the old one back." : "";
  const isBelow = isPathInsideRoot(root, path.resolve(root, inside));
  return isBelow
    ? `Saved the answer as ${shown}, in ${shop}.${undo}`
    : `Saved the answer as ${name}.${undo}`;
}

/** The folder that a stick or another disk stands for. */
const TOP_OF_A_STICK = /^\/(?:Volumes|mnt|media(?:\/[^/]+)?|run\/media\/[^/]+)\/[^/]+$/u;

export interface NewFileOutside {
  readonly target: string;
  readonly text: string;
  /** The open folder, as the person calls it. */
  readonly shop: string;
  /** What they typed, up to the place, and a good name: for the sentence about a better one. */
  readonly example: string;
  readonly name: string;
}

/**
 * Writes a new file to a place outside the project that a person named, for `/save` and `/export`. Gives back the sentence for
 * them when it did not. Where programs look for settings, keys or commands by themselves nothing is written: the text holds
 * what a model wrote.
 */
export function writeOutside({
  target,
  text,
  shop,
  example,
  name: good,
}: NewFileOutside): string | undefined {
  const name = shownPlace(target);
  if (!isFolder(path.dirname(target)))
    return `Not saved: there is no folder ${shownPlace(path.dirname(target))}.`;
  try {
    const file = realExistingPrefix(target);
    if (file === undefined || isChangedByHand(file) || isLoadedAlone(file))
      return `Not saved as ${name}: Omega leaves the places of settings, keys and programs alone. Take another folder.`;
    if (!mayBeAskedAbout(target, file) && !TOP_OF_A_STICK.test(path.dirname(file)))
      return `Not saved as ${name}: take a folder of your own, as in ${example}${path.join("~", "Desktop", good)}.`;
    changePinned(file, (now) => {
      if (now !== undefined) throw new NotChanged("there");
      return { bytes: Buffer.from(text, "utf8"), mode: 0o600 };
    });
    return undefined;
  } catch (error) {
    // Whatever lies there under that name, an ordinary file or not, stays as it is.
    return error instanceof NotChanged
      ? `Not saved: ${name} is there already, and outside ${shop} Omega writes over nothing. Give another name.`
      : isLink(target) && (error as NodeJS.ErrnoException).code === "ENOENT"
        ? `Not saved as ${name}: a link of that name is there, and it leads nowhere.`
        : `Not saved as ${name}: ${whyNot(error)}.`;
  }
}

function isLink(place: string): boolean {
  try {
    return lstatSync(place).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The file from the open folder, when the project or a folder that was opened for writing holds it, also through a link. */
function placeInProject(
  target: string,
  roots: readonly string[],
  root: string,
): string | undefined {
  if (roots.some((one) => isPathInsideRoot(one, target))) return path.relative(root, target);
  let real: string | undefined;
  try {
    real = realExistingPrefix(target);
  } catch {
    return undefined;
  }
  const home = roots.find((one) => real !== undefined && isPathInsideRoot(realFolder(one), real));
  return home === undefined
    ? undefined
    : path.relative(root, path.join(home, path.relative(realFolder(home), real!)));
}

/** `"My answer.md"` and `My\ answer.md`, as a shell and a dropped file write them. */
function withoutQuotes(typed: string): string {
  const inside = /^(["'])(.+)\1$/u.exec(typed)?.[2];
  if (inside !== undefined) return inside;
  return process.platform === "win32" ? typed : typed.replace(/\\([\s"'()&])/gu, "$1");
}
