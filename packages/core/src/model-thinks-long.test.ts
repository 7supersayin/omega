/** A model that thinks for minutes and sends nothing meanwhile: its answer is waited for, and the request goes out once. All of it on hosted addresses. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicMessagesProvider,
  ChatCompletionsCompatibleProvider,
  ProviderRegistry,
  StructuredResponsesProvider,
} from "./models.js";
import { createRetryingModelProvider } from "./model-retry.js";
import {
  MODEL_FIRST_BYTE_TIMEOUT_ENV,
  MODEL_STREAM_IDLE_TIMEOUT_ENV,
  MODEL_TOTAL_TIMEOUT_ENV,
} from "./model-stream-stall.js";
import { OmegaRuntime } from "./runtime.js";
import { InMemoryTraceSink } from "./tracing.js";
import type { AgentSpec, ModelProvider } from "./types.js";

const KEYS = [MODEL_FIRST_BYTE_TIMEOUT_ENV, MODEL_STREAM_IDLE_TIMEOUT_ENV, MODEL_TOTAL_TIMEOUT_ENV];
beforeEach(() => {
  for (const key of KEYS) vi.stubEnv(key, "");
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const realTimeout = globalThis.setTimeout;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
type Step = readonly [waits: number, text: string];
const data = (event: object): string =>
  `event: ${(event as { type?: string }).type ?? "message"}\ndata: ${JSON.stringify(event)}\n\n`;

/** A service whose answers come in these steps; without steps it never sends anything. */
function service(steps: readonly Step[] | undefined, headersAfter = 0) {
  let sent = 0;
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    sent += 1;
    const signal = init?.signal;
    const over = new Promise<never>((_resolve, reject) => {
      const end = (): void => reject(signal?.reason ?? new DOMException("aborted", "AbortError"));
      if (signal?.aborted === true) end();
      else signal?.addEventListener("abort", end, { once: true });
    });
    over.catch(() => undefined);
    const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    if (headersAfter > 0) await Promise.race([after(headersAfter), over]);
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          if (steps === undefined) await over;
          for (const [waits, text] of steps ?? []) {
            await Promise.race([after(waits), over]);
            controller.enqueue(encoder.encode(text));
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch, sent: () => sent };
}

