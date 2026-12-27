/**
 * Opens a file of the chat: source and text in the person's editor, at the line; a page, a picture, a table or a document with the program that
 * this computer has for it; a folder, and everything that could start something, only in its folder. No shell, no words of the model: a path that
 * was just looked up is one word for a program of a fixed list. Where nothing can open here, the path is on the clipboard.
 *
 * What was done stands for a moment in the last row of the message box, as long and as short words: a `Note`.
 */
import path from "node:path";
import { browserOpenCommand, startForPerson, windowsFolder } from "../../open-browser.js";
import { spawnSync } from "../../own-programs.js";
import { type FileOfChat, type FoundNow, fileNow } from "./answer-files.js";
import {
  addressIn,
  type Editor,
  editorChosen,
  EDITORS,
  editorsEnvironment,
  editorsHere,
  editorToOpen,
  hasScreen,
  isWindowEditor,
  NO_EDITOR,
  programOf,
  sharesFiles,
  type WindowEditor,
  wordsForAsked,
  wordsForProgram,
} from "./editor-links.js";
import { safeTuiText } from "./error-safety.js";
import { sanitizeLinkUrl } from "./markdown-format.js";
import type { CopyDelivery } from "./transcript-source.js";

export { hasScreen } from "./editor-links.js";

type Env = Readonly<Record<string, string | undefined>>;

/** What a person can do where Omega cannot open anything, and the path as it works there. */
export interface NoScreen {
  readonly why: string;
  /** The same in a few words. */
  readonly inShort: string;
  readonly pathOf: (file: string) => string;
}

export function withoutScreen(
  env: Env,
  platform: NodeJS.Platform = process.platform,
): NoScreen | undefined {
  if (hasScreen(env, platform)) return undefined;
  const has = (name: string): boolean => (env[name] ?? "") !== "";
  if (["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"].some(has))
    return {
      why: "Omega runs on another computer, over SSH, so it cannot open it on yours. Copy the path, fetch the file and open it there.",
      inShort: "This is another computer",
      pathOf: (file) => file,
    };
  if (has("WSL_DISTRO_NAME"))
    return {
      why: "Omega runs in Linux inside Windows, so it cannot open it there. Copy the path and put it into the address bar of the Explorer.",
      inShort: "For the address bar of the Explorer",
      pathOf: (file) => pathInWindows(file, env["WSL_DISTRO_NAME"]!),
    };
  return {
    why: "This computer has no screen, so Omega cannot open it here. Copy the path and open the file on one that has.",
    inShort: "This computer has no screen",
    pathOf: (file) => file,
  };
}

/** `C:\shop\a.html` for `/mnt/c/shop/a.html`, and the share that Windows has for all other folders of that Linux. */
function pathInWindows(file: string, distribution: string): string {
  const drive = /^\/mnt\/([a-z])(\/.*)$/u.exec(file);
  const way =
    drive === null ? `//wsl$/${distribution}${file}` : `${drive[1]!.toUpperCase()}:${drive[2]!}`;
  return way.replaceAll("/", "\\");
}

/** The program and its words for one file; the whole path is one of them. */
export function commandFor(
  file: string,
  how: "open" | "folder",
  env: Env,
  platform: NodeJS.Platform = process.platform,
): { readonly command: string; readonly args: readonly string[] } {
  if (platform === "darwin")
    return { command: "open", args: how === "open" ? [file] : ["-R", file] };
  const folder = (platform === "win32" ? path.win32 : path).dirname(file);
  if (platform !== "win32") return { command: "xdg-open", args: [how === "open" ? file : folder] };
  // Not the way for web addresses: that one finds no file with a letter that the code page of the computer does not have.
  // A folder goes to the Explorer: the other way starts `tool.cmd` when that lies beside the folder `tool`.
  return how === "open"
    ? {
        command: path.win32.join(windowsFolder(env), "System32", "rundll32.exe"),
        args: ["shell32.dll,ShellExec_RunDLL", file],
      }
    : { command: path.win32.join(windowsFolder(env), "explorer.exe"), args: [folder] };
}

/** One sentence in fewer and fewer words; the first one that has room is shown. */
export type Note = readonly string[];

/** A run of a program that has the window until it ends; undefined where the window cannot be given away now. */
export type InThisWindow = <T>(run: () => T) => T | undefined;

