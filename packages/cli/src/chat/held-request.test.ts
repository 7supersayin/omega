/** The busy line while a provider holds a request, and the default limits that words prolong. */
import { createRetryingModelProvider, type ModelProvider, type ModelRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientModelTotalTimeoutMs } from "../model-total-timeout.js";
import { modelSigns, noteFailedTry, noteHeldRequests, unansweredRequest } from "./held-request.js";
import { isTransientChatError } from "./retry-policy.js";

const request = { agent: { id: "chat" }, messages: [], tools: [] } as unknown as ModelRequest;

/** A provider whose events come when the test says so. */
function told() {
  let next: (event: object) => void = () => undefined;
  const provider = {
    id: "queue",
    supports: ["text"],
    generate: async () => ({ content: "" }),
    stream: async function* () {
      for (;;) yield await new Promise<object>((come) => (next = come));
    },
  } as unknown as ModelProvider;
  return { provider, come: (event: object) => next(event) };
}
const EMPTY = { kind: "model.stream.raw", raw: { choices: [{ delta: { content: "" } }] } };

describe("a request that its provider holds", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });
  const open: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of open.splice(0)) await stop();
    expect(unansweredRequest()).toBeUndefined();
    vi.useRealTimers();
  });

  /** Reads until the test ends; `isShown` says whether a person waits for this one. */
  const asking = (isShown = true) => {
    const { provider, come } = told();
    const noted = noteHeldRequests(createRetryingModelProvider(provider), () => isShown);
    const events = noted.stream!(request)[Symbol.asyncIterator]();
    void events.next();
    const stop = async (): Promise<void> => {
      come(EMPTY);
      await vi.advanceTimersByTimeAsync(0);
      await events.return?.();
    };
    open.push(stop);
    return {
      stop: async () => {
        open.splice(open.indexOf(stop), 1);
        await stop();
      },
      after: async (ms: number, event?: object) => {
        await vi.advanceTimersByTimeAsync(ms);
        if (event !== undefined) {
          come(event);
          await vi.advanceTimersByTimeAsync(0);
          void events.next();
          await vi.advanceTimersByTimeAsync(0);
        }
        return unansweredRequest();
      },
    };
  };

  const silent = (since: number) => ({ text: "the model has not answered yet", since, kind: "silent" });
  const held = (since: number) => ({ ...silent(since), kind: "held" });

  it("counts a try from when it goes out, also one that Omega sends again after a silence", async () => {
    const { after } = asking();
    const began = Date.now();
    const none = { thinks: false, begun: false, from: "the model" };
    await after(60_000);
    expect(modelSigns()).toEqual({ ...none, askedAt: began });
    noteFailedTry("server error", 5_000);
    await after(2_000);
    expect(modelSigns()).toEqual({ ...none, askedAt: began + 62_000, tries: 2 });
    await after(4_000);
    expect(modelSigns()).toEqual({ ...none, askedAt: began + 65_000, tries: 2 });
    await after(0, { kind: "model.stream.retracted", metadata: { code: "MODEL_STREAM_STALLED", status: "Model stream stalled; retrying" } });
    expect(modelSigns()).toMatchObject({ askedAt: began + 66_000, tries: 3 });
  });

  it("is told from its first moment on, until a word comes", async () => {
    const began = Date.now();
    const { after } = asking();
    expect(await after(1_000)).toEqual(silent(began));
    expect(await after(59_000)).toEqual(silent(began));
    expect(
      await after(1_000, { kind: "model.stream.delta", content: "Hello" }),
    ).toBeUndefined();
    expect(await after(60_000)).toBeUndefined();
  });

  it("is held while signs of life come, and silent when there was one at the beginning or they have ended", async () => {
    const began = Date.now();
    const { after } = asking();
    expect(await after(2_000, EMPTY)).toEqual(silent(began));
    expect(await after(18_000, EMPTY)).toEqual(held(began));
    expect(await after(60_000)).toEqual(held(began));
    expect(await after(1_000)).toEqual(silent(began));
  });

  it("thinks from the moment the service says so, until it writes; a service that shows its thoughts is no exception", async () => {
    const raw = (event: object) => ({ kind: "model.stream.raw", raw: event });
    for (const begins of [
      raw({ type: "response.output_item.added", output_index: 0, item: { type: "reasoning" } }),
      raw({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }),
    ]) {
      const began = Date.now();
      const thinking = { text: "thinking", since: began, kind: "held" };
      const { after, stop } = asking();
      expect(await after(2_000, raw({ type: "response.created" }))).toEqual(held(began));
      expect(await after(1_000, begins)).toEqual(thinking);
      expect(await after(50_000)).toEqual(thinking);
      expect(
        await after(1_000, { kind: "model.stream.reasoning", content: "Let me see" }),
      ).toEqual(thinking);
      expect(await after(1_000, { kind: "model.stream.delta", content: "Yes" })).toBeUndefined();
      await stop();
    }
  });

  const THINKS = {
    kind: "model.stream.raw",
    raw: { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
  };

  it("tells what a service opens from the signs of life of its queue, and forgets it when a try fails", async () => {
    const raw = (event: object) => ({ kind: "model.stream.raw", raw: event });
    for (const [event, begun] of [
      [{ type: "ping" }, false],
      [{ type: "response.created", response: { status: "queued" } }, false],
      [{ choices: [{ delta: { content: "" } }] }, false],
      [{ choices: [null, { delta: null }, {}] }, false],
      [{ response: null }, false],
      [{ type: "message_start" }, true],
      [{ type: "response.in_progress", response: { status: "in_progress" } }, true],
    ] as const) {
      const { after, stop } = asking();
      await after(1_000, raw(event));
      expect(modelSigns(), JSON.stringify(event)).toMatchObject({ begun, thinks: false });
      noteFailedTry("server error", 500);
      expect(modelSigns()?.begun).toBe(false);
      await stop();
    }
  });

  it("knows the thoughts of Chat Completions by either name", async () => {
    for (const name of ["reasoning_content", "reasoning"]) {
      const { after, stop } = asking();
      const thought = (text: string) => ({ kind: "model.stream.raw", raw: { choices: [{ delta: { [name]: text } }] } });
      await after(1_000, thought(""));
      expect(modelSigns()?.thinks).toBe(false);
      await after(1_000, thought("Let me see"));
      expect(modelSigns()?.thinks).toBe(true);
      await after(1_000, { kind: "model.stream.delta", content: "Yes" });
      expect(modelSigns()?.thinks).toBe(false);
      await stop();
    }
  });

  it("a thought stays a thought, however long nothing comes: the time of the last sign is told beside it", async () => {
    const began = Date.now();
    const { after } = asking();
    expect(await after(3_000, THINKS)).toMatchObject({ text: "thinking", kind: "held" });
    expect(await after(50_000, EMPTY)).toMatchObject({ text: "thinking", kind: "held" });
    expect(await after(60_000)).toMatchObject({ text: "thinking", kind: "held" });
    expect(await after(1_000)).toEqual({ text: "thinking", since: began, kind: "held" });
    expect(modelSigns()?.lastAt).toBe(began + 53_000);
    expect(await after(1_000, EMPTY)).toMatchObject({ text: "thinking", kind: "held" });
  });

  it("names a service that cannot be reached, until something comes from it", async () => {
    const began = Date.now();
    const { after } = asking();
    noteFailedTry("network error", 500);
    const failed = { text: "the model cannot be reached, trying again", since: began, kind: "failed" };
    expect(await after(9_000)).toEqual(failed);
    noteFailedTry("rate limited", 500);
    expect(await after(1_000)).toEqual(silent(began));
    noteFailedTry("timed out", 500);
    expect((await after(1_000))?.text).toBe("the model did not answer in time, trying again");
    expect(await after(1_000, EMPTY)).toEqual(held(began));
  });

  it("a long pause before the next try is told with its time", async () => {
    const { after } = asking();
    noteFailedTry("server error", 30_000);
    expect((await after(1_000))?.text).toBe("the model has an error of its own, trying again in 29s");
    expect((await after(29_000))?.text).toBe("the model has an error of its own, trying again");
  });

  it("what came before a try failed does not count for the next one", async () => {
    const began = Date.now();
    const { after } = asking();
    expect(await after(3_000, THINKS)).toMatchObject({ text: "thinking" });
    noteFailedTry("network error", 500);
    expect((await after(1_000))?.text).toBe("the model cannot be reached, trying again");
    noteFailedTry("rate limited", 500);
    expect(await after(9_000)).toEqual(silent(began));
  });

  it("of several requests the newest one counts: an older one can be a helper's", async () => {
    asking();
    await vi.advanceTimersByTimeAsync(40_000);
    const began = Date.now();
    const { after } = asking();
    expect(await after(6_000)).toEqual(silent(began));
    expect(await after(1_000, { kind: "model.stream.delta", content: "Hello" })).toBeUndefined();
  });

  it("a thought that can be seen is a word", async () => {
    const { after } = asking();
    expect(
      await after(9_000, { kind: "model.stream.reasoning", content: "Let me see" }),
    ).toBeUndefined();
  });

  it("has the name that a person knows", async () => {
    const { provider, come } = told();
    const noted = noteHeldRequests(
      { ...provider } as ModelProvider,
      () => true,
      () => "openai",
    );
    const events = noted.stream!(request)[Symbol.asyncIterator]();
    void events.next();
    expect(unansweredRequest()?.text).toBe("OpenAI has not answered yet");
    come(EMPTY);
    await vi.advanceTimersByTimeAsync(0);
    await events.return?.();
  });

  it("is not told of a request that nobody waits for", async () => {
    const { after } = asking(false);
    expect(await after(30_000, EMPTY)).toBeUndefined();
  });
});

