import type { ModelProvider, ModelStreamEvent } from "@omega/core";

/**
 * How long a piece of an answer may wait for the next ones, in milliseconds. A fast model sends hundreds of pieces a second,
 * and each goes through every layer of the chat: retries, checks, the trace, the search for keys. The screen shows no more
 * than some ten pictures a second of them.
 */
export const GATHER_MS = 24;

/** The same for a piece that ends a line: the screen shows an answer line by line, so that one is waited for. */
const LINE_MS = 8;

/** Of a frame, what only numbers it or pads it: it differs in each one. */
const NUMBERING: ReadonlySet<string> = new Set(["sequence_number", "obfuscation"]);

/** Where the text stands in a frame of Chat Completions, of Anthropic Messages and of the Responses API: words, thoughts, what a tool is called with. */
const TEXT_PLACES: readonly (readonly string[])[] = [
  ["choices", "0", "delta", "content"],
  ["choices", "0", "delta", "reasoning_content"],
  ["choices", "0", "delta", "reasoning"],
  ["choices", "0", "delta", "tool_calls", "0", "function", "arguments"],
  ["delta", "text"],
  ["delta", "thinking"],
  ["delta", "partial_json"],
  ["delta"],
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function valueAt(value: unknown, place: readonly string[]): unknown {
  let at = value;
  for (const key of place) {
    if (!isRecord(at) || !Object.hasOwn(at, key)) return undefined;
    at = at[key];
  }
  return at;
}

/** Whether two values are the same, but for what stands at `place` and the numbering of the frame itself. */
function isSameBut(
  a: unknown,
  b: unknown,
  place: readonly string[] | undefined,
  isFrame = false,
): boolean {
  if (place?.length === 0 || a === b) return true;
  if (!isRecord(a) || !isRecord(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      ((isFrame && NUMBERING.has(key)) ||
        isSameBut(a[key], b[key], place?.[0] === key ? place.slice(1) : undefined)),
  );
}

function withValueAt(value: unknown, place: readonly string[], text: string): unknown {
  const [key, ...rest] = place;
  if (key === undefined) return text;
  const copy = Array.isArray(value) ? [...(value as unknown[])] : { ...(value as object) };
  (copy as Record<string, unknown>)[key] = withValueAt(
    (value as Record<string, unknown>)[key],
    rest,
    text,
  );
  return copy;
}

/** The one frame that the provider would have sent for the text of both, or undefined when they differ in more than text. */
export function joinedFrame(a: unknown, b: unknown): unknown {
  for (const place of TEXT_PLACES) {
    const first = valueAt(a, place);
    const second = valueAt(b, place);
    if (typeof first !== "string" || typeof second !== "string") continue;
    return isSameBut(a, b, place, true) ? withValueAt(b, place, first + second) : undefined;
  }
  return undefined;
}

/** Where an event holds its text. */
const EVENT_TEXT: Readonly<Record<string, readonly string[]>> = {
  "model.stream.delta": ["content"],
  "model.stream.reasoning": ["content"],
  "model.stream.tool_call_delta": ["toolCallDelta", "argumentsDelta"],
};

/** One event for two, or undefined when they differ in more than text. */
function joinedEvent(a: ModelStreamEvent, b: ModelStreamEvent): ModelStreamEvent | undefined {
  const place = a.kind === b.kind ? EVENT_TEXT[a.kind] : undefined;
  if (place === undefined) return undefined;
  const [first, second] = [valueAt(a, place), valueAt(b, place)];
  if (typeof first !== "string" || typeof second !== "string" || !isSameBut(a, b, place))
    return undefined;
  return withValueAt(b, place, first + second) as ModelStreamEvent;
}

/** What a copy of an event would lose. */
const hasMore = (event: ModelStreamEvent): boolean =>
  Object.getOwnPropertySymbols(event).length > 0;

/** What waits: the frames of the provider as one, and the text in them. */
class Handful {
  private frame: ModelStreamEvent | undefined;
  private word: ModelStreamEvent | undefined;

  get isEmpty(): boolean {
    return this.frame === undefined && this.word === undefined;
  }

  get hasWord(): boolean {
    return this.word !== undefined;
  }

  /** Whether a line of the answer ends in it. */
  get hasLine(): boolean {
    return this.word?.kind === "model.stream.delta" && String(this.word.content).includes("\n");
  }

  /** False when `event` cannot go with what waits: then that goes first. */
  add(event: ModelStreamEvent): boolean {
    if (hasMore(event)) return false;
    if (event.kind === "model.stream.raw") {
      if (this.isEmpty) {
        this.frame = event;
        return true;
      }
      const raw = this.frame === undefined ? undefined : joinedFrame(this.frame.raw, event.raw);
      if (raw === undefined || !isSameBut(this.frame, event, ["raw"])) return false;
      this.frame = { ...event, raw } as ModelStreamEvent;
      return true;
    }
    if (EVENT_TEXT[event.kind] === undefined) return false;
    const word = this.word === undefined ? event : joinedEvent(this.word, event);
    if (word === undefined) return false;
    this.word = word;
    return true;
  }

  take(): readonly ModelStreamEvent[] {
    const all = [this.frame, this.word].filter((event) => event !== undefined);
    this.frame = undefined;
    this.word = undefined;
    return all;
  }
}

/**
 * The events of an answer, with pieces of text that come within `waitMs` of each other as one: what a provider sends when it
 * writes larger pieces. The first piece, and each one after a pause, comes at once. Nothing is left out, the order stays, and
 * anything else than text takes what waits along before it.
 */
export async function* gathered(
  events: AsyncIterable<ModelStreamEvent>,
  waitMs = GATHER_MS,
): AsyncGenerator<ModelStreamEvent> {
  const source = events[Symbol.asyncIterator]();
  const waiting = new Handful();
  let came:
    | { readonly result?: IteratorResult<ModelStreamEvent>; readonly error?: unknown }
    | undefined;
  let wake: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isOver = false;
  let wentAt = Number.NEGATIVE_INFINITY;
  const ask = (): void => {
    came = undefined;
    source.next().then(
      (result) => {
        came = { result };
        wake?.();
      },
      (error: unknown) => {
        came = { error };
        wake?.();
      },
    );
  };
  const dueAt = (): number => wentAt + (waiting.hasLine ? Math.min(LINE_MS, waitMs) : waitMs);
  const isDue = (): boolean => performance.now() >= dueAt();
  const go = (): readonly ModelStreamEvent[] => {
    clearTimeout(timer);
    timer = undefined;
    wentAt = performance.now();
    return waiting.take();
  };
  try {
    ask();
    for (;;) {
      if (came === undefined) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          if (waiting.isEmpty) return;
          if (waiting.hasLine) clearTimeout(timer);
          if (waiting.hasLine || timer === undefined)
            timer = setTimeout(
              () => {
                timer = undefined;
                wake?.();
              },
              Math.max(1, dueAt() - performance.now()),
            );
        });
        wake = undefined;
      }
      // Read anew: it is set while this waits.
      const now = came as
        | { readonly result?: IteratorResult<ModelStreamEvent>; readonly error?: unknown }
        | undefined;
      if (now === undefined) {
        if (!waiting.isEmpty && isDue()) yield* go();
        continue;
      }
      if (now.result === undefined || now.result.done === true) {
        isOver = true;
        yield* go();
        if (now.result === undefined) throw now.error;
        return;
      }
      const event = now.result.value;
      if (!waiting.add(event)) {
        yield* go();
        if (!waiting.add(event)) yield event;
      }
      ask();
      if (waiting.hasWord && isDue()) yield* go();
    }
  } finally {
    clearTimeout(timer);
    wake = undefined;
    // Not awaited while an event is asked for: the source answers that first, and it may take as long as the model does.
    if (!isOver) void source.return?.().catch(() => undefined);
  }
}

/** `provider`, whose methods the caller may replace, with the text of its answers in handfuls. */
export function gatherPieces(provider: ModelProvider): ModelProvider {
  const { stream } = provider;
  if (stream !== undefined) provider.stream = (request) => gathered(stream.call(provider, request));
  return provider;
}
