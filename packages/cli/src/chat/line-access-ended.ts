import type { ModelProvider } from "@omega/core";
import { providerCredential, type ProviderCredential } from "../connect/provider-credential.js";
import { detectAllProviderOptions } from "./custom-providers/options.js";
import {
  type AccessChoice,
  accessChoices,
  choiceWords,
  type EndedAccess,
  keptWords,
  SEND_AGAIN,
  withEndedAccess,
} from "./ended-access.js";
import { andThen, goOnCommand } from "./go-on-command.js";
import { assembleMultilineInputLines } from "./input-buffer.js";
import { keyHomes } from "./key-homes.js";
import { CONSENT_SHORTCUT_ARM_MS } from "./tui/consent-gesture.js";
import type { ChatCommandIo } from "./types.js";
import { hasFlag } from "./utils.js";

/** The question after a sign-in, key or plan ended, as the line chat asks it: a typed number answers. */
export interface LineAccessQuestion {
  /** The provider that ended it, or that refused its default model. */
  readonly vendor: string;
  /** What the chat was connected with when the question came: see {@link connectionOf}. */
  readonly connection: object;
  readonly choices: readonly AccessChoice[];
  /** The message the provider refused, when it left no trace and can be sent again. */
  readonly refused: string | undefined;
  /** What the person typed before the question stood on the screen: messages, sent after the refused one. */
  readonly waiting: readonly string[];
  /** The line they had begun and not sent when the question came. */
  readonly begun: string;
  readonly shownAt: number;
  /** A number chose another provider. The question stays until the chat is connected to it. */
  readonly goesOn?: boolean;
  /** The model it chose in the place of a refused default. */
  readonly instead?: GoOn;
}

type GoOn = Extract<AccessChoice, { readonly kind: "go-on" }>;

/** What a chat is connected with: another one after each sign-in and each change of the model. */
export const connectionOf = (provider: ModelProvider): object =>
  providerCredential(provider) ?? provider;

/** The ways on for a sign-in, key or plan that ended. */
export const lineAccessChoices = (
  ended: EndedAccess,
  sent: ProviderCredential,
  env: NodeJS.ProcessEnv,
): readonly AccessChoice[] =>
  accessChoices(ended, sent, withEndedAccess(detectAllProviderOptions(env), keyHomes(env)), env).filter(
    ({ kind }) => kind !== "open" && kind !== "connect", // the address stands in the sentence, and only the full screen has the list of ways to connect
  );

/** `typed` takes the lines that wait and reads the one that is begun, at the moment the question is shown. */
export async function lineAccessQuestion(
  asked: Pick<LineAccessQuestion, "vendor" | "connection" | "choices" | "refused">,
  typed: () => { readonly lines: readonly string[]; readonly begun: string },
): Promise<LineAccessQuestion> {
  const { lines, begun } = typed();
  const waiting: string[] = [];
  // Only microtasks run in here, so no line arrives before the question is there.
  for await (const message of assembleMultilineInputLines(oneByOne(lines))) waiting.push(message);
  return { ...asked, waiting, begun: begun.trim(), shownAt: Date.now() };
}

async function* oneByOne(lines: readonly string[]): AsyncIterable<string> {
  yield* lines;
}

export function lineAccessText(sentence: string, question: LineAccessQuestion): string {
  const count = question.waiting.length + (question.refused === undefined ? 0 : 1);
  return [
    "",
    `  ${sentence}${keptWords(count)}`,
    ...question.choices.map((choice, index) => `  ${index + 1}  ${choiceWords(choice, count)}`),
    "  Type a number.",
    "",
    "",
  ].join("\n");
}

/** What the chat says of a message that the person began before the question. */
export const BEGUN_BEFORE =
  '  You began that line before the question, so it is kept as a message. Type a number: it is sent when you go on, and "Not now" gives it back.\n\n';

/** What the chat says when the provider that a number chose did not connect: the question stays. */
export const NOT_CONNECTED =
  "  The chat could not change to it, so nothing was sent. Type another number to go on.\n\n";

