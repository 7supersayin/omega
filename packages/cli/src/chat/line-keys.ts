/**
 * A key in a message of the chat without the full screen. The person is asked before anything of it goes to the model, with the question
 * and the answers of the full screen (key-question.ts). A typed number answers, as in the line chat's other questions.
 */
import { knownSecretValues, registerHeldSecretValues } from "../connect/known-secret-values.js";
import { type ConnectVendor, OmegaConnectStore } from "../connect/store.js";
import { regExpReplace, regExpTest } from "../own-fields.js";
import { keyNotCheckedNote } from "../providers/live-key-check.js";
import type { QuestionLine } from "./answer-words.js";
import {
  API_KEY_VENDOR_CHOICES,
  apiKeyRefusalNotice,
  incompleteApiKeyNotice,
  savedKeyNotInUseLine,
  storeProviderApiKey,
  vendorOfApiKey,
} from "./auth-actions.js";
import { detectAllProviderOptions } from "./custom-providers/options.js";
import {
  askAboutKeys,
  isAskedAbout,
  type KeyAnswer,
  type KeyQuestionText,
  SentKeys,
} from "./key-question.js";
import { type ControlPromptSession, withControlPrompt } from "./terminal-io.js";
import { restOfMessage, SHORT_KEYS } from "./typed-keys.js";
import type { ChatCommandIo } from "./types.js";
import { writeOut } from "./utils.js";

/** A number counts once the question has stood for this long (ms): before that nobody has read it. */
const READABLE_MS = 600;
const MOST_QUESTIONS = 3;
/** A number means the same in every form of the question, and 1 costs nothing. */
const ORDER: readonly KeyAnswer[] = ["back", "send", "sign-in"];
const TOO_EARLY = "  Not used: that came before the question could be read. Type a number.\n";
const NO_ANSWER = "  That is not an answer here. Type a number, or Enter for your message back.\n";
const MESSAGE_KEPT = "  Your other message is kept. Type a number for this one.\n";

export interface LineKeyOptions {
  readonly io: ChatCommandIo;
  /** Signs in with this key and goes on with it; false when the key was not taken. */
  readonly signIn: (vendor: ConnectVendor, key: string, rest: string) => Promise<boolean>;
}

/** What becomes of a message: it is sent, something of it stands on the input line again, or Ctrl-C ended the question. */
export type KeyOutcome = "send" | "kept" | "stopped";

export class LineKeys {
  readonly #sent = new SentKeys();
  #chat: string | undefined;
  #open: AbortController | undefined;

  /** Ctrl-C: ends the question that is open. False when there is none. */
  stop(): boolean {
    this.#open?.abort();
    return this.#open !== undefined;
  }

