import { describe, expect, it, vi } from "vitest";
import {
  createProviderFromModel,
  createRetryingModelProvider,
  isOneKeyFailoverForbidden,
  MODEL_PROVIDER_OPERATION_DEADLINE_ERROR_CODE,
  MODEL_STREAM_STALLED_ERROR_CODE,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import {
  DEFAULT_INITIAL_NETWORK_RECONNECT_MAX_ATTEMPTS,
  NETWORK_RECONNECT_DELAYS_MS,
  formatNetworkReconnectStatus,
  formatSleepRecoveryNotice,
  hasLoopbackProviderTarget,
  isLoopbackTarget,
  isNetworkDisconnectError,
  isNetworkReconnectProbe,
  networkReconnectDelayMs,
  withNetworkReconnect,
} from "./network-reconnect.js";

function makeRequest(signal?: AbortSignal, agentId = "omega-chat"): ModelRequest {
  return {
    agent: { id: agentId, model: "claude-opus-4-6" } as ModelRequest["agent"],
    messages: [{ role: "user", content: "continue" }],
    tools: [],
    modalities: ["text"],
    ...(signal !== undefined ? { signal } : {}),
  };
}

function networkDrop(code = "ENETUNREACH", host = "api.anthropic.com"): Error {
  return Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error(`network error ${code} ${host}`), { code, hostname: host }),
  });
}

