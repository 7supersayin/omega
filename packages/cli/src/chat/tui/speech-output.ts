import { spawn } from "../../own-programs.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { linkCheck, replaceEach } from "../../forward-match.js";
import {
  createServeSpeechProvider,
  type ServeSpeechProviderSetup,
} from "../../serve-speech-provider.js";
import {
  OPENAI_REALTIME_SPEECH_MODEL,
  type ModelUsage,
  type OmegaSpeechProvider,
  type OmegaSpeechSynthesizeResult,
} from "@omega/core";
import { maskCaughtErrorText } from "../../environment-variable-name.js";
import { ModelPolicyRefusedError } from "../../model-policy.js";
import { ownField } from "../../own-fields.js";
import { sanitizeExternalTerminalText } from "../terminal-text-sanitizer.js";
import { isFreeVoice, silentUnderLimit } from "./voice-cost.js";

export const TUI_SPEECH_OUTPUT_ENV = "OMEGA_SPEECH_OUTPUT" as const;
export const TUI_SPEECH_MAX_CHARS_ENV = "OMEGA_SPEECH_MAX_CHARS" as const;
const DEFAULT_SPEECH_MAX_CHARS = 1_200;

export interface TuiSpeechOutput {
  readonly enabled: boolean;
  readonly configured: boolean;
  /** What to change for another voice, model, server or key. */
  readonly settings?: SpeechSettings;
  /** Why a chat with a cost limit stays silent with this voice; undefined when the price is known (voice-cost.ts). */
  readonly silentUnderLimit?: () => string | undefined;
  /** Speaks `text` after what waits already. */
  readonly speak: (text: string, hooks?: TuiSpeechHooks) => Promise<void>;
  /** Ends what is being spoken, and its cost, and drops what waits. */
  readonly stop: () => void;
  /** Whether a voice is heard now. */
  readonly isHeard: () => boolean;
}

/** Where each setting of the speech server stands: the option that was typed, or the variable. */
export interface SpeechSettings {
  readonly key: string;
  readonly model: string;
  readonly voice: string;
  readonly address: string;
}
const SETTINGS: SpeechSettings = {
  key: "OMEGA_SPEECH_API_KEY",
  model: "OMEGA_SPEECH_MODEL",
  voice: "OMEGA_SPEECH_VOICE",
  address: "OMEGA_SPEECH_BASE_URL",
};
function settingsOf(args: readonly string[], key: string): SpeechSettings {
  // An option wins over its variable, so naming the variable beside it would help nobody.
  const typed = (option: string, variable: string): string =>
    args.some((arg) => arg === option || arg.startsWith(`${option}=`)) ? option : variable;
  return {
    key,
    model: typed("--speech-model", SETTINGS.model),
    voice: typed("--speech-voice", SETTINGS.voice),
    address: typed("--speech-base-url", SETTINGS.address),
  };
}

export interface TuiSpeechHooks {
  /** Asked when it is this text's turn: a reply that waited is not made any more once the money is spent. */
  readonly may?: () => boolean;
  /** What the text cost, also when it was stopped or failed. Without `usage` the voice spoke and did not tell. */
  readonly paid?: (cost: { readonly model: string; readonly usage?: ModelUsage }) => void;
  /** Called before the sound is played, when the voice did not say `asked` word for word. */
  readonly otherWords?: (asked: string, said: string) => void;
}

export interface TuiSpeechOutputOptions {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof fetch;
  readonly provider?: OmegaSpeechProvider;
  readonly playAudio?: (audio: Uint8Array, contentType: string, signal: AbortSignal) => Promise<void>;
}

