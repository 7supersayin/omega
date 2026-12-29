import { ownField } from "../own-fields.js";
import { localServerHeaders, type ServedContextWindowOptions } from "./served-context-window.js";

/**
 * An end for an answer that has none.
 *
 * A small model on one's own computer sometimes writes on and on. Two forms were seen: the same lines over and over, and, with Ollama, a
 * tool call that never becomes whole. Ollama holds that back, so the chat said "No word from the model" for an hour, although two whole
 * calls of the same answer had come after four seconds.
 *
 * This stands between Omega and the server, for Ollama, LM Studio and llama.cpp with a model that runs there. A model of Ollama's cloud,
 * and any other program at a local address, which can pass what it gets on to a paid service, get and give what they always did.
 */

/** The longest answer asked for when neither the person nor the model file says one: room for a file of about 1,500 lines. */
export const LOCAL_ANSWER_TOKENS = 16_384;
/**
 * So long nothing comes behind whole tool calls; then the answer ends and they run. What the model still wanted, it asks for after them.
 * On a slow computer a long file behind a short call takes longer, and how slow it is the answer says itself: the wait is ten times as long as
 * the calls took. That time has the reading of the chat in it, a minute or two without a graphics card, so there is a most as well.
 */
export const SILENT_BEHIND_CALLS_MS = 180_000;
export const MOST_SILENT_BEHIND_CALLS_MS = 900_000;
const TIMES_THE_CALLS = 10;
/** Ends like that for one message of the person. A model that begins the same long call again each time gets the time for it. */
const MOST_CUTS = 2;
const QUESTION_TIMEOUT_MS = 2_000;

const STOPPED = {
  repeats: "The model kept repeating itself, so I stopped it.",
  endless: "The model came to no end with this answer, so I stopped it.",
} as const;

/** What happened, in the person's words, when `message` is that of an answer that was stopped here. */
export const stoppedAnswer = (message: string): string | undefined =>
  Object.values(STOPPED).find((words) => message.includes(words));
export const AFTER_STOPPED_ANSWER = "Try again or /model for another one.";

/** The same with the next step, for the chat. */
export function stoppedAnswerLine(message: string): string | undefined {
  const said = stoppedAnswer(message);
  return said === undefined ? undefined : `${said} ${AFTER_STOPPED_ANSWER}`;
}

function stopped(why: keyof typeof STOPPED): Error {
  // Final (core reads this mark): sent again, the same minutes would pass once more.
  return Object.defineProperty(new Error(STOPPED[why]), "transportRetryFinal", { value: true });
}

type Row = Readonly<Record<string, unknown>>;
const row = (value: unknown): Row | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Row) : undefined;
const of = (value: unknown, field: string): unknown => {
  const from = row(value);
  return from === undefined ? undefined : ownField(from, field);
};
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const words = (value: unknown): string => (typeof value === "string" ? value : "");
const parsed = (text: string): Row | undefined => {
  try {
    return row(JSON.parse(text));
  } catch {
    return undefined;
  }
};

/**
 * `send` for the chat requests to a local server, with an end for each answer. No message waits for a question of this: what Omega asks
 * Ollama about the model anyway is overheard, and the others are asked behind the first message with tools.
 */
export function endingLocalAnswers(
  send: typeof fetch,
  options: ServedContextWindowOptions,
): typeof fetch {
  if (options.customProxy === true) return send;
  let known: LocalModel | "other" | undefined;
  let asking: Promise<LocalModel | "other" | undefined> | undefined;
  let hearing: Promise<void> | undefined;
  /** The answers ended behind their calls, by the message they are for: a helper asks the same server. */
  const cuts = new Map<string, number>();
  const find = async (): Promise<LocalModel | "other" | undefined> => {
    if (known !== undefined) return known;
    asking ??= localModel(send, options);
    const found = await asking;
    asking = undefined;
    return (known ??= found);
  };
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const asked = typeof init?.body === "string" ? parsed(init.body) : undefined;
    if (/\/api\/show$/u.test(url) && asked?.model === options.model) {
      const response = await send(input, init);
      const told = response.clone().json() as Promise<unknown>;
      hearing = told.then(
        (shown) => void (response.ok && (known ??= ollamaModel(row(shown) ?? {}))),
        () => undefined,
      );
      return response;
    }
    const isNative = /\/api\/chat$/u.test(url);
    if (asked === undefined || !(isNative || /\/chat\/completions$/u.test(url)))
      return send(input, init);
    await hearing; // whoever asked has read that answer by now
    if (known === "other") return send(input, init);

    const message = personsWords(asked);
    if (of(list(asked.messages).at(-1), "role") !== "tool") cuts.delete(message);
    const limited =
      known === undefined || known.hasOwnLimit ? undefined : withLimit(asked, isNative);
    const askedAt = Date.now(); // Ollama sends not even its headers before it has read the chat
    const response = await send(
      input,
      limited === undefined ? init : { ...init, body: JSON.stringify(limited) },
    );
    if (!response.ok || response.body === null || asked.stream !== true) return response;
    if (options.vendor !== "ollama" && list(asked.tools).length > 0) void find();
    const answer = new Answer(isNative, limited !== undefined, message, askedAt);
    const ended = withEnd(response.body, answer, {
      isLocal: async () => {
        const model = await find();
        return model === undefined ? undefined : model !== "other";
      },
      mayCut: () => (cuts.get(message) ?? 0) < MOST_CUTS,
      onCut: () => {
        if (cuts.size > 100) cuts.clear();
        cuts.set(message, (cuts.get(message) ?? 0) + 1);
      },
    });
    const { status, statusText, headers } = response;
    return new Response(ended, { status, statusText, headers });
  };
}