describe("network-reconnect", () => {
  it("uses the exact exponential backoff curve: 1s, 2s, 4s, 8s, 15s, then 30s", () => {
    expect(NETWORK_RECONNECT_DELAYS_MS).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 30_000]);
    expect([1, 2, 3, 4, 5, 6, 7, 10].map(networkReconnectDelayMs)).toEqual([
      1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000, 30_000,
    ]);
  });

  it("classifies strictly by verified network error codes and vetoes loose fetch failed, TLS, read timeouts, ECONNREFUSED, and loopback hosts", () => {
    // Verified allowlisted network-loss codes
    for (const code of [
      "ECONNRESET",
      "ETIMEDOUT",
      "ENETUNREACH",
      "ENETDOWN",
      "EHOSTUNREACH",
      "EHOSTDOWN",
      "EAI_AGAIN",
      "ENOTFOUND",
      "UND_ERR_CONNECT_TIMEOUT",
      "EPIPE",
    ]) {
      expect(isNetworkDisconnectError(networkDrop(code)), code).toBe(true);
    }

    // Loose TypeError("fetch failed") without a verified network error code must NOT match
    expect(isNetworkDisconnectError(new TypeError("fetch failed"))).toBe(false);

    // TLS / certificate failures wrapped in TypeError("fetch failed") must be vetoed
    for (const code of [
      "CERT_HAS_EXPIRED",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
      "SELF_SIGNED_CERT_IN_CHAIN",
      "ERR_TLS_CERT_ALTNAME_INVALID",
      "ERR_SSL_WRONG_VERSION_NUMBER",
      "HOSTNAME_MISMATCH",
    ]) {
      expect(
        isNetworkDisconnectError(
          Object.assign(new TypeError("fetch failed"), {
            cause: Object.assign(new Error("TLS failure"), { code }),
          }),
        ),
        code,
      ).toBe(false);
    }
    expect(
      isNetworkDisconnectError(
        Object.assign(new TypeError("fetch failed"), {
          cause: Object.assign(new Error("self-signed certificate in certificate chain"), {
            code: "ECONNRESET",
          }),
        }),
      ),
    ).toBe(false);

    // Header/body read timeouts (request may already have been billed) must be vetoed
    for (const code of [
      "UND_ERR_HEADERS_TIMEOUT",
      "UND_ERR_BODY_TIMEOUT",
      "UND_ERR_RESPONSE_STATUS_CODE",
      "TIMEOUT_ERR",
    ]) {
      expect(
        isNetworkDisconnectError(
          Object.assign(new TypeError("fetch failed"), {
            cause: Object.assign(new Error("read timeout"), { code }),
          }),
        ),
        code,
      ).toBe(false);
    }

    // ECONNREFUSED and loopback hosts must be excluded from infinite reconnect
    expect(isNetworkDisconnectError(networkDrop("ECONNREFUSED", "api.anthropic.com"))).toBe(false);
    expect(
      isNetworkDisconnectError(
        Object.assign(new TypeError("fetch failed"), {
          cause: Object.assign(new Error("connect ECONNRESET 127.0.0.1:11434"), {
            code: "ECONNRESET",
            address: "127.0.0.1",
          }),
        }),
      ),
    ).toBe(false);
    expect(isNetworkDisconnectError(networkDrop("ECONNRESET", "localhost"))).toBe(false);
    expect(isNetworkDisconnectError(networkDrop("ECONNRESET", "::1"))).toBe(false);
    expect(isNetworkDisconnectError(networkDrop("ENOTFOUND", "127.0.0.1"))).toBe(false);
    expect(isLoopbackTarget("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isLoopbackTarget("http://[::1]:8080/v1")).toBe(true);
    expect(isLoopbackTarget("http://localhost:11434")).toBe(true);
    expect(isLoopbackTarget("https://api.anthropic.com/v1")).toBe(false);
    expect(isLoopbackTarget("https://203.0.113.127/v1")).toBe(false);
    expect(
      hasLoopbackProviderTarget(
        {
          id: "local",
          supports: ["text"],
          async generate() {
            return { content: "" };
          },
        },
        { OMEGA_BASE_URL: "http://127.0.0.1:11434/v1" },
      ),
    ).toBe(true);

    // HTTP status, auth, rate limit, abort, timeout, stall, replaySafe:false, dispatched:true
    expect(
      isNetworkDisconnectError(Object.assign(new Error("Unauthorized"), { status: 401 })),
    ).toBe(false);
    expect(
      isNetworkDisconnectError(Object.assign(new Error("Rate limited"), { status: 429 })),
    ).toBe(false);
    expect(
      isNetworkDisconnectError(Object.assign(new Error("Service unavailable"), { status: 503 })),
    ).toBe(false);
    expect(
      isNetworkDisconnectError(Object.assign(new Error("aborted"), { name: "AbortError" })),
    ).toBe(false);
    expect(
      isNetworkDisconnectError(Object.assign(new Error("timed out"), { name: "TimeoutError" })),
    ).toBe(false);
    expect(
      isNetworkDisconnectError(
        Object.assign(new Error("stalled"), { code: MODEL_STREAM_STALLED_ERROR_CODE }),
      ),
    ).toBe(false);
    expect(
      isNetworkDisconnectError(
        Object.assign(new Error("deadline"), {
          code: MODEL_PROVIDER_OPERATION_DEADLINE_ERROR_CODE,
        }),
      ),
    ).toBe(false);
    expect(isNetworkDisconnectError(Object.assign(networkDrop(), { replaySafe: false }))).toBe(
      false,
    );
    expect(isNetworkDisconnectError(Object.assign(networkDrop(), { dispatched: true }))).toBe(
      false,
    );
  });

  it("bounds ENOTFOUND retries before first successful call so invalid hosts fail promptly", async () => {
    let calls = 0;
    const delays: number[] = [];
    const inner: ModelProvider = {
      id: "anthropic",
      supports: ["text"],
      async generate(): Promise<ModelResponse> {
        calls += 1;
        throw networkDrop("ENOTFOUND", "nonexistent.invalid");
      },
    };

    const provider = withNetworkReconnect(inner, {
      shouldReconnect: () => true,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    await expect(provider.generate(makeRequest())).rejects.toThrow("fetch failed");
    expect(calls).toBe(DEFAULT_INITIAL_NETWORK_RECONNECT_MAX_ATTEMPTS + 1);
    expect(delays).toEqual([1_000, 2_000, 4_000]);
  });

  it("survives an overnight multi-attempt (>2s) network outage on stream after first success and recovers cleanly", async () => {
    let calls = 0;
    const probeFlags: boolean[] = [];
    const inner: ModelProvider = {
      id: "anthropic",
      supports: ["text"],
      async generate(): Promise<ModelResponse> {
        throw new Error("unused");
      },
      async *stream(): AsyncIterable<ModelStreamEvent> {
        calls += 1;
        if (calls === 1) {
          yield { kind: "model.stream.delta", content: "Initial turn ok." };
          yield { kind: "model.stream.completed", response: { content: "Initial turn ok." } };
          return;
        }
        probeFlags.push(isNetworkReconnectProbe());
        if (calls <= 7) {
          throw networkDrop(calls % 2 === 0 ? "ENETUNREACH" : "ENOTFOUND");
        }
        yield { kind: "model.stream.delta", content: "Recovered cleanly." };
        yield { kind: "model.stream.completed", response: { content: "Recovered cleanly." } };
      },
    };

    const waits: Array<{ attempt: number; delayMs: number; line: string }> = [];
    const probes: number[] = [];
    const recovered: number[] = [];
    const provider = withNetworkReconnect(inner, {
      shouldReconnect: () => true,
      sleep: async () => {},
      onWait: ({ attempt, delayMs }) =>
        waits.push({ attempt, delayMs, line: formatNetworkReconnectStatus({ attempt, delayMs }) }),
      onProbe: ({ attempt }) => probes.push(attempt),
      onRecovered: ({ attempt }) => recovered.push(attempt),
    });

    // Establish first successful turn on this provider.
    const firstStream = provider.stream?.(makeRequest());
    if (firstStream === undefined) throw new Error("expected stream");
    for await (const _ of firstStream) {
      // consume
    }

    const chunks: string[] = [];
    const secondStream = provider.stream?.(makeRequest());
    if (secondStream === undefined) throw new Error("expected stream");
    for await (const event of secondStream) {
      if (event.kind === "model.stream.delta" && typeof event.content === "string") {
        chunks.push(event.content);
      }
    }

    expect(chunks.join("")).toBe("Recovered cleanly.");
    expect(calls).toBe(8);
    expect(probeFlags).toEqual([false, true, true, true, true, true, true]);
    expect(waits.map((w) => w.delayMs)).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 30_000]);
    expect(waits[1]?.line).toBe("Reconnecting · try 2… (next try in 2s · Esc stops)");
    expect(formatNetworkReconnectStatus({ attempt: 2 })).toBe("Reconnecting · try 2…");
    expect(probes).toEqual([1, 2, 3, 4, 5, 6]);
    expect(recovered).toEqual([6]);
  });

  it("detects laptop sleep wall-clock jump, emits calm notice, and resets backoff to quick 1s/2s tries", async () => {
    let calls = 0;
    let fakeNow = 1_000_000;
    const delays: number[] = [];
    const sleepsDetected: string[] = [];

    const inner: ModelProvider = {
      id: "anthropic",
      supports: ["text"],
      async generate(): Promise<ModelResponse> {
        calls += 1;
        if (calls === 1) return { content: "Initial ok." };
        if (calls <= 6) throw networkDrop("EAI_AGAIN");
        return { content: "Resumed after wake." };
      },
    };

    const provider = withNetworkReconnect(inner, {
      shouldReconnect: () => true,
      now: () => fakeNow,
      sleep: async (ms) => {
        delays.push(ms);
        // Simulate laptop closing lid for 7h 10m during wait #3 (4s wait).
        if (delays.length === 3) {
          fakeNow += ms + (7 * 60 + 10) * 60_000;
        } else {
          fakeNow += ms;
        }
      },
      onSleepDetected: ({ sleptMs }) => sleepsDetected.push(formatSleepRecoveryNotice(sleptMs)),
    });

    await provider.generate(makeRequest());
    const response = await provider.generate(makeRequest());
    expect(response.content).toBe("Resumed after wake.");
    // Backoff before sleep: 1s, 2s, 4s -> lid slept 7h 10m -> resets to 1s, 2s!
    expect(delays).toEqual([1_000, 2_000, 4_000, 1_000, 2_000]);
    expect(sleepsDetected).toEqual(["Your computer slept 7h 10m. Reconnecting…"]);
  });

  it("cancels immediately when Esc aborts the signal mid-backoff with zero extra requests", async () => {
    let calls = 0;
    const inner: ModelProvider = {
      id: "anthropic",
      supports: ["text"],
      async generate(): Promise<ModelResponse> {
        throw networkDrop();
      },
      stream(): AsyncIterable<ModelStreamEvent> {
        return {
          async *[Symbol.asyncIterator]() {
            calls += 1;
            if (calls > 0) throw networkDrop();
            yield { kind: "model.stream.started" };
          },
        };
      },
    };

    const ac = new AbortController();
    const cancelled: number[] = [];
    const provider = withNetworkReconnect(inner, {
      shouldReconnect: () => true,
      onWait: ({ attempt }) => {
        if (attempt === 2) {
          queueMicrotask(() => ac.abort(new DOMException("Stopped by user", "AbortError")));
        }
      },
      onCancel: ({ attempt }) => cancelled.push(attempt),
      delayFor: () => 50,
    });

    const consume = async () => {
      const stream = provider.stream?.(makeRequest(ac.signal));
      if (stream === undefined) throw new Error("expected stream");
      for await (const _ of stream) {
        // noop
      }
    };

    await expect(consume()).rejects.toThrow(/Stopped by user|aborted|cancelled/iu);
    // Initial call + try 1 probe; try 2 wait aborted immediately so try 2 never fired.
    expect(calls).toBe(2);
    expect(cancelled).toEqual([2]);
  });

  it("never replays a stream after real output has already been emitted", async () => {
    let calls = 0;
    const inner: ModelProvider = {
      id: "anthropic",
      supports: ["text"],
      async generate(): Promise<ModelResponse> {
        throw new Error("unused");
      },
      async *stream(): AsyncIterable<ModelStreamEvent> {
        calls += 1;
        yield { kind: "model.stream.delta", content: "Partial answer" };
        throw networkDrop("ECONNRESET");
      },
    };

    const onWait = vi.fn();
    const provider = withNetworkReconnect(inner, {
      shouldReconnect: () => true,
      onWait,
      sleep: async () => {},
    });

    const chunks: string[] = [];
    const run = async () => {
      const stream = provider.stream?.(makeRequest());
      if (stream === undefined) throw new Error("expected stream");
      for await (const event of stream) {
        if (event.kind === "model.stream.delta" && typeof event.content === "string") {
          chunks.push(event.content);
        }
      }
    };

    await expect(run()).rejects.toThrow("fetch failed");
    expect(chunks).toEqual(["Partial answer"]);
    expect(calls).toBe(1);
    expect(onWait).not.toHaveBeenCalled();
  });
});