export interface OpenSeams {
  readonly env: Env;
  readonly platform?: NodeJS.Platform;
  readonly start?: typeof startForPerson;
  readonly copy: (text: string) => CopyDelivery;
  readonly say: (note: Note) => void;
  /** The editor that the person chose, from their own settings. */
  readonly editor?: string | undefined;
  /** Asks where code opens. The file waits for the answer. */
  readonly askEditor?: () => void;
  readonly inThisWindow?: InThisWindow;
  /** Shows a file inside Omega. False when it cannot show that one. */
  readonly lookInside?: (file: string, line: number | undefined) => boolean;
  /** What of the editors is on this computer; tests bring their own. */
  readonly programOf?: (editor: Editor | WindowEditor) => string | undefined;
  readonly editorsHere?: () => readonly (Editor | WindowEditor)[];
}

/** A program that finds nothing to open a file with says so within this time. One that goes on running has opened it. */
const FAILS_WITHIN_MS = 3_000;
/** What takes longer than this says that it is on its way. */
const SAYS_WAIT_MS = 400;

const nameShort = (name: string): string => safeTuiText(path.posix.basename(name));
const lineWords = (line: number | undefined): string =>
  line === undefined || line < 1 ? "" : `, line ${line.toLocaleString("en-US")}`;
/** The same with words behind it. */
const lineBetween = (line: number | undefined): string => {
  const words = lineWords(line);
  return words === "" ? "" : `${words},`;
};
const managerOf = (platform: NodeJS.Platform): string =>
  platform === "darwin" ? "Finder" : platform === "win32" ? "the Explorer" : "its folder";
/** The row that shows a file where it lies. */
export const showWords = (platform: NodeJS.Platform = process.platform): string =>
  platform === "darwin"
    ? "Show in Finder"
    : platform === "win32"
      ? "Show in Explorer"
      : "Show in folder";

/** Where no program for the clipboard is found, and over SSH, the terminal is only asked for it, and nobody hears whether it did it. */
const ASKED = ", if your terminal allows it";
const COPIED: Readonly<Record<CopyDelivery, Note>> = {
  clipboard: ["Copied"],
  osc52: [`Copied${ASKED}`, "Copied?"],
  none: ["Not copied: this terminal has no clipboard Omega can reach", "Not copied"],
};

/** "Not opened", why, and that the path or the address is on the clipboard, when it is. `why` can have a shorter form for a narrow window. */
function notOpened(
  text: string,
  why: string | readonly [string, string],
  { copy, say, env, platform }: OpenSeams,
  what = "path",
): void {
  const delivery = copy(withoutScreen(env, platform)?.pathOf(text) ?? text);
  const [after, inShort] = {
    clipboard: [`. The ${what} is copied`, `, ${what} copied`],
    osc52: [`. The ${what} is copied${ASKED}`, `, ${what} copied?`],
    none: ["", ""],
  }[delivery] as [string, string];
  const [long, short = long] = typeof why === "string" ? [why] : why;
  say(
    each([
      `Not opened: ${long}${after}`,
      `Not opened: ${short}${after}`,
      `Not opened: ${short}${inShort}`,
      `Not opened: ${short}`,
      `Not opened${inShort}`,
      "Not opened",
    ]),
  );
}
const each = (note: Note): Note => [...new Set(note)];

interface Way {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv | undefined;
}