const chunk = (content: string, finish: string | null = null): string =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: finish }] })}\n\n`;
const CHAT = [chunk("It is slow."), chunk("", "stop"), "data: [DONE]\n\n"].join("");
const response = { id: "r", object: "response", status: "in_progress", model: "m", output: [] };
const message = {
  type: "message",
  id: "o",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "It is slow.", annotations: [] }],
};
const CREATED = data({ type: "response.created", response });
const RESPONSES = [
  data({
    type: "response.output_text.delta",
    output_index: 0,
    content_index: 0,
    item_id: "o",
    delta: "It is slow.",
  }),
  data({
    type: "response.completed",
    response: {
      ...response,
      status: "completed",
      output: [message],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  }),
].join("");
const THINKS = [
  data({
    type: "message_start",
    message: {
      id: "m",
      type: "message",
      role: "assistant",
      model: "m",
      content: [],
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  }),
  data({
    type: "content_block_start",
    index: 0,
    content_block: { type: "thinking", thinking: "", signature: "" },
  }),
].join("");
const ANTHROPIC = [
  data({
    type: "content_block_delta",
    index: 0,
    delta: { type: "signature_delta", signature: "c2ln" },
  }),
  data({ type: "content_block_stop", index: 0 }),
  data({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
  data({
    type: "content_block_delta",
    index: 1,
    delta: { type: "text_delta", text: "It is slow." },
  }),
  data({ type: "content_block_stop", index: 1 }),
  data({
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 5 },
  }),
  data({ type: "message_stop" }),
].join("");

/** The limits of Omega's own clients: ten minutes for a whole call. */
const LIMITS = { totalTimeoutMs: 10 * MINUTE };
const openai = (fetch: typeof globalThis.fetch, more: object = LIMITS): ModelProvider =>
  new ChatCompletionsCompatibleProvider({
    id: "hosted",
    model: "m",
    baseUrl: "https://models.example.com/v1",
    apiKey: "k",
    fetch,
    ...more,
  });
const responses = (fetch: typeof globalThis.fetch): ModelProvider =>
  new StructuredResponsesProvider({
    id: "hosted",
    model: "m",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "k",
    fetch,
    ...LIMITS,
  } as never);
const anthropic = (fetch: typeof globalThis.fetch): ModelProvider =>
  new AnthropicMessagesProvider({
    id: "hosted",
    model: "m",
    baseUrl: "https://api.anthropic.com",
    token: () => "k",
    fetch,
    ...LIMITS,
  } as never);

const agent: AgentSpec = {
  id: "agent",
  name: "Agent",
  model: "hosted",
  instructions: "Answer.",
  tools: [],
  sandbox: { mode: "none" },
};
/** One run of an agent with this provider, read as a stream, as the chat and the helpers of a team do it. */
async function ask(
  provider: ModelProvider,
  signal?: AbortSignal,
): Promise<{ readonly text?: string; readonly error?: unknown; readonly took: number }> {
  const providers = new ProviderRegistry().register(createRetryingModelProvider(provider));
  const runtime = new OmegaRuntime({
    providers,
    streaming: "required",
    trace: new InMemoryTraceSink(),
  });
  const began = Date.now();
  try {
    const output = await runtime.run(
      agent,
      { input: "why is the cart slow?", ...(signal === undefined ? {} : { signal }) },
      { onModelStreamEvent: () => undefined },
    );
    return { text: String(output.content), took: Date.now() - began };
  } catch (error) {
    return { error, took: Date.now() - began };
  }
}
async function within<T>(work: Promise<T>, ms: number): Promise<T | "still waits"> {
  let result: T | undefined;
  void work.then((value) => (result = value));
  // What the run does itself, such as loading a module, takes real time and none of the clock.
  const turn = (): Promise<void> => new Promise((resolve) => void realTimeout(resolve, 1));
  for (let real = 0; real < 150; real += 1) await turn();
  for (let passed = 0; passed < ms && result === undefined; passed += 5 * SECOND) {
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    await turn();
  }
  return result ?? "still waits";
}

describe("a model that thinks for longer than a minute", () => {
  it.each([
    ["no headers for 150 s", () => service([[0, CHAT]], 150 * SECOND), openai],
    ["headers, then no byte for 150 s", () => service([[150 * SECOND, CHAT]]), openai],
    ["no byte for 8 minutes", () => service([[8 * MINUTE, CHAT]]), openai],
    [
      "no byte for 150 s, the way of OpenAI",
      () => service([[150 * SECOND, CREATED + RESPONSES]]),
      responses,
    ],
    [
      "it has begun, then nothing for 8 minutes",
      () =>
        service([
          [SECOND, CREATED],
          [8 * MINUTE, RESPONSES],
        ]),
      responses,
    ],
    [
      "it says that it thinks, then nothing for 8 minutes",
      () =>
        service([
          [SECOND, THINKS],
          [8 * MINUTE, ANTHROPIC],
        ]),
      anthropic,
    ],
  ] as const)(
    "%s: the answer comes, and the request went out once",
    async (_name, make, provider) => {
      const { fetch, sent } = make();
      const done = await within(ask(provider(fetch)), 25 * MINUTE);
      expect(done).toMatchObject({ text: "It is slow." });
      expect(sent()).toBe(1);
    },
  );

  it("twelve agents at once: none is lost", async () => {
    const { fetch, sent } = service([[150 * SECOND, CHAT]]);
    const all = await within(
      Promise.all(Array.from({ length: 12 }, () => ask(openai(fetch)))),
      25 * MINUTE,
    );
    expect(all).toHaveLength(12);
    for (const one of all as readonly object[]) expect(one).toMatchObject({ text: "It is slow." });
    expect(sent()).toBe(12);
  });

  it("an answer that is not streamed is waited for too", async () => {
    const { fetch, sent } = service(
      [
        [
          0,
          JSON.stringify({
            id: "c",
            object: "chat.completion",
            model: "m",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "It is slow." },
                finish_reason: "stop",
              },
            ],
          }),
        ],
      ],
      8 * MINUTE,
    );
    const done = await within(
      openai(fetch)
        .generate({ messages: [{ role: "user", content: "hi" }] })
        .then(({ content }) => ({ content })),
      25 * MINUTE,
    );
    expect(done).toEqual({ content: "It is slow." });
    expect(sent()).toBe(1);
  });
});

describe("a service that is really dead", () => {
  it("is asked twice, 9 minutes each, and then the call ends", async () => {
    const { fetch, sent } = service(undefined);
    const done = await within(ask(openai(fetch)), 30 * MINUTE);
    expect(done).toMatchObject({
      error: { code: "MODEL_STREAM_STALLED", phase: "first-byte", afterMs: 9 * MINUTE },
    });
    expect((done as { took: number }).took).toBeGreaterThanOrEqual(18 * MINUTE);
    expect((done as { took: number }).took).toBeLessThan(19 * MINUTE);
    expect(sent()).toBe(2);
  });

  it("in the middle of its answer it is still noticed after 3 minutes", async () => {
    const { fetch, sent } = service([
      [SECOND, chunk("It is")],
      [60 * MINUTE, CHAT],
    ]);
    const done = await within(ask(openai(fetch)), 30 * MINUTE);
    expect(done).toMatchObject({ error: { phase: "idle", afterMs: 3 * MINUTE } });
    expect(sent()).toBe(2);
  });

  it("a person stops it at once, and a limit that somebody set stays", async () => {
    const stop = new AbortController();
    const asked = ask(openai(service(undefined).fetch), stop.signal);
    expect(await within(asked, 20 * SECOND)).toBe("still waits");
    stop.abort();
    expect(((await within(asked, MINUTE)) as { took: number }).took).toBeLessThan(21 * SECOND);
    const short = await within(
      ask(openai(service(undefined).fetch, { ...LIMITS, firstByteTimeoutMs: 20 * SECOND })),
      5 * MINUTE,
    );
    expect(short).toMatchObject({ error: { phase: "first-byte", afterMs: 20 * SECOND } });
    const idle = await within(
      ask(openai(service(undefined).fetch, { ...LIMITS, timeoutMs: 30 * SECOND })),
      5 * MINUTE,
    );
    expect((idle as { took: number }).took).toBeLessThan(4 * MINUTE);
    vi.stubEnv(MODEL_STREAM_IDLE_TIMEOUT_ENV, "40000");
    const set = await within(
      ask(
        responses(
          service([
            [SECOND, CREATED],
            [20 * MINUTE, RESPONSES],
          ]).fetch,
        ),
      ),
      5 * MINUTE,
    );
    expect(set).toMatchObject({ error: { phase: "idle", afterMs: 40 * SECOND } });
  });
});
