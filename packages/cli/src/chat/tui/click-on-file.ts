/**
 * A click on a blue name, in a chat that has the mouse itself: where the message box stays at the bottom, Omega asks the terminal for the mouse,
 * and then a click comes here and not to the terminal.
 *
 * The model decides which names stand on the screen, so the drawn address only says which one was clicked. Before anything opens, the file is
 * looked up once more by the rules that made the name blue (answer-files.ts): what is gone, or is another file now, does not open. What opens is
 * decided in open-file.ts: text goes to an editor, which runs nothing, and what could start something is only shown in its folder.
 */
import { useStdout } from "ink";
import { useInsertionEffect, useRef } from "react";
import {
  type FileOfChat,
  type FilePlaces,
  fileOfOwnAddress,
  forTerminal,
  foundNow,
} from "./answer-files.js";
import type { AnswerLink } from "./answer-links.js";
import { safeTuiText } from "./error-safety.js";
import { openAsked, openFound, openWeb, type Note, type OpenSeams } from "./open-file.js";
import { editorChosen, namesAnEditor } from "./editor-links.js";
import { expandIterm2Pictures } from "./pictures-here.js";

export interface ClickSeams extends OpenSeams {
  /** Where files are looked up; without it where the names of the answers are. */
  readonly places?: FilePlaces;
}

/** A file and its line, as they were clicked. */
interface Named {
  readonly path: string;
  readonly line?: number | undefined;
  readonly column?: number | undefined;
  /** It was not clicked: `/links open N` named it. */
  readonly label?: string;
}

export class ClickOnFile {
  /** It waits for the answer to the question where code opens. */
  private waiting: Named | undefined;

  constructor(private readonly seams: () => ClickSeams) {}

  /** Opens what stands behind a drawn address. False when it is none of Omega's names and no web address. */
  open(address: string): boolean {
    const file = fileOfOwnAddress(address);
    if (file === undefined) return openWeb(address, this.seams());
    this.openFile(file);
    return true;
  }

  /** A file of the list under Down, which has to wait for the question first. */
  openLater(file: Pick<FileOfChat, "path" | "line">): void {
    this.waiting = { path: file.path, line: file.line };
    this.seams().askEditor?.();
  }

  /** Opens a file that Omega has found before, at its line. */
  openFile(file: Named): void {
    const seams = this.seams();
    const now = foundNow(
      file.path,
      file.line,
      ...(seams.places === undefined ? [] : [seams.places]),
    );
    const name = safeTuiText(file.path.split("/").at(-1)!);
    if (now === "gone")
      return seams.say([`${name} is not there any more`, "Not opened: it is not there any more"]);
    if (now === "closed")
      return seams.say([
        `${name} lies where Omega opens nothing, so it did not open it`,
        "Not opened: Omega opens nothing there",
      ]);
    // The real path was drawn. Another one now: somebody has put a link in its place.
    if (now.path !== file.path)
      return seams.say([
        `${name} is another file now, so Omega did not open it`,
        "Not opened: it is another file now",
      ]);
    if (openFound(now, seams) === "asks") this.waiting = file;
  }

  /**
   * `/links open N`. False where Omega leaves it to openAnswerLink: for a web address, on Windows, and when the person's own environment names
   * an editor and they have chosen no other.
   */
  openListed({ filePath, label, line, column }: AnswerLink): boolean {
    const { env, platform = process.platform, editor } = this.seams();
    const isTheirs = editorChosen(editor) === undefined && namesAnEditor(env);
    if (filePath === undefined || platform === "win32" || isTheirs) return false;
    this.openNamed({ path: filePath, label, line, column });
    return true;
  }

  private openNamed(file: Named & { readonly label: string }): void {
    const { path, line, column } = file;
    const name = file.label.replace(/(?::\d+){1,2}$/u, "");
    const result = openAsked({ path, name, line, column }, this.seams());
    if (result === "asks") this.waiting = file;
    else if (result === "none") this.openFile(file);
  }

  /** The question was answered. Opens the file that waited for it; false when none did. */
  answered(): boolean {
    const file = this.waiting;
    this.waiting = undefined;
    if (file === undefined) return false;
    if (file.label === undefined) this.openFile(file);
    else this.openNamed({ ...file, label: file.label });
    return true;
  }

  /** The question was left without an answer: nothing opens later by itself. */
  forget(): void {
    this.waiting = undefined;
  }
}

/** After the choice, when no file waited for it. */
export function chosenNote(id: string): Note {
  const name = editorChosen(id)?.name;
  const words =
    name === undefined ? "A script shows only its folder now" : `Your code opens in ${name} now`;
  return [`${words}. /editor changes it`, words, name === undefined ? "No editor" : name];
}

/**
 * Omega's own addresses never reach the terminal, whatever writes them. The scrolling chat takes them out of its picture itself
 * (chat-selection.ts), but not out of the first one, nor out of the one on the way to another size: Ink writes those without asking it. This is
 * there before the first picture, and it costs one look into each text that is written.
 */
function useOnlyTerminalAddresses(): void {
  const { stdout } = useStdout();
  useInsertionEffect(() => {
    const before = stdout.write;
    const write = ((text: unknown, ...more: never[]): boolean =>
      Reflect.apply(before, stdout, [
        typeof text === "string" ? expandIterm2Pictures(forTerminal(text)) : text,
        ...more,
      ])) as typeof stdout.write;
    stdout.write = write;
    return () => {
      if (stdout.write === write) stdout.write = before; // never over somebody who wrapped it later
    };
  }, [stdout]);
}

/** One for the whole life of the chat, with the seams of the last drawing. */
export function useClickOnFile(seams: ClickSeams, isAsked: boolean): ClickOnFile {
  useOnlyTerminalAddresses();
  const latest = useRef(seams);
  latest.current = seams;
  const clicks = useRef<ClickOnFile | undefined>(undefined);
  clicks.current ??= new ClickOnFile(() => latest.current);
  const wasAsked = useRef(isAsked);
  // The question is gone, by whatever way: an answer has taken the file by now.
  if (wasAsked.current && !isAsked) clicks.current.forget();
  wasAsked.current = isAsked;
  return clicks.current;
}

/**
 * Whether a click comes to Omega at all: a name may only be blue where something opens. tmux hands the mouse on to who asks for it, whether its
 * own is on or off. GNU screen does so only in newer versions, and over SSH only the name of the terminal says that there is one. There the
 * first report of the mouse says it for certain (`wasSeen`).
 */
export function mouseComesHere(
  env: Readonly<Record<string, string | undefined>>,
  wasSeen: () => boolean,
): () => boolean {
  const isScreen =
    (env["TMUX"] ?? "") === "" && ((env["STY"] ?? "") !== "" || /^screen/u.test(env["TERM"] ?? ""));
  return () => !isScreen || wasSeen();
}
