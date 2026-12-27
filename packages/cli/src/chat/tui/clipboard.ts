import { existsSync, mkdtempSync, utimesSync } from "node:fs";
import { chmod, lstat, readdir, rm, writeFile as writeFileToDisk } from "node:fs/promises";
import { execFile } from "../../own-programs.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PICTURE_OF_114, PICTURES_OF_A_CHAT } from "../pasted-picture.js";

/**
 * I6 — Ctrl-V clipboard read for the TUI composer. Text inserts at the cursor; an IMAGE on the
 * clipboard is written to a temp file of this chat ({@link pictureOfThisChat}) and inserted as an
 * `@path` mention, which the submit path already attaches as a real file (I4's `resolveFileMentions`)
 * — so a screenshot genuinely reaches the model, not just a label.
 *
 * ASYNCHRONOUS, AND BOUNDED. This runs on the keypress path. It used `spawnSync`, so a pasteboard
 * owner that hung (a stuck app holding the clipboard) blocked the Node event loop outright: no
 * repaint, no input, no streaming, with no way out but killing the process. Every helper now runs
 * through `execFile` under {@link CLIPBOARD_READ_TIMEOUT_MS}; a slow clipboard costs one empty paste.
 *
 * Linux reads the clipboard through whichever of `wl-paste` (Wayland), `xclip` or `xsel` is installed,
 * in that order. Windows uses PowerShell's built-in `Get-Clipboard`, so the TUI also works in native
 * Windows consoles that do not emit bracketed paste sequences.
 */
export type TuiClipboardEmptyReason = "missing-pngpaste" | "unavailable" | "ssh_remote_clipboard";

export type TuiClipboardContent =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "image"; readonly path: string }
  | { readonly kind: "empty"; readonly reason?: TuiClipboardEmptyReason };

/** Sync readers remain valid (tests, embedders); the real reader resolves asynchronously. */
export type TuiClipboardReader = () => TuiClipboardContent | Promise<TuiClipboardContent>;

/** How long one clipboard helper may run before the paste gives up (ms). */
export const CLIPBOARD_READ_TIMEOUT_MS = 1_500;

const WINDOWS_CLIPBOARD_COMMAND =
  "[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string](Get-Clipboard -Raw))))";

/** The outcome of running one clipboard helper. Binary clipboard output is kept as a Buffer. */
export interface ClipboardCommandResult {
  readonly ok: boolean;
  readonly stdout: string | Buffer;
  readonly errorCode?: string | number;
}

/** Runs `command args` without a shell, bounded by `timeoutMs`; never rejects. */
export type ClipboardCommandRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<ClipboardCommandResult>;

/** Injectable process/IO seams so tests never touch the real clipboard. */
export interface ReadSystemClipboardDeps {
  readonly run?: ClipboardCommandRunner;
  readonly imageTargetPath?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly writeFile?: (path: string, data: Uint8Array) => Promise<void>;
}

const runClipboardCommand: ClipboardCommandRunner = (command, args, timeoutMs) =>
  new Promise((resolve) => {
    try {
      execFile(
        command,
        [...args],
        { encoding: null, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
        (error, stdout) => {
          const code = error !== null && typeof error === "object" && "code" in error
            ? (error as { code?: unknown }).code
            : undefined;
          resolve({
            ok: error === null,
            stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ""),
            ...(typeof code === "string" || typeof code === "number" ? { errorCode: code } : {})
          });
        },
      );
    } catch {
      resolve({ ok: false, stdout: "" });
    }
  });

/** So long the pictures of a chat stay after it: what was not sent, what waits and what Up brings back still names them. */
const KEPT_AFTER_A_CHAT_MS = 24 * 60 * 60 * 1000;
let folderOfThisChat: string | undefined;
let picturesSoFar = 0;

/** The place of the next picture, in a folder that only its owner can open. A chat after this one removes the folder. */
function pictureOfThisChat(): string {
  if (folderOfThisChat === undefined || !existsSync(folderOfThisChat)) {
    const folder = mkdtempSync(join(tmpdir(), `omega-paste-${process.pid}-`));
    process.once("exit", () => {
      try {
        utimesSync(folder, new Date(), new Date()); // its day begins now
      } catch {
        // Then it is counted from the last picture on.
      }
    });
    folderOfThisChat = folder;
    void removeLeftBehind();
  }
  picturesSoFar += 1;
  return join(folderOfThisChat, `picture-${picturesSoFar}.png`);
}

/** Nothing was written there, so the next picture gets that number. */
function wasNoPicture(target: string): void {
  if (target.endsWith(`picture-${picturesSoFar}.png`) && !existsSync(target)) picturesSoFar -= 1;
}

/**
 * Removes the pictures of chats that ended more than a day ago, at the start of each chat. The files of version 1.14, which it
 * never removed, go in the same way, and until then only their owner may read them.
 */
