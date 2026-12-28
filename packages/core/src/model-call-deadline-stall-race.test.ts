import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRetryingModelProvider } from "./model-retry.js";
import { ChatCompletionsCompatibleProvider } from "./models.js";
import { isModelStreamStalledError } from "./model-stream-stall.js";

const KEYS = [
  "OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS",
  "OMEGA_MODEL_STREAM_IDLE_TIMEOUT_MS",
  "OMEGA_MODEL_TOTAL_TIMEOUT_MS",
];
const S = 1_000;
const M = 60 * S;

const sseChunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const THOUGHT = sseChunk({ role: "assistant", reasoning_content: "thinking " });
const TEXT = sseChunk({ role: "assistant", content: "final answer" });
const END = sseChunk({}, "stop") + "data: [DONE]\n\n";

function scriptedFetch(plans: ReadonlyArray<"dead" | ReadonlyArray<readonly [number, string]>>) {
  let calls = 0;
  const fetchImpl: typeof globalThis.fetch = async (_input, init) => {
    const plan = plans[Math.min(calls, plans.length - 1)]!;
    calls += 1;
    const signal = init?.signal;
    const aborted = new Promise<never>((_resolve, reject) => {
      const done = () => reject(signal?.reason ?? new DOMException("aborted", "AbortError"));
      if (signal?.aborted) done();
      else signal?.addEventListener("abort", done, { once: true });
    });
    aborted.catch(() => undefined);
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const after = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          timers.delete(t);
          resolve();
        }, ms);
        timers.add(t);
      });
    signal?.addEventListener(
      "abort",
      () => {
        for (const t of timers) clearTimeout(t);
      },
      { once: true },
    );
    let closed = false;
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            if (plan === "dead") {
              await aborted;
            } else {
              for (const [waitMs, payload] of plan) {
                await Promise.race([after(waitMs), aborted]);
                if (closed) return;
                controller.enqueue(new TextEncoder().encode(payload));
              }
            }
            controller.close();
          } catch (error) {
            if (!closed) controller.error(error);
          }
        },
        cancel() {
          closed = true;
          for (const t of timers) clearTimeout(t);
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  };
  return { fetch: fetchImpl, calls: () => calls };
}