/**
 * Whether the person typed `line` when they could already read the question. Not a line they had begun before it, and not
 * one that was sent in its first moment. `sentAt` is unknown where no terminal is read.
 */
export function typedAfterQuestion(
  { begun, shownAt }: LineAccessQuestion,
  line: string,
  sentAt: number | undefined,
): boolean {
  if (sentAt !== undefined && sentAt - shownAt < CONSENT_SHORTCUT_ARM_MS) return false;
  return begun === "" || !line.startsWith(begun);
}

/** What the plain chat says to a key that answers no line of the question. It is no message, so it goes nowhere. */
export const KEY_NOT_SENT = "  That looks like a key, so it was not sent. Type the number of a line first.\n\n";

/** The key in `line`, when somebody pasted one at the question; `fits`: it is one of the company that is asked about, and a line takes one. */
export function keyAtQuestion(question: LineAccessQuestion | undefined, line: string): { readonly key: string; readonly fits: boolean } | undefined {
  const key = pastedApiKey(line); // also out of `export OPENAI_API_KEY=...`
  if (question === undefined || key === "" || /\s/u.test(key)) return undefined;
  const maker = vendorOfKey(key);
  if (maker === undefined && !looksLikeTypedKey(line)) return undefined;
  return { key, fits: maker === question.vendor && question.choices.some((choice) => choice.kind === "sign-in" && !choice.account) };
}

/** What is sent when the chat has another connection than the one that refused `refused`. */
export function sentAfterQuestion({ goesOn, refused, waiting }: LineAccessQuestion): {
  readonly lines: readonly string[];
  readonly note: string;
} {
  // A connection the person took in another way was not asked to answer the refused message.
  if (goesOn === true)
    return { lines: [...(refused === undefined ? [] : [SEND_AGAIN]), ...waiting], note: "" };
  const how = waiting.length === 0 ? " /retry sends it." : "";
  const note = refused === undefined ? "" : `  Your last message was not sent again.${how}\n\n`;
  return { lines: waiting, note };
}

/** The question while the chat is connected with `choice`, and the line that does it. */
export function choosing(
  question: LineAccessQuestion,
  choice: GoOn,
): readonly [LineAccessQuestion, string] {
  const instead = choice.insteadOfDefault === true ? { instead: choice } : {};
  return [
    { ...question, goesOn: true, ...instead },
    `/model ${choice.vendor}/${choice.model} --quiet`,
  ];
}

/** The model that takes the place of a refused default right now: it is asked for by its whole name, and not the project's own. */
export const insteadOfDefaultIn = (question: LineAccessQuestion | undefined): GoOn | undefined =>
  question?.goesOn === true ? question.instead : undefined;

/** The choice that a line names, when the line is its number and nothing else. */
export function typedAccessChoice(
  question: LineAccessQuestion | undefined,
  line: string,
): AccessChoice | undefined {
  return /^[1-9]$/u.test(line.trim()) ? question?.choices[Number(line) - 1] : undefined;
}

/** A line chat that ended so that `omega login` can have the terminal, and goes on with the same conversation. */
export interface SignInAgain {
  readonly vendor: string;
  readonly account: boolean;
  readonly sessionId: string;
  readonly kept: KeptMessages;
  /** The key, when it was pasted at the question itself or stood in a message: then nobody is asked for it. */
  readonly key?: string;
}

/** The messages of a {@link LineAccessQuestion}, for the chat that goes on after the sign-in. `back`: it stands on the input line then. */
export type KeptMessages = Pick<LineAccessQuestion, "refused" | "waiting"> & { readonly back?: string };

/** What is saved after a sign-in, and how to go on when Omega ends before the chat stands again. */
export function savedAfterSignIn(
  { account, sessionId, kept: { refused, waiting } }: SignInAgain,
  isStored: boolean,
): string | undefined {
  const access = isStored ? [account ? "your sign-in" : "your key"] : [];
  const saved = [...access, ...(refused === undefined ? [] : ["your message"])].join(" and ");
  if (saved === "") return undefined;
  const start = saved.charAt(0).toUpperCase() + saved.slice(1);
  const verb = isStored && refused !== undefined ? "are" : "is";
  const send = refused === undefined ? "" : ", then /retry sends the message";
  const lost = waiting.length === 0 ? "" : " What you typed after it is not saved.";
  const { command, note } = goOnCommand({ session: sessionId });
  return `${start} ${verb} saved. To go on: ${command}${send}.${andThen(note)}${lost}`;
}