/** The real one-key transport over a gateway that answers with `dispatched` and then loses the connection. */
function gatewayCutAfterHeaders(method: "generate" | "stream", dispatched: string | undefined) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const body = new ReadableStream({
      pull(controller) {
        controller.error(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }));
      },
    });
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": method === "stream" ? "text/event-stream" : "application/json",
        ...(dispatched === undefined ? {} : { "x-agentcc-dispatched": dispatched }),
      },
    });
  });
  const provider = createProviderFromModel("futureagi:openai/gpt-4o-mini", {
    env: {
      AGENTCC_API_KEY: "sk-agentcc-reconnect-public-fixture",
      AGENTCC_BASE_URL: "https://reconnect.example.invalid/v1",
    },
    fetch,
    retry: false,
  });
  return { fetch, provider };
}

async function failureOf(provider: ModelProvider, method: "generate" | "stream"): Promise<unknown> {
  try {
    if (method === "generate") await provider.generate(makeRequest());
    else for await (const _ of provider.stream!(makeRequest())) void _;
  } catch (error) {
    return error;
  }
  throw new Error("expected the lost connection");
}

describe("network-reconnect behind the one-key gateway", () => {
  for (const method of ["generate", "stream"] as const) {
    for (const retries of [false, true]) {
      const layered = (inner: ModelProvider): ModelProvider =>
        withNetworkReconnect(
          retries
            ? createRetryingModelProvider(inner, {
                maxRetries: 1,
                baseDelayMs: 0,
                maxDelayMs: 0,
                sleep: async () => {},
              })
            : inner,
          { shouldReconnect: () => true, sleep: async () => {} },
        );
      const name = `${method}${retries ? " under the transport retry" : ""}`;

      it.each([undefined, "true"])(
        `${name}: never sends again what the gateway may have dispatched (%s)`,
        async (dispatched) => {
          const { fetch, provider } = gatewayCutAfterHeaders(method, dispatched);
          const error = await failureOf(layered(provider), method);
          expect(isOneKeyFailoverForbidden(error)).toBe(true);
          expect(fetch).toHaveBeenCalledTimes(1);
        },
      );

      it(`${name}: reconnects when the gateway says that nothing was dispatched`, async () => {
        const { fetch, provider } = gatewayCutAfterHeaders(method, "false");
        const error = await failureOf(layered(provider), method);
        expect(isOneKeyFailoverForbidden(error)).toBe(false);
        expect(fetch.mock.calls.length).toBeGreaterThan(1);
      });
    }
  }
});
