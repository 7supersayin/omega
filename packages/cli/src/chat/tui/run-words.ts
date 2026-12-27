/** Short sentences around the closed steps: what the input says while the agent works, and what is said once. */
import { clicksComeHere, howClicksOpen, howToOpen } from "./answer-files.js";
import {
  type Editor,
  editorChosenIn,
  editorOf,
  editorToOpen,
  hasScreen,
  isWindowEditor,
  NO_EDITOR,
  sharesFiles,
  VS_CODES,
} from "./editor-links.js";
import type { TuiPreferences } from "./preferences.js";
import { fit, oneLine } from "./step-words.js";
import type { CopyDelivery } from "./transcript-source.js";

/** So many cells stand before the words of a message that waits. */
export const NEXT_CELLS = 6;

/** A message as it waits: `isHeld` for one from before, in a chat that was opened again. It goes out only when the person sends it. */
export interface WaitingMessage {
  readonly preview: string;
  readonly isHeld: boolean;
}

const placed = (messages: readonly WaitingMessage[], at: number): string => {
  const { preview, isHeld } = messages[at]!;
  const isNext = messages.slice(0, at).every((before) => before.isHeld);
  return `${isHeld ? "Kept: " : isNext ? "Next: " : "Then: "}${oneLine(preview)}`;
};

/** The messages that wait until the agent is done, one row each, also when a message has many lines. */
export function waitingRows(
  messages: readonly WaitingMessage[],
  most: number,
  width: number,
): readonly string[] {
  return messages.slice(0, most).map((_, at) => fit(placed(messages, at), width));
}

/** The same while a question of Omega covers them: one row, whatever their number. */
export function waitingBelowCard(messages: readonly WaitingMessage[], width: number): string {
  const next = Math.max(
    0,
    messages.findIndex(({ isHeld }) => !isHeld),
  );
  const count = messages.length > 1 ? `${messages.length} messages wait · ` : "";
  return fit(`${count}${placed(messages, next)}`, width);
}

/**
 * Up to 1.12.2 Ctrl+O saved `verbose: true` without saying that it stays. That value no longer opens the steps, and the
 * person hears it once, above the first closing row.
 */
export function stepsClosedNotice(
  saved: TuiPreferences,
  save: (patch: TuiPreferences) => boolean,
): string | undefined {
  if (saved.verbose !== true || saved.stepsOpen !== undefined || saved.stepsClosedSaid === true)
    return undefined;
  save({ stepsClosedSaid: true });
  return "Steps are one line now. Ctrl+O opens them, /verbose keeps them all open.";
}

/** In `/help`: how a click opens a file, and in which editor. Nothing where the terminal is not known to open one. */
export function clickWords(env: NodeJS.ProcessEnv): string | undefined {
  const own = howClicksOpen(env, editorChosenIn(env));
  if (own !== undefined) return own;
  const editor = sharesFiles(env) ? editorOf(env, editorChosenIn(env)())?.editor.name : undefined;
  const how = howToOpen(env, process.platform, editor);
  return how === undefined
    ? undefined
    : `${how} /editor ${editor === undefined ? "opens scripts in your editor, too" : "changes it"}.`;
}

/** After the choice: where files open from now on. VS Code asks before it takes a link from a terminal, and that question speaks of an attack. */
export function chosenEditorWords(
  editor: Pick<Editor, "id" | "name"> | undefined,
  saved: string,
): string {
  const asks =
    editor !== undefined && VS_CODES.has(editor.id)
      ? ` ${editor.name} asks at the first click whether it may open them.`
      : "";
  const where =
    editor === undefined
      ? "A script shows only its folder now"
      : `Files open in ${editor.name} now`;
  return `${where}${saved}.${asks} /editor changes it.`;
}

/** Why no editor can be chosen here, when that is so. */
export function whyNoEditor(
  isRemote: boolean,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (isRemote)
    return "The files of this chat are on another computer, so no editor here can open them.";
  return platform === "win32"
    ? "On Windows a click does not open files yet, so there is no editor to choose."
    : undefined;
}

/** Below the list of `/links`: where the files of an answer open, and how to change it. */
export function editorWords(
  env: NodeJS.ProcessEnv,
  chosen: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") return "/links open 1 opens the first one in your editor.";
  const isOurs = clicksComeHere();
  const editor = isOurs ? editorToOpen(env, chosen) : editorOf(env, chosen)?.editor;
  if (isOurs && !hasScreen(env) && (editor === undefined || !isWindowEditor(editor)))
    return "A click copies the path.";
  if (editor !== undefined) return `Files open in ${editor.name}. /editor changes it.`;
  return isOurs && chosen !== NO_EDITOR
    ? "A click opens it. /editor says where your code opens."
    : "A script opens only its folder. /editor chooses the editor it opens in.";
}

/**
 * Who marks in the chat for the first time hears once how the terminal itself still marks. The key is the terminal's; where it is another one
 * that has to be switched on first, nothing is said.
 */
export function ownMarkingWord(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const program = env["TERM_PROGRAM"];
  if (program === "vscode" && platform === "darwin") return undefined;
  const key =
    program === "iTerm.app" || env["LC_TERMINAL"] === "iTerm2"
      ? "Option"
      : program === "Apple_Terminal"
        ? "Fn"
        : "Shift";
  return `${key}+drag marks with the terminal`;
}

export function copiedWords(delivery: CopyDelivery): string {
  return delivery === "none"
    ? "Not copied: this terminal has no clipboard Omega can reach."
    : "Copied.";
}