export async function removeLeftBehind(folder = tmpdir(), now = Date.now()): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    const isOf114 = PICTURE_OF_114.test(name);
    const pid = Number(PICTURES_OF_A_CHAT.exec(name)?.[1] ?? 0);
    if (!isOf114 && (pid === 0 || isRunning(pid))) continue;
    const place = join(folder, name);
    try {
      const its = await lstat(place);
      if (process.getuid !== undefined && process.getuid() !== its.uid) continue;
      if (isOf114 ? !its.isFile() : !its.isDirectory()) continue;
      if (now - its.mtimeMs > KEPT_AFTER_A_CHAT_MS) await rm(place, { recursive: true, force: true });
      else if (isOf114 && (its.mode & 0o077) !== 0) await chmod(place, 0o600);
    } catch {
      // Somebody else removed it, or it stays until the system empties the folder.
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function outputText(result: ClipboardCommandResult): string {
  return typeof result.stdout === "string" ? result.stdout : result.stdout.toString("utf8");
}

function outputBytes(result: ClipboardCommandResult): Uint8Array {
  return typeof result.stdout === "string" ? Buffer.from(result.stdout, "binary") : result.stdout;
}

function isMissingCommand(result: ClipboardCommandResult): boolean {
  return result.errorCode === "ENOENT";
}

function includesPngMimeTypes(output: string): boolean {
  return output.split(/\r?\n/u).some((type) => type.trim().toLowerCase() === "image/png");
}

async function saveImage(
  place: () => string,
  result: ClipboardCommandResult,
  writeFile: (path: string, data: Uint8Array) => Promise<void>,
): Promise<TuiClipboardContent | undefined> {
  if (!result.ok || typeof result.stdout === "string") return undefined;
  const bytes = outputBytes(result);
  if (bytes.length === 0) return undefined;
  try {
    const path = place();
    await writeFile(path, bytes);
    return { kind: "image", path };
  } catch {
    return undefined;
  }
}

/** The text-clipboard helpers to try, in order, for this platform. */
export function clipboardTextCommands(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): readonly (readonly [string, readonly string[]])[] {
  if (platform === "darwin") {
    return [["pbpaste", []]];
  }
  if (platform === "win32") {
    return [["powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_CLIPBOARD_COMMAND]]];
  }
  if (platform === "linux" || platform === "freebsd" || platform === "openbsd") {
    const wayland = typeof env.WAYLAND_DISPLAY === "string" && env.WAYLAND_DISPLAY.length > 0
      ? [["wl-paste", ["--no-newline"]] as const]
      : [];
    return [...wayland, ["xclip", ["-selection", "clipboard", "-o"]], ["xsel", ["--clipboard", "--output"]]];
  }
  return [];
}

const macOsImageReader = (target: string): readonly [string, readonly string[]] => [
  "osascript",
  [
    "-l",
    "JavaScript",
    "-e",
    `ObjC.import("AppKit");\nObjC.import("Foundation");\nconst target = ${JSON.stringify(target)};\nconst pasteboard = $.NSPasteboard.generalPasteboard;\nlet data = null;\nfor (const type of ["public.png", "public.tiff"]) {\n  const candidate = pasteboard.dataForType(type);\n  if (candidate !== null && candidate !== undefined) { data = candidate; break; }\n}\nif (data === null) throw new Error("No image on clipboard");\nconst bitmap = $.NSBitmapImageRep.alloc.initWithData(data);\nconst png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, null);\nif (png === null || !png.writeToFileAtomically(target, true)) throw new Error("Could not save clipboard image");`,
  ],
];

const windowsImageScript =
  "$ErrorActionPreference='Stop'; "
  + "$image=Get-Clipboard -Format Image; "
  + "if($null -eq $image){exit 2}; "
  + "$stream=New-Object System.IO.MemoryStream; "
  + "try{$image.Save($stream,[System.Drawing.Imaging.ImageFormat]::Png); "
  + "$bytes=$stream.ToArray(); [Console]::OpenStandardOutput().Write($bytes,0,[int]$bytes.Length)} "
  + "finally{$stream.Dispose();$image.Dispose()}";

const windowsImageReader = (command: string): readonly [string, readonly string[]] => [
  command,
  ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsImageScript],
];

function isWsl(env: NodeJS.ProcessEnv): boolean {
  return typeof env.WSL_INTEROP === "string" || typeof env.WSL_DISTRO_NAME === "string";
}

async function readLinuxImage(
  run: ClipboardCommandRunner,
  place: () => string,
  env: NodeJS.ProcessEnv,
  writeFile: (path: string, data: Uint8Array) => Promise<void>,
): Promise<TuiClipboardContent | undefined> {
  if (typeof env.WAYLAND_DISPLAY === "string" && env.WAYLAND_DISPLAY.length > 0) {
    const types = await run("wl-paste", ["--list-types"], CLIPBOARD_READ_TIMEOUT_MS);
    if (types.ok && includesPngMimeTypes(outputText(types))) {
      const image = await run("wl-paste", ["--no-newline", "--type", "image/png"], CLIPBOARD_READ_TIMEOUT_MS);
      const saved = await saveImage(place, image, writeFile);
      if (saved !== undefined) return saved;
    }
  }

  const xclipTypes = await run("xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"], CLIPBOARD_READ_TIMEOUT_MS);
  if (xclipTypes.ok && includesPngMimeTypes(outputText(xclipTypes))) {
    const image = await run("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"], CLIPBOARD_READ_TIMEOUT_MS);
    return await saveImage(place, image, writeFile);
  }

  return undefined;
}