interface LocalModel {
  /** The model file says how long an answer may be. */
  readonly hasOwnLimit: boolean;
}

/** What answers at the address: a model that runs there, something else, or nothing at this moment. */
async function localModel(
  send: typeof fetch,
  options: ServedContextWindowOptions,
): Promise<LocalModel | "other" | undefined> {
  const root = options.baseUrl.trim().replace(/\/+$/u, "").replace(/\/v1$/u, "");
  let unauthorized = false;
  const ask = async (path: string, body?: object): Promise<Row> => {
    if (unauthorized) return {};
    const response = await send(`${root}${path}`, {
      headers: { ...localServerHeaders(options), "content-type": "application/json" },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      redirect: "manual", // the key goes to this server only
      signal: AbortSignal.timeout(QUESTION_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) {
      unauthorized = true;
      return {};
    }
    const text = await response.text();
    return (response.ok ? parsed(text) : undefined) ?? {};
  };
  try {
    if (Array.isArray((await ask("/api/ps")).models))
      return ollamaModel(await ask("/api/show", { model: options.model }));
    if (unauthorized) return "other";
    if (Array.isArray((await ask("/api/v0/models")).data)) return { hasOwnLimit: false }; // LM Studio
    if (unauthorized) return "other";
    const { default_generation_settings: settings } = await ask("/props"); // llama.cpp
    return row(settings) === undefined ? "other" : { hasOwnLimit: false };
  } catch {
    return undefined;
  }
}

/** What Ollama says of a model (`/api/show`); undefined when it says nothing of it. */
function ollamaModel(shown: Row): LocalModel | "other" | undefined {
  if (shown.remote_host !== undefined || shown.remote_model !== undefined) return "other";
  if (shown.model_info === undefined && shown.details === undefined) return undefined;
  return { hasOwnLimit: /^\s*num_predict\s/mu.test(words(shown.parameters)) };
}

let isNumberOmegasOwn = false;

/**
 * The settings of the controller that a one-shot chat asks for its longest answer. When nobody set a number, it asks every model for up to
 * 65,536 tokens, more than most windows of a local model have. Such a number gives way to the limit here; any other is a person's.
 */
export function notingOwnNumber<T extends { readonly baseMaxOutputTokens?: number }>(
  settings: T,
): T {
  isNumberOmegasOwn = settings.baseMaxOutputTokens === undefined;
  return settings;
}

/** `body` with the limit, or undefined when it says one already that is not a larger one of Omega's own. */
function withLimit(body: Row, isNative: boolean): Row | undefined {
  const isFree = (said: unknown): boolean =>
    said === undefined ||
    (isNumberOmegasOwn && typeof said === "number" && said > LOCAL_ANSWER_TOKENS);
  if (isNative)
    return isFree(of(body.options, "num_predict"))
      ? { ...body, options: { ...row(body.options), num_predict: LOCAL_ANSWER_TOKENS } }
      : undefined;
  const name = body.max_completion_tokens === undefined ? "max_tokens" : "max_completion_tokens";
  return isFree(body[name]) ? { ...body, [name]: LOCAL_ANSWER_TOKENS } : undefined;
}

function personsWords(body: Row): string {
  const message = list(body.messages)
    .filter((one) => of(one, "role") === "user")
    .at(-1);
  const content = of(message, "content");
  return typeof content === "string"
    ? content
    : list(content)
        .map((part) => words(of(part, "text")))
        .join("\n");
}

/** One answer as its lines come in, in the form of Ollama's `/api/chat` or of chat completions. */
class Answer {
  /** When something new came last. */
  newsAt = Date.now();
  private calledAt = Date.now();
  /** Why it is to be stopped, when it is. */
  stop: Error | undefined;
  private readonly text = new Repetition();
  private readonly thinking = new Repetition();
  /** The arguments of each call as far as they came. Ollama's own form has whole calls only. */
  private readonly calls = new Map<unknown, string>();

  constructor(
    private readonly isNative: boolean,
    private readonly isLimited: boolean,
    private readonly asked: string,
    private readonly askedAt: number,
  ) {}

  hasWholeCalls(): boolean {
    return (
      this.calls.size > 0 && [...this.calls.values()].every((args) => parsed(args) !== undefined)
    );
  }

  /** So long nothing may come behind the calls. */
  silence(): number {
    const calls = TIMES_THE_CALLS * (this.calledAt - this.askedAt);
    return Math.min(MOST_SILENT_BEHIND_CALLS_MS, Math.max(SILENT_BEHIND_CALLS_MS, calls));
  }

  /** The line that ends the answer here as one that is whole. */
  end(): string {
    return this.isNative
      ? `${JSON.stringify({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop" })}\n`
      : `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`;
  }

  /** `line` as it goes on to Omega. */
  take(line: string): string {
    const start = this.isNative ? "" : "data:";
    const told = line.startsWith(start) ? parsed(line.slice(start.length)) : undefined;
    if (told === undefined) return line;
    const choice = list(told.choices)[0];
    const said = this.isNative ? told.message : of(choice, "delta");
    this.hear(this.text, words(of(said, "content")));
    this.hear(
      this.thinking,
      words(of(said, "thinking")) ||
        words(of(said, "reasoning_content")) ||
        words(of(said, "reasoning")),
    );
    for (const call of list(of(said, "tool_calls"))) {
      const nth = this.isNative ? this.calls.size : (of(call, "index") ?? 0);
      const args = this.isNative ? "{}" : words(of(of(call, "function"), "arguments"));
      this.calls.set(nth, (this.calls.get(nth) ?? "") + args);
      this.newsAt = this.calledAt = Date.now();
    }
    const reason = this.isNative ? told.done_reason : of(choice, "finish_reason");
    if (reason !== "length" || !this.isLimited) return line;
    // Core runs no call of an answer that a limit cut, because the last one can be half. These are whole.
    if (this.hasWholeCalls())
      return this.isNative
        ? JSON.stringify({ ...told, done_reason: "stop" })
        : `data: ${JSON.stringify({ ...told, choices: [{ ...row(choice), finish_reason: "tool_calls" }] })}`;
    if (this.calls.size === 0 && !this.text.hasAny && !this.thinking.hasAny)
      this.stop = stopped("endless");
    return line;
  }

  private hear(heard: Repetition, piece: string): void {
    if (piece === "") return;
    this.newsAt = Date.now();
    if (heard.add(piece, this.asked)) this.stop ??= stopped("repeats");
  }
}

/** So many letters are looked at, and the same text has to fill them at least so many times. */
const REPEATED = [
  { letters: 8_000, times: 40 },
  { letters: 12_000, times: 8 },
] as const;
const LOOK_EVERY = 400;

/** Tells whether a text that grows has come to say one thing over and over. */
class Repetition {
  hasAny = false;
  private tail = "";
  private fresh = 0;
  private isAskedFor = false;

  add(piece: string, asked: string): boolean {
    this.hasAny ||= piece.trim() !== "";
    if (this.isAskedFor) return false;
    this.tail = (this.tail + piece).slice(-REPEATED[1].letters);
    this.fresh += piece.length;
    if (this.fresh < LOOK_EVERY) return false;
    this.fresh = 0;
    const again = repeatedIn(this.tail);
    if (again === undefined) return false;
    this.isAskedFor = asksFor(asked, again);
    return !this.isAskedFor;
  }
}

/** The text that fills the end of `tail` over and over. */
function repeatedIn(tail: string): string | undefined {
  for (const { letters, times } of REPEATED) {
    if (tail.length < letters) return undefined;
    const end = tail.slice(-letters);
    const period = shortestPeriod(end);
    // Zeros of a table or a line of dashes can fill the shorter one.
    const isPlain = !/\p{L}/u.test(end.slice(-period));
    if (period * times <= letters && !(isPlain && letters === REPEATED[0].letters))
      return end.slice(-period);
  }
  return undefined;
}

/**
 * `text` of an answer that was stopped, with what it said over and over only once. So it stands in the conversation: a small model that
 * reads two hundred equal lines goes on with them.
 */
export function saidOnce(text: string): string {
  const again = repeatedIn(text.slice(-REPEATED[1].letters))?.length;
  if (again === undefined) return text;
  let from = text.length - again;
  while (from > 0 && text[from - 1] === text[from - 1 + again]) from -= 1;
  // What stands in front of the first time can end like it: up to the end of its line, then.
  const line = text.indexOf("\n", from + again - 1);
  return `${text.slice(0, line < 0 ? from + again : line).trimEnd()}\n[the same again and again]`;
}

/** The least number of letters after which `text` says the same again, its length when it does not. */
function shortestPeriod(text: string): number {
  const border = new Uint16Array(text.length);
  for (let at = 1, length = 0; at < text.length; at += 1) {
    while (length > 0 && text[at] !== text[length]) length = border[length - 1]!;
    if (text[at] === text[length]) length += 1;
    border[at] = length;
  }
  return text.length - border[text.length - 1]!;
}

/** Whether the person's words hold `again`, wherever in it the repeated text was cut: "write this line a hundred times". */
function asksFor(asked: string, again: string): boolean {
  const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const [one, all] = [plain(again), plain(asked)];
  if (one.length < 4) return false;
  for (let at = 0; at < one.length; at += 1)
    if (all.includes(one.slice(at) + one.slice(0, at))) return true;
  return false;
}

interface Watch {
  /** Whether the model runs on the server that was asked; undefined while nobody can tell. */
  readonly isLocal: () => Promise<boolean | undefined>;
  readonly mayCut: () => boolean;
  readonly onCut: () => void;
}

/** The lines of `from` through `answer`, up to its end. */
function withEnd(
  from: ReadableStream<Uint8Array>,
  answer: Answer,
  { isLocal, mayCut, onCut }: Watch,
): ReadableStream<Uint8Array> {
  const reader = from.getReader();
  const [decoder, encoder] = [new TextDecoder(), new TextEncoder()];
  let reading: ReturnType<typeof reader.read> | undefined;
  let rest = "";
  let isWatched = true;
  let failure: Error | undefined;
  const leave = (): void => void reader.cancel().catch(() => undefined); // the server stops writing
  /** Asked only when the answer is about to be ended here. */
  const isToEnd = async (): Promise<boolean> => {
    const local = await isLocal();
    if (local === false) isWatched = false;
    return local === true;
  };
  return new ReadableStream<Uint8Array>({
    async pull(out) {
      for (;;) {
        // What came before it has been read by now: an error throws away what still waits.
        if (failure !== undefined) return out.error(failure);
        reading ??= reader.read();
        const isCutHere = isWatched && answer.hasWholeCalls() && mayCut();
        const next = await (isCutHere ? unlessSilent(reading, answer) : reading);
        if (next === undefined) {
          if (await isToEnd()) {
            onCut();
            out.enqueue(encoder.encode(answer.end()));
            out.close();
            return leave();
          }
          answer.newsAt = Date.now(); // looked at again after the same time
          continue;
        }
        reading = undefined;
        const lines = (rest + decoder.decode(next.value, { stream: !next.done })).split("\n");
        rest = next.done ? "" : lines.pop()!;
        let said = "";
        for (const [nth, line] of lines.entries()) {
          said += isWatched ? answer.take(line) : line;
          if (!next.done || nth < lines.length - 1) said += "\n";
          if (answer.stop === undefined) continue;
          if (await isToEnd()) failure = answer.stop;
          answer.stop = undefined;
          if (failure !== undefined) break; // nothing behind this line goes on to Omega
        }
        if (failure !== undefined) leave();
        if (said !== "") out.enqueue(encoder.encode(said));
        else if (failure !== undefined) return out.error(failure);
        if (failure !== undefined) return;
        if (next.done) return out.close();
        if (said !== "") return;
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/** What is read next, or undefined when nothing new has come for so long ({@link Answer.silence}). */
async function unlessSilent<Read>(
  reading: Promise<Read>,
  answer: Answer,
): Promise<Read | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const left = Math.max(0, answer.silence() - (Date.now() - answer.newsAt));
  const silent = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), left);
  });
  try {
    return await Promise.race([reading, silent]);
  } finally {
    clearTimeout(timer);
  }
}