describe("the limit for a whole answer", () => {
  const nobodys = (globalThis as Record<symbol, unknown>)[
    Symbol.for("omega.model-call.limits-nobody-set")
  ] as Set<number>;
  beforeEach(() => nobodys.clear());

  it("is one that words prolong when nobody set it, and only then", () => {
    expect(clientModelTotalTimeoutMs(undefined, { OMEGA_MODEL_TOTAL_TIMEOUT_MS: "600000" })).toBe(
      600_000,
    );
    expect(clientModelTotalTimeoutMs(600_000, {})).toBe(600_000);
    expect([...nobodys]).toEqual([]);
    expect(clientModelTotalTimeoutMs(undefined, {})).toBe(600_000);
    expect(clientModelTotalTimeoutMs(undefined, {}, 900_000)).toBe(900_000);
    expect([...nobodys]).toEqual([600_000, 900_000]);
  });

  it("does not make the chat ask again when only signs of life had come", () => {
    const timeout = (what: string): Error =>
      new DOMException(`The operation was aborted due to timeout: ${what}`, "TimeoutError");
    expect(isTransientChatError(timeout("the model call ran for 5 ms"))).toBe(true);
    expect(
      isTransientChatError(
        timeout("the model call ran for 5 ms, and the provider only held the request open"),
      ),
    ).toBe(false);
  });
});