  /** `chat`: a key that was sent on purpose is not asked about again in the same chat. */
  async ask(message: string, chat: string, { io, signIn }: LineKeyOptions): Promise<KeyOutcome> {
    if (this.#chat !== chat) this.#sent.clear();
    this.#chat = chat;
    const keys = isAskedAbout(message) ? this.#sent.newIn(message) : [];
    if (keys.length === 0) return "send";
    const env = io.env ?? process.env;
    const about = askAboutKeys(keys, {
      // Whose key it is has to stand in its beginning: there is no field here that asks for the company.
      canSignIn: keys.length === 1 && vendorOfApiKey(keys[0] ?? "") !== undefined,
      isStored: (vendor) =>
        detectAllProviderOptions(env).some(
          (one) =>
            one.via === "connect" &&
            one.configured &&
            (vendor === undefined || one.vendor === vendor),
        ),
    });
    const { vendor, key } = about;
    const asked = {
      ...about,
      choices: ORDER.flatMap((one) => about.choices.filter(({ answer }) => answer === one)),
    };
    this.#open = new AbortController();
    const { signal } = this.#open;
    const outcome = await withControlPrompt(
      io,
      { signal },
      async (session): Promise<KeyOutcome> => {
        const { answer, typed } = await answerOf(session, asked, (text) => writeOut(io, text));
        if (answer === "send") {
          this.#sent.add(keys);
          return "send";
        }
        // Not the short form: it begins as the saved key does, and the mask over all output would write over that on the input line.
        const rest = regExpReplace(restOfMessage(message), SHORT_KEYS, "[key]");
        const isIn =
          answer === "sign-in" &&
          vendor !== undefined &&
          key !== undefined &&
          (await signIn(vendor, key, rest));
        giveBack(session.line, [isIn ? rest : message, ...typed]);
        return "kept";
      },
    ).finally(() => {
      this.#open = undefined;
    });
    return outcome ?? "stopped";
  }
}

/** The question with a number for each answer. */
export const keyQuestionInLine = ({ question, choices }: KeyQuestionText): string =>
  [
    "",
    `  ${question}`,
    ...choices.map(({ words }, at) => `  ${at + 1}  ${words}`),
    "  Type a number. Enter alone gives you your message back.",
    "",
  ].join("\n");

/** `typed`: what was typed in place of an answer, so that it is not lost. */
async function answerOf(
  session: ControlPromptSession,
  asked: KeyQuestionText,
  say: (text: string) => void,
): Promise<{ readonly answer: KeyAnswer; readonly typed: readonly string[] }> {
  const typed: string[] = [];
  let note: string | undefined;
  for (let time = 0; time < MOST_QUESTIONS; time += 1) {
    const why = note;
    let shownAt = Number.POSITIVE_INFINITY;
    let isDrawnAgain = false; // after a stop of the process
    const line = await session.readLine(() => {
      if (why === undefined || isDrawnAgain) say(keyQuestionInLine(asked));
      if (why !== undefined) say(why);
      isDrawnAgain = true;
      shownAt = performance.now();
    });
    const words = line?.trim() ?? "";
    // They were in the middle of another message: the first line goes on with that one.
    if (words !== "" && time === 0 && (session.line?.begun() ?? "").trim() !== "") {
      session.line?.giveBack(line!);
      note = MESSAGE_KEPT;
      continue;
    }
    if (words === "") return { answer: "back", typed };
    const answer = regExpTest(/^[1-9]$/u, words)
      ? asked.choices[Number(words) - 1]?.answer
      : undefined;
    if (answer === "back") return { answer, typed };
    if (answer !== undefined && performance.now() - shownAt >= READABLE_MS)
      return { answer, typed };
    if (answer === undefined && words.length > 1) typed.push(words);
    note = answer === undefined ? NO_ANSWER : TOO_EARLY;
  }
  return { answer: "back", typed };
}

/** Puts the message on the input line again, behind what was begun there. */
function giveBack(line: QuestionLine | undefined, texts: readonly string[]): void {
  const text = texts.filter((one) => one.trim() !== "").join("\n");
  if (text === "") return;
  line?.giveBack(`${(line.begun() ?? "").trim() === "" ? "" : "\n"}${text}`);
}

/**
 * Saves the key as the key field of the full screen does, with its words. `chatOn`: the provider and the model that answer in this chat.
 * True when the chat has to take this key now, undefined when it was not saved.
 */
export async function saveKeyInLine(
  io: ChatCommandIo,
  vendor: ConnectVendor,
  key: string,
  chatOn: { readonly vendor: string | undefined; readonly model: string },
): Promise<boolean | undefined> {
  const env = io.env ?? process.env;
  const say = (text: string): void => writeOut(io, `\n  ${text}\n\n`);
  const fetches = io.fetch === undefined ? {} : { fetch: io.fetch };
  const refused =
    incompleteApiKeyNotice(vendor, key) ??
    (await apiKeyRefusalNotice(vendor, key, { env, ...fetches }));
  if (refused !== undefined) {
    say(refused);
    return undefined;
  }
  const store = new OmegaConnectStore({ env });
  const saved = await storeProviderApiKey(
    {
      setCredential: (one) => store.setCredential(one),
      storedCredential: async (one) => (await store.load()).credentials[one],
    },
    vendor,
    key,
  );
  if (!saved.ok) {
    say(saved.notice ?? `The key was not saved: ${saved.reason ?? "no reason was given"}.`);
    return undefined;
  }
  registerHeldSecretValues([key]);
  await knownSecretValues(env).catch(() => undefined);
  const other = await savedKeyNotInUseLine(vendor, key, env, store.dir);
  const isHere = chatOn.vendor === vendor;
  say(
    [
      `✓ ${API_KEY_VENDOR_CHOICES.find(({ id }) => id === vendor)?.label.replace(/\s*\(.*\)$/u, "") ?? vendor} API key saved.`,
      other,
      keyNotCheckedNote(vendor),
      isHere
        ? undefined
        : `This chat goes on with ${chatOn.model}. A new one with this key: omega chat --backend ${vendor}`,
    ]
      .filter((one) => one !== undefined)
      .join(" "),
  );
  return isHere && other === undefined;
}