function placeOrNone(place: () => string): string | undefined {
  try {
    return place();
  } catch {
    return undefined;
  }
}

export function clipboardEmptyMessage(content: TuiClipboardContent): string {
  if (content.kind !== "empty") return "nothing to paste (the clipboard is empty or unreadable here)";
  if (content.reason === "missing-pngpaste") {
    return "pngpaste is not installed; install it or use @<path> to attach an image";
  }
  if (content.reason === "ssh_remote_clipboard") {
    return "remote clipboard is unavailable; use your terminal's paste";
  }
  if (content.reason === "unavailable") {
    return "no system clipboard is available in this session; use @<path> for a remote image";
  }
  return "nothing to paste (the clipboard is empty or unreadable here)";
}

export async function readSystemClipboard(deps: ReadSystemClipboardDeps = {}): Promise<TuiClipboardContent> {
  const run = deps.run ?? runClipboardCommand;
  const writeFile = deps.writeFile ?? (async (path, data) => { await writeFileToDisk(path, data, { mode: 0o600 }); });
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  // SSH exposes the remote host's clipboard tools, not the person's local clipboard. Do not read it
  // silently: the terminal's own paste path remains the reliable way to paste from the local machine.
  if ((env.SSH_CONNECTION?.length ?? 0) > 0 || (env.SSH_TTY?.length ?? 0) > 0) {
    return { kind: "empty", reason: "ssh_remote_clipboard" };
  }
  const place = (): string => deps.imageTargetPath ?? pictureOfThisChat();
  let missingImageHelper = false;
  let textHelperAvailable = false;

  // Image first: a copied screenshot usually ALSO carries a text placeholder; the image is the intent.
  if (platform === "darwin") {
    // These two write the file themselves. Without a place for it a text can still be pasted.
    const target = placeOrNone(place);
    for (const helper of target === undefined ? [] : ["pngpaste", "osascript"] as const) {
      const [command, args] = helper === "pngpaste" ? [helper, [target!]] as const : macOsImageReader(target!);
      const image = await run(command, args, CLIPBOARD_READ_TIMEOUT_MS);
      missingImageHelper ||= helper === "pngpaste" && isMissingCommand(image);
      if (!image.ok) continue;
      await chmod(target!, 0o600).catch(() => undefined);
      return { kind: "image", path: target! };
    }
    if (target !== undefined) wasNoPicture(target);
  } else if (platform === "win32" || (platform === "linux" && isWsl(env))) {
    for (const command of ["powershell.exe", "pwsh"] as const) {
      const image = await run(...windowsImageReader(command), CLIPBOARD_READ_TIMEOUT_MS);
      const saved = await saveImage(place, image, writeFile);
      if (saved !== undefined) return saved;
      if (!isMissingCommand(image)) break;
    }
  } else if (platform === "linux" || platform === "freebsd" || platform === "openbsd") {
    const linuxImage = await readLinuxImage(run, place, env, writeFile);
    if (linuxImage !== undefined) return linuxImage;
  }

  for (const [command, args] of clipboardTextCommands(platform, env)) {
    const text = await run(command, args, CLIPBOARD_READ_TIMEOUT_MS);
    textHelperAvailable ||= !isMissingCommand(text);
    if (text.ok) {
      const output = outputText(text);
      const clipboardText = platform === "win32"
        ? Buffer.from(output.trim(), "base64").toString("utf8")
        : output;
      return clipboardText.length > 0
        ? { kind: "text", text: clipboardText }
        : missingImageHelper
          ? { kind: "empty", reason: "missing-pngpaste" }
          : { kind: "empty" };
    }
  }

  if (missingImageHelper) return { kind: "empty", reason: "missing-pngpaste" };
  const hasUnixClipboardDisplay = typeof env.WAYLAND_DISPLAY === "string" && env.WAYLAND_DISPLAY.length > 0
    || typeof env.DISPLAY === "string" && env.DISPLAY.length > 0;
  return textHelperAvailable || platform === "darwin" || (platform === "linux" && hasUnixClipboardDisplay)
    ? { kind: "empty" }
    : { kind: "empty", reason: "unavailable" };
}