/** Says that on Ctrl+C until the returned function is called. Without another listener Omega ends here, as it would. */
function sayOnInterrupt(text: string | undefined): () => void {
  const say = (): void => {
    if (text !== undefined) process.stderr.write(`\n${text}\n`);
    if (process.listenerCount("SIGINT") === 0) process.exit(130);
  };
  process.once("SIGINT", say);
  return () => process.off("SIGINT", say);
}

/** The pasted key answers one question. When it is refused too, nothing more is answered, and the question of the chat comes back. */
const onlyOnce = (key: string): (() => Promise<string>) => {
  let left = key;
  return async () => {
    const now = left;
    left = "";
    return now;
  };
};

/** Runs the sign-in, and returns how the chat goes on after it. `stands` is called as soon as it does. */
export async function signInAgain(
  signIn: SignInAgain,
  args: readonly string[],
  io: ChatCommandIo,
): Promise<{
  readonly args: readonly string[];
  readonly io: ChatCommandIo;
  readonly kept: KeptMessages;
  readonly stands: () => void;
}> {
  const { vendor, account, sessionId, kept, key } = signIn;
  const { loginCommand } = await import("../auth-command.js");
  const env = io.env ?? process.env, known = vendorForBackend(vendor);
  /** The variable that was read before a saved key, so its key was the refused one. */
  const refusedKey = account || known === undefined ? undefined : vendorEnvApiKey(known, env);
  // Ctrl+C while the browser is open ends the sign-in, not the chat: the question comes back. A second one ends Omega.
  const stopped = new AbortController();
  const stop = (): void => stopped.abort();
  process.once("SIGINT", stop);
  const how = account ? "--oauth" : key === undefined ? "--api-key" : "--key-stdin";
  const exitCode = await loginCommand([vendor, how], {
    ...(key === undefined ? {} : { readStdin: async () => key }),
    stdout: process.stdout,
    stderr: process.stderr,
    isTty: true,
    signal: stopped.signal,
    ...(key !== undefined ? { prompt: onlyOnce(key) } : {}),
    ...(io.env !== undefined ? { env: io.env } : {}),
  }).finally(() => process.off("SIGINT", stop));
  if (exitCode === 0 && refusedKey !== undefined && refusedKey.shared !== true)
    giveUpEnvKey(env, refusedKey.envVar, refusedKey.value);
  const stands = sayOnInterrupt(savedAfterSignIn(signIn, exitCode === 0));
  const { firstMessage: _, ...rest } = io;
  const isSentNow = exitCode === 0 && kept.refused !== undefined;
  return {
    args: [
      ...withoutSession(args),
      "--session",
      sessionId,
      ...(hasFlag(args, "--backend") || hasFlag(args, "--model") ? [] : ["--backend", vendor]),
    ],
    io: isSentNow ? { ...rest, firstMessage: SEND_AGAIN } : rest,
    kept: isSentNow ? { refused: undefined, waiting: kept.waiting } : kept,
    stands,
  };
}

/** The arguments without the ones that choose a conversation. */
function withoutSession(args: readonly string[]): readonly string[] {
  return args.filter(
    (arg, index) =>
      !/^--(?:session|resume|continue)(?:=|$)/u.test(arg) &&
      !/^--(?:session|resume)$/u.test(args[index - 1] ?? ""),
  );
}
import { vendorEnvApiKey, vendorForBackend } from "../connect/vendor-metadata.js";
import { giveUpEnvKey } from "./unnamed-model.js";
import { pastedApiKey } from "../auth/pasted-api-key.js";
import { vendorOfKey } from "../secret-key-starts.js";
import { looksLikeTypedKey } from "./credential-value.js";