/** Speech output is opt-in so an existing chat session never starts playing audio unexpectedly. */
export function tuiSpeechOutputEnabled(
  args: readonly string[] = [],
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (args.includes("--no-speech-output")) return false;
  if (args.includes("--speech-output")) return true;
  const value = env[TUI_SPEECH_OUTPUT_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

/** Keep spoken replies useful without reading markdown syntax, source dumps, or an unbounded answer. */
export function spokenTextForReply(text: string, maxChars = DEFAULT_SPEECH_MAX_CHARS): string {
  const normalizedMax =
    Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : DEFAULT_SPEECH_MAX_CHARS;
  const withoutCode = text.replace(/```[\s\S]*?```/gu, " code omitted ");
  const withoutLinks = withoutCode.includes("](")
    ? replaceEach(
        withoutCode,
        /\[([^\]]+)\]\([^)]*\)/gu,
        /\[/g,
        (reply) => linkCheck(reply, /\)/g, 0),
        "$1",
      )
    : withoutCode;
  const plain = withoutLinks
    .replace(/[`*_>#]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (plain.length <= normalizedMax) return plain;
  const suffix = " … reply shortened for speech.";
  if (normalizedMax <= suffix.length)
    return `${plain.slice(0, Math.max(0, normalizedMax - 1)).trimEnd()}…`;
  return `${plain.slice(0, normalizedMax - suffix.length).trimEnd()}${suffix}`;
}

export function createTuiSpeechOutput(options: TuiSpeechOutputOptions = {}): TuiSpeechOutput {
  const args = options.args ?? [];
  const env = options.env ?? process.env;
  const enabled = tuiSpeechOutputEnabled(args, env);
  if (!enabled) return disabledSpeechOutput(false);

  let setup: ServeSpeechProviderSetup | undefined;
  try {
    setup =
      options.provider === undefined
        ? createServeSpeechProvider(args, env, {
            ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
          })
        : undefined;
  } catch {
    return disabledSpeechOutput(true);
  }
  const provider = options.provider ?? setup?.provider;
  if (provider === undefined) return disabledSpeechOutput(true);

  const maxChars = configuredMaxChars(env[TUI_SPEECH_MAX_CHARS_ENV]);
  const settings = setup === undefined ? undefined : settingsOf(args, setup.credentialRef);
  const voice =
    setup === undefined || settings === undefined
      ? undefined
      : { ...setup.speaks, modelSetting: settings.model };
  const isFree = (): boolean => voice !== undefined && isFreeVoice(voice);
  const playAudio = options.playAudio ?? playAudioOnHost;
  let queue = Promise.resolve();
  let speaking = new AbortController();
  let heard: AbortSignal | undefined;
  return {
    enabled: true,
    configured: true,
    ...(settings === undefined ? {} : { settings }),
    ...(voice === undefined ? {} : { silentUnderLimit: () => silentUnderLimit(voice, env) }),
    speak: (text, { may, paid, otherWords } = {}): Promise<void> => {
      const asked = spokenTextForReply(text, maxChars);
      if (asked.length === 0) return Promise.resolve();
      const { signal } = speaking;
      const next = queue
        .catch(() => undefined)
        .then(async () => {
          if (signal.aborted || may?.() === false) return;
          const count = ({ usage, model }: Pick<OmegaSpeechSynthesizeResult, "usage" | "model">) =>
            isFree() ? undefined : paid?.({ model: model ?? "speech", ...(usage === undefined ? {} : { usage }) });
          const result = await provider.synthesize({ text: asked, signal }).catch((error: unknown) => {
            if (Object(error).usage !== undefined) count(Object(error));
            throw error;
          });
          count(result);
          if (result.spokenText !== undefined) otherWords?.(asked, result.spokenText);
          if (signal.aborted) return;
          heard = signal;
          try {
            await playAudio(result.audio, result.contentType, signal);
          } finally {
            if (heard === signal) heard = undefined;
          }
        })
        .catch((error: unknown) => {
          if (!signal.aborted) throw error; // a stop is no failure
        });
      queue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    stop: () => {
      speaking.abort();
      speaking = new AbortController();
    },
    isHeard: () => heard?.aborted === false,
  };
}

/** The line for a voice that did not read `asked` word for word: the place where it left the text. */
export function otherWordsLine(asked: string, said: string): string {
  const heard = sanitizeExternalTerminalText(said)
    .split(/\s+/u)
    .filter((word) => word.length > 0);
  if (heard.length === 0) {
    return "The voice did not tell what it said, so it may differ from the text.";
  }
  const wanted = asked.split(/\s+/u);
  const plain = (word = ""): string =>
    word
      .normalize("NFKC")
      .toLowerCase()
      .replaceAll("\u2019", "'")
      .replace(/^["'([{\u201c\u2018]+|["')\]}\u201d.,;:!?\u2026]+$/gu, "");
  const longest = Math.max(wanted.length, heard.length);
  let at = 0;
  while (at < longest && plain(wanted[at]) === plain(heard[at])) at += 1;
  const near = (words: readonly string[]): string => words.slice(Math.max(0, at - 4), at + 8).join(" ");
  return `The voice did not read word for word: it said "${near(heard)}" for "${near(wanted)}".`;
}

/** What stands behind "Not read aloud: ", for the person at the chat: what happened and the setting that helps, without a secret. */
export function speechFailureReason(error: unknown, settings: SpeechSettings = SETTINGS): string {
  const rule = error instanceof ModelPolicyRefusedError;
  const message = error instanceof Error ? error.message : String(error);
  const words = rule ? message : inWordsForAPerson(error, message, settings);
  const reason = sanitizeExternalTerminalText(maskCaughtErrorText(error, words))
    .replace(/\s+/gu, " ")
    .trim();
  const most = rule ? 2_000 : 700; // what permits it stands at the end
  return reason.length > most ? `${reason.slice(0, most - 1)}…` : reason;
}

/** The parts of a message that only a program can use: names of functions and options. */
const FOR_A_PROGRAM = /createOmega|realtime\.|\bfetch\b|\bspeechModel\b|\bbaseUrl\b/u;
const AGAIN = "and start Omega again";

function inWordsForAPerson(
  error: unknown,
  message: string,
  { key, model, voice, address }: SpeechSettings,
): string {
  const refused = /^Speech provider \S+ synthesize failed: (\d{3}) ([\s\S]*)$/u.exec(message);
  if (refused !== null) {
    const status = refused[1]!;
    const [reply, ends] = withoutTheNote(refused[2]!);
    if (status === "401") return `the voice service refused the key in ${key}.`;
    const said = serversWords(reply);
    if (ends !== undefined)
      return `OpenAI ends this voice on ${ends.day}, and the voice service refused it now. Set ${model} to ${OPENAI_REALTIME_SPEECH_MODEL} ${AGAIN}.`;
    return `the voice service answered with error ${status}${said === "" ? "." : `: ${said}`}`;
  }
  const voices = /has no voice '([^']*)'\. It has ([^.]+)\./u.exec(message);
  if (voices !== null)
    return `OpenAI's new voice service has no voice "${voices[1]}". Set ${voice} to one of these ${AGAIN}: ${voices[2]}.`;
  const [code, call] = [ownField(error, "code"), ownField(error, "syscall")];
  if (code === "ENOENT" && typeof call === "string" && call.startsWith("spawn "))
    return `the program that plays the sound, ${call.slice("spawn ".length)}, is not installed on this computer.`;
  if (message === "fetch failed")
    return `the voice service cannot be reached. Its address stands in ${address}.`;
  return message
    .replace(/^Speech provider \S+?:? /u, "")
    .split(/(?<=[.!?]) /u)
    .filter((sentence) => !FOR_A_PROGRAM.test(sentence))
    .join(" ");
}

/** A server's reply without what core adds for a program once OpenAI ends a voice model, and which model that is. */
function withoutTheNote(
  reply: string,
): readonly [reply: string, ends?: { readonly model: string; readonly day: string }] {
  const note = / \(OpenAI's own API stops serving (\S+) on (\d{4}-\d\d-\d\d)\.[\s\S]*$/u.exec(reply);
  if (note === null) return [reply];
  const day = new Date(note[2]!).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return [reply.slice(0, note.index), { model: note[1]!, day }];
}

/** The sentence in a speech server's error, which most servers send as JSON. */
function serversWords(reply: string): string {
  let said = reply;
  try {
    const body: unknown = JSON.parse(reply);
    const error = ownField(body, "error") ?? body;
    const message = typeof error === "string" ? error : ownField(error, "message");
    if (typeof message === "string") said = message;
  } catch {
    // plain text
  }
  const line = said.replace(/\s+/gu, " ").trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

function disabledSpeechOutput(enabled: boolean): TuiSpeechOutput {
  return {
    enabled,
    configured: false,
    speak: async () => undefined,
    stop: () => undefined,
    isHeard: () => false,
  };
}

function configuredMaxChars(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_SPEECH_MAX_CHARS;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 20_000
    ? parsed
    : DEFAULT_SPEECH_MAX_CHARS;
}

async function playAudioOnHost(
  audio: Uint8Array,
  contentType: string,
  signal: AbortSignal,
): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "omega-speech-"));
  const filePath = path.join(directory, `reply${audioExtension(contentType)}`);
  try {
    await writeFile(filePath, audio);
    const [command, args] = playbackCommand(filePath);
    await runPlayback(command, args, signal);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function playbackCommand(filePath: string): readonly [string, readonly string[]] {
  if (process.platform === "darwin") return ["afplay", [filePath]];
  if (process.platform === "win32") {
    return [
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(New-Object Media.SoundPlayer '${filePath.replaceAll("'", "''")}').PlaySync()`,
      ],
    ];
  }
  return ["ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet", filePath]];
}

function runPlayback(
  command: string,
  args: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { stdio: "ignore", windowsHide: true, signal });
    const end = (): void => void child.kill();
    process.once("exit", end); // the sound does not outlive the chat, also when its window is closed
    child.once("close", () => process.off("exit", end));
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`audio playback exited with code ${code ?? "unknown"}`));
    });
  });
}

function audioExtension(contentType: string): string {
  const normalized = contentType.toLowerCase();
  if (normalized.includes("wav")) return ".wav";
  if (normalized.includes("ogg") || normalized.includes("opus")) return ".ogg";
  if (normalized.includes("aac")) return ".aac";
  if (normalized.includes("flac")) return ".flac";
  return ".mp3";
}