describe("model-call-deadline stall guard race (N1), firstByte=0 (N2), and Esc abort (N5)", () => {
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

  it("N1: stall guard deterministically beats unset default idle timeout after opening thought, triggering ModelStreamStalledError instead of TimeoutError", async () => {
    // Bare provider (single attempt): when firstByteTimeoutMs equals default timeoutMs (300s), idleTimer was
    // scheduled at t=1s for 301s while stallTimer rescheduled at t=181s for 301s — idleTimer fired FIRST with
    // TimeoutError instead of ModelStreamStalledError! Same race occurs at 540s under real timer jitter.
    const single = scriptedFetch([
      [
        [S, THOUGHT],
        [20 * M, END],
      ],
    ]);
    const bare = new ChatCompletionsCompatibleProvider({
      id: "hosted-n1-bare",
      model: "m",
      baseUrl: "https://models.example.com/v1",
      apiKey: "k",
      fetch: single.fetch,
      firstByteTimeoutMs: 300 * S,
      totalTimeoutMs: 15 * M,
    } as never);
    let singleErr: unknown;
    const singleRun = (async () => {
      for await (const _event of bare.stream!({
        messages: [{ role: "user", content: "hi" }],
      } as never)) {
        // drain
      }
    })().catch((e) => {
      singleErr = e;
    });
    await vi.advanceTimersByTimeAsync(310 * S);
    await singleRun;
    expect(isModelStreamStalledError(singleErr)).toBe(true);

    // Retrying provider: emits model.stream.retracted (proving stall retry ran, not a TimeoutError fallback) and recovers!
    const { fetch, calls } = scriptedFetch([
      [
        [S, THOUGHT],
        [20 * M, END],
      ],
      [
        [S, TEXT],
        [S, END],
      ],
    ]);
    const provider = createRetryingModelProvider(
      new ChatCompletionsCompatibleProvider({
        id: "hosted-n1",
        model: "m",
        baseUrl: "https://models.example.com/v1",
        apiKey: "k",
        fetch,
        firstByteTimeoutMs: 300 * S,
        totalTimeoutMs: 15 * M,
      } as never),
      { sleep: async () => undefined },
    );
    let text = "";
    let sawRetracted = false;
    let err: unknown;
    const run = (async () => {
      for await (const event of provider.stream!({
        messages: [{ role: "user", content: "hi" }],
      } as never)) {
        if (event.kind === "model.stream.retracted") {
          sawRetracted = true;
          text = "";
        }
        if (event.kind === "model.stream.delta")
          text += String((event as { content?: string }).content ?? "");
      }
    })().catch((e) => {
      err = e;
    });
    await vi.advanceTimersByTimeAsync(310 * S);
    await run;
    expect(err).toBeUndefined();
    expect(sawRetracted).toBe(true);
    expect(calls()).toBe(2);
    expect(text).toBe("final answer");

    // Also verify default 540s hosted stall after opening thought fails with ModelStreamStalledError (never TimeoutError) after 2 tries
    const dead = scriptedFetch([
      [
        [S, THOUGHT],
        [30 * M, END],
      ],
    ]);
    const hosted = createRetryingModelProvider(
      new ChatCompletionsCompatibleProvider({
        id: "hosted-n1-540",
        model: "m",
        baseUrl: "https://models.example.com/v1",
        apiKey: "k",
        fetch: dead.fetch,
        totalTimeoutMs: 25 * M,
      } as never),
      { sleep: async () => undefined },
    );
    let deadErr: unknown;
    const deadRun = (async () => {
      for await (const _event of hosted.stream!({
        messages: [{ role: "user", content: "hi" }],
      } as never)) {
        // drain
      }
    })().catch((e) => {
      deadErr = e;
    });
    await vi.advanceTimersByTimeAsync(20 * M);
    await deadRun;
    expect(isModelStreamStalledError(deadErr)).toBe(true);
    expect(dead.calls()).toBe(2);
  });

  it("N2: OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS=0 disables the pre-answer cutoff instead of falling back to the 300s default idle timeout", async () => {
    vi.stubEnv("OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS", "0");
    const { fetch, calls } = scriptedFetch([
      [
        [10 * M, TEXT],
        [S, END],
      ],
    ]);
    const provider = createRetryingModelProvider(
      new ChatCompletionsCompatibleProvider({
        id: "hosted-n2",
        model: "m",
        baseUrl: "https://models.example.com/v1",
        apiKey: "k",
        fetch,
        totalTimeoutMs: 15 * M,
      } as never),
      { sleep: async () => undefined },
    );
    let text = "";
    let err: unknown;
    const run = (async () => {
      for await (const event of provider.stream!({
        messages: [{ role: "user", content: "hi" }],
      } as never)) {
        if (event.kind === "model.stream.delta")
          text += String((event as { content?: string }).content ?? "");
      }
    })().catch((e) => {
      err = e;
    });
    await vi.advanceTimersByTimeAsync(11 * M);
    await run;
    expect(err).toBeUndefined();
    expect(calls()).toBe(1);
    expect(text).toBe("final answer");

    // Also with opening thought then 7m silence when firstByteTimeoutMs: 0
    vi.stubEnv("OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS", "");
    const thoughtSlow = scriptedFetch([
      [
        [S, THOUGHT],
        [7 * M, TEXT],
        [S, END],
      ],
    ]);
    const provider2 = createRetryingModelProvider(
      new ChatCompletionsCompatibleProvider({
        id: "hosted-n2-thought",
        model: "m",
        baseUrl: "https://models.example.com/v1",
        apiKey: "k",
        fetch: thoughtSlow.fetch,
        firstByteTimeoutMs: 0,
        totalTimeoutMs: 15 * M,
      } as never),
      { sleep: async () => undefined },
    );
    let text2 = "";
    let err2: unknown;
    const run2 = (async () => {
      for await (const event of provider2.stream!({
        messages: [{ role: "user", content: "hi" }],
      } as never)) {
        if (event.kind === "model.stream.delta")
          text2 += String((event as { content?: string }).content ?? "");
      }
    })().catch((e) => {
      err2 = e;
    });
    await vi.advanceTimersByTimeAsync(8 * M);
    await run2;
    expect(err2).toBeUndefined();
    expect(thoughtSlow.calls()).toBe(1);
    expect(text2).toBe("final answer");
  });

  it("N5: Esc/abort during try 1 and during try 2 of a silent hosted model stops immediately with zero extra requests and zero leaked timers", async () => {
    for (const [label, stopAtMs, expectedCalls] of [
      ["try 1 at 30s", 30 * S, 1],
      ["try 2 at 11m (after 540s stall + retry)", 540 * S + 120 * S, 2],
    ] as const) {
      const { fetch, calls } = scriptedFetch(["dead"]);
      const provider = createRetryingModelProvider(
        new ChatCompletionsCompatibleProvider({
          id: "hosted-n5",
          model: "m",
          baseUrl: "https://models.example.com/v1",
          apiKey: "k",
          fetch,
          totalTimeoutMs: 20 * M,
        } as never),
        { sleep: async () => undefined },
      );
      const ac = new AbortController();
      let err: unknown;
      let finished = false;
      const run = (async () => {
        for await (const _event of provider.stream!({
          messages: [{ role: "user", content: "hi" }],
          signal: ac.signal,
        } as never)) {
          // drain
        }
      })()
        .catch((e) => {
          err = e;
        })
        .finally(() => {
          finished = true;
        });
      await vi.advanceTimersByTimeAsync(stopAtMs);
      expect(finished, label).toBe(false);
      ac.abort(new DOMException("stopped by Esc", "AbortError"));
      await vi.advanceTimersByTimeAsync(S);
      await run;
      expect(finished, label).toBe(true);
      expect((err as Error | undefined)?.name, label).toBe("AbortError");
      expect(calls(), label).toBe(expectedCalls);
      expect(vi.getTimerCount(), label).toBe(0);
    }
  });
});