/** Starts one program after the other until one of them opens something. */
async function startOne(
  ways: readonly Way[],
  start: typeof startForPerson,
  waits: () => void,
): Promise<boolean> {
  const timer = setTimeout(waits, SAYS_WAIT_MS);
  try {
    for (const { command, args, env } of ways)
      if ((await start(command, args, FAILS_WITHIN_MS, env)).opened) return true;
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface FileToEdit {
  readonly path: string;
  readonly name: string;
  readonly line?: number | undefined;
  readonly column?: number | undefined;
  /** The person has typed which file is to be opened. A click only names what the model wrote, so there some names are refused. */
  readonly isAsked?: true;
}

/**
 * Hands the file to an editor with a window of its own: to its program where that is found, which asks nothing and knows the line, else by the
 * editor's own address. Either way the editor shows the text and runs nothing, whatever the file is. The address leads to the editor of this
 * computer, so over SSH and in a container only the program counts: the editor's own terminal has one there that knows the way back.
 */
export function openInEditor(editor: Editor, file: FileToEdit, seams: OpenSeams): void {
  const { env, platform = process.platform, say, start = startForPerson } = seams;
  const { path: real, line, column } = file;
  const address = platform === "win32" ? undefined : addressIn(editor, real, line);
  const words = file.isAsked
    ? wordsForAsked(editor, real, line, column)
    : wordsForProgram(editor, real, line);
  if (platform === "win32" || words === undefined || (address === undefined && !file.isAsked))
    return notOpened(real, `${editor.name} reads this name differently`, seams);
  const program = (seams.programOf ?? ((one) => programOf(one, env)))(editor);
  const isNear = withoutScreen(env, platform) === undefined && sharesFiles(env);
  const ways: readonly Way[] = [
    ...(program === undefined
      ? []
      : [{ command: program, args: words, env: editorsEnvironment(process.env) }]),
    ...(isNear && address !== undefined ? [commandFor(address, "open", env, platform)] : []),
  ];
  if (ways.length === 0) return notOpened(real, `${editor.name} is not on this computer`, seams);
  const [long, short] = [safeTuiText(file.name), nameShort(file.name)];
  void startOne(ways, start, () =>
    say([`Opening ${long} in ${editor.name}`, `Opening ${short}`, "Opening"]),
  ).then((opened) =>
    opened
      ? say(openedIn(editor.name, long, short, file.line))
      : notOpened(file.path, `${editor.name} did not start`, seams),
  );
}

function openedIn(editor: string, name: string, short: string, line: number | undefined): Note {
  const at = lineBetween(line);
  return [
    `Opened ${name}${at} in ${editor}. /editor changes it`,
    `Opened ${name}${at} in ${editor}`,
    `Opened ${short}${at} in ${editor}`,
    `Opened ${short} in ${editor}`,
    `Opened ${short}`,
    "Opened",
  ];
}

/** An editor that needs this window gets it until it ends. Nothing else of the chat goes on meanwhile, so not while Omega works. */
function openInWindow(editor: WindowEditor, file: FileToEdit, seams: OpenSeams): void {
  const { env } = seams;
  const program = (seams.programOf ?? ((one) => programOf(one, env)))(editor);
  if (program === undefined)
    return notOpened(file.path, `${editor.name} is not on this computer`, seams);
  const line = file.line !== undefined && file.line > 0 ? String(file.line) : "";
  const result = seams.inThisWindow?.(() =>
    spawnSync(program, [...editor.takes(file.path, line)], {
      stdio: "inherit",
      shell: false,
      env: editorsEnvironment(process.env),
    }),
  );
  if (result === undefined)
    return notOpened(
      file.path,
      [`${editor.name} needs this window, and Omega still works`, "Omega still works"],
      seams,
    );
  if (result.error !== undefined || (result.status !== null && result.status !== 0))
    return notOpened(file.path, `${editor.name} ended with an error`, seams);
  seams.say(openedIn(editor.name, safeTuiText(file.name), nameShort(file.name), file.line));
}

/**
 * Opens what was just looked up. An editor that nobody has named yet is asked for once, when there is one on this computer. Returns "asks" when
 * the file waits for that answer.
 */
export function openFound(file: FoundNow, seams: OpenSeams): "asks" | undefined {
  const { env, platform = process.platform, editor: choice } = seams;
  const far = withoutScreen(env, platform);
  if (file.isToEdit) {
    const editor = editorToOpen(env, choice);
    if (editor !== undefined && isWindowEditor(editor))
      return void openInWindow(editor, file, seams);
    if (far === undefined && editor !== undefined && sharesFiles(env))
      return void openInEditor(editor, file, seams);
    const isAsked = editor === undefined && far === undefined && choice !== NO_EDITOR;
    if (
      isAsked &&
      seams.askEditor !== undefined &&
      (seams.editorsHere ?? (() => editorsHere(env, true)))().length > 0
    ) {
      seams.askEditor();
      return "asks";
    }
  }
  if (
    (file.isToEdit || far !== undefined) &&
    !file.isFolder &&
    seams.lookInside?.(file.path, file.line) === true
  )
    return undefined;
  if (far !== undefined)
    copyInstead(far.pathOf(file.path), [file.name, nameShort(file.name)], far, seams);
  else showWithComputer(file, seams);
  return undefined;
}

/**
 * `/links open N`. The person has named the file, so every kind goes to an editor and none only to its folder, as this command has always done
 * it: to the one that was chosen, else to the one whose terminal this is, else to VS Code. Only who has none of them is asked. Returns "asks"
 * when the file waits for that answer, and "none" when there is nothing to choose, or nobody wants one.
 */
export function openAsked(file: FileToEdit, seams: OpenSeams): "asks" | "none" | undefined {
  const { env, platform = process.platform, editor: choice } = seams;
  const find = seams.programOf ?? ((one) => programOf(one, env));
  const editor =
    editorChosen(choice) ??
    [editorToOpen(env), EDITORS[0]!].find((one) => one !== undefined && find(one) !== undefined);
  if (editor !== undefined)
    return void (isWindowEditor(editor)
      ? openInWindow(editor, file, seams)
      : openInEditor(editor, { ...file, isAsked: true }, seams));
  const far = withoutScreen(env, platform);
  if (far !== undefined)
    return void copyInstead(far.pathOf(file.path), [file.name, nameShort(file.name)], far, seams);
  const canChoose =
    choice !== NO_EDITOR &&
    seams.askEditor !== undefined &&
    (seams.editorsHere ?? (() => editorsHere(env, true)))().length > 0;
  if (!canChoose) return "none";
  seams.askEditor!();
  return "asks";
}

/** Where nothing can be opened, the path or the address goes to the clipboard, and stands there to be read as well, by a shorter name where it has no room. */
function copyInstead(
  text: string,
  names: readonly string[],
  far: Pick<NoScreen, "inShort">,
  { copy, say }: OpenSeams,
): void {
  const delivery = copy(text);
  const what = delivery === "none" ? ["Not opened"] : COPIED[delivery];
  say(
    each([
      ...[text, ...names].map((name) => `${what[0]!}: ${safeTuiText(name)}. ${far.inShort}`),
      `${what[0]!}. ${far.inShort}`,
      ...what.map(
        (words) => `${words}${words.endsWith("?") ? "" : ":"} ${safeTuiText(names.at(-1)!)}`,
      ),
      ...what,
    ]),
  );
}

/** The computer's own program for a page, a picture, a table or a document. All that could start something is only shown where it lies. */
function showWithComputer(file: FoundNow, seams: OpenSeams): void {
  const { env, platform = process.platform, say, start = startForPerson } = seams;
  const [long, short] = [safeTuiText(file.name), nameShort(file.name)];
  if (file.opens === undefined)
    return notOpened(file.path, `Omega does not open the folder of ${short}`, seams);
  const isItself = file.isFolder || file.showsItself;
  // A Mac can show the file itself in its folder. Not inside of a program: there `opens` is the folder around that.
  const way =
    isItself || path.dirname(file.path) !== file.opens
      ? commandFor(file.opens, "open", env, platform)
      : commandFor(file.path, "folder", env, platform);
  const where = managerOf(platform);
  const [why, inShort] = file.isToEdit
    ? ["/editor opens it in an editor", "/editor opens it"]
    : file.whyNot === undefined
      ? ["Omega does not know this kind, so it only shows it", "Omega does not know this kind"]
      : WHY_NOT[file.whyNot];
  const done: Note = file.showsItself
    ? [`Opened ${long}`, `Opened ${short}`, "Opened"]
    : file.isFolder && file.opens === file.path
      ? [`Opened the folder ${long}`, `Opened the folder ${short}`, `Opened ${short}`, "Opened"]
      : [
          `Showing ${long} in ${where}. ${why}`,
          `Showing ${short} in ${where}. ${inShort}`,
          `Showing ${short} in ${where}`,
          `Showing ${short}`,
          "Showing its folder",
        ];
  void startOne([way], start, () => say([`Opening ${long}`, `Opening ${short}`, "Opening"])).then(
    (opened) =>
      opened ? say(done) : notOpened(file.path, `no program here opens ${short}`, seams),
  );
}
/** Why a click only shows a file where it lies, in a sentence and in a short one. Said only where it is known. */
const WHY_NOT: Readonly<Record<NonNullable<FoundNow["whyNot"]>, readonly [string, string]>> = {
  starts: ["It can start something, so a click does not open it", "It can start something"],
  page: [
    "A click opens only pages that were made in the folder of the chat",
    "It was not made here",
  ],
};

/** A web address goes to the browser. False for every other address. */
export function openWeb(address: string, seams: OpenSeams): boolean {
  const { env, platform = process.platform, say, start = startForPerson } = seams;
  const way = browserOpenCommand(sanitizeLinkUrl(address) ?? "", platform, env);
  const href = way?.args.at(-1);
  if (way === undefined || href === undefined) return false;
  const { host, username, password } = new URL(href);
  const site = safeTuiText(host);
  // `https://github.com@evil.example`: what stands before the sign is no site, and looks like one.
  if (username !== "" || password !== "") {
    notOpened(href, `this address hides that it leads to ${site}`, seams, "address");
    return true;
  }
  const far = withoutScreen(env, platform);
  if (far !== undefined) {
    const isInWindows = (env["WSL_DISTRO_NAME"] ?? "") !== "";
    copyInstead(href, [site], isInWindows ? { inShort: "For your browser" } : far, seams);
    return true;
  }
  void startOne([way], start, () =>
    say([`Opening ${site} in your browser`, `Opening ${site}`, "Opening"]),
  ).then((opened) =>
    opened
      ? say([`Opened ${site} in your browser`, `Opened ${site}`, "Opened"])
      : notOpened(href, "no browser was found", seams, "address"),
  );
  return true;
}

export interface FileChoiceSeams extends Omit<OpenSeams, "askEditor"> {
  readonly now?: typeof fileNow;
  /** Whether a browser shows a page as it lies there. */
  readonly opensAsItIs?: (file: FileOfChat) => boolean;
  /** Asks where code opens, and then opens this file: the row that calls it says "Open it". */
  readonly askThenOpen?: (file: FileOfChat) => void;
}

export interface FileChoice {
  readonly text: string;
  readonly run: () => void;
  /** It stands before the changed lines: this is what a person came for. */
  readonly isFirst?: true;
}

/** What the list offers for a file, opening it first. It is looked at once more before anything opens. */
export function fileChoices(file: FileOfChat, seams: FileChoiceSeams): readonly FileChoice[] {
  const { env, platform = process.platform, say, start = startForPerson, now = fileNow } = seams;
  const noScreen = withoutScreen(env, platform);
  const copy = {
    text: "Copy the path",
    run: () => say(COPIED[seams.copy(noScreen?.pathOf(file.path) ?? file.path)]),
  };
  const isText = file.isToEdit === true && platform !== "win32";
  const named = isText ? editorToOpen(env, seams.editor) : undefined;
  // One that needs this window is only offered where the chat can give it away.
  const known =
    named !== undefined && isWindowEditor(named) && seams.inThisWindow === undefined
      ? undefined
      : named;
  const name = safeTuiText(file.name);
  const isGone: Note = [`${name} is not there any more`, "Not opened: it is not there any more"];
  const isAnother: Note = [
    `${name} is another file now, so Omega did not open it`,
    "Not opened: it is another file now",
  ];
  const edit = (editor: Editor | WindowEditor) => (): void => {
    const current = now(file);
    if (current === undefined) return say(isGone);
    if (current.isToEdit !== true) return say(isAnother);
    const given = { path: current.path, name: file.name, line: file.line };
    if (isWindowEditor(editor)) openInWindow(editor, given, seams);
    else openInEditor(editor, given, seams);
  };
  const openIn = (editor: Editor | WindowEditor): FileChoice => ({
    text: `Open in ${editor.name}${lineWords(file.line)}`,
    run: edit(editor),
  });
  if (noScreen !== undefined)
    return [
      ...(known !== undefined && isWindowEditor(known) ? [openIn(known)] : []),
      file.isToLookAt === true ? { ...copy, isFirst: true } : copy,
    ];
  const show = (how: "open" | "folder") => (): void => {
    const current = now(file);
    if (current === undefined) return say(isGone);
    const isOther = file.isToLookAt === true && current.isToLookAt !== true;
    if (how === "open" && (isOther || !current.showsItself)) return say(isAnother);
    const { command, args } = commandFor(current.path, how, env, platform);
    // Windows opens it from another program, whose end says nothing.
    void start(command, args, platform === "win32" ? 0 : FAILS_WITHIN_MS).then(({ opened }) => {
      if (!opened)
        say([
          `Omega found no program that opens ${safeTuiText(current.path)}`,
          `Not opened: no program here opens ${nameShort(file.name)}`,
          "Not opened",
        ]);
      else if (how === "open") say([`Opened ${name}`, `Opened ${nameShort(file.name)}`, "Opened"]);
    });
  };
  const isFirst = file.isToLookAt === true && seams.opensAsItIs?.(file) !== false;
  const { askThenOpen } = seams;
  const mayAsk =
    isText &&
    named === undefined &&
    askThenOpen !== undefined &&
    seams.editor !== NO_EDITOR &&
    (seams.editorsHere ?? (() => editorsHere(env, true)))().length > 0;
  return [
    ...(known === undefined ? [] : [openIn(known)]),
    ...(mayAsk ? [{ text: "Open it", run: () => askThenOpen(file) }] : []),
    ...(isFirst
      ? [{ text: "Open it", run: show("open"), isFirst } as const]
      : file.showsItself
        ? [
            {
              text: known !== undefined || mayAsk ? "Open with its usual program" : "Open it",
              run: show("open"),
            },
          ]
        : []),
    { text: showWords(platform), run: show("folder") },
    copy,
  ];
}
