import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isModelTransportFinal,
  ModelProviderHttpError,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "@omega/core";
import { wrapCliModelRetry } from "../backend-provider.js";
import { asksForLess, createProviderPace, withProviderPace } from "./provider-pace.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const tooMany = (retryAfterMs?: number): ModelProviderHttpError =>
  new ModelProviderHttpError("Rate limit reached, too many requests", 429, retryAfterMs);
const ask = (signal?: AbortSignal): ModelRequest =>
  ({ agent: { id: "helper" }, messages: [], ...(signal === undefined ? {} : { signal }) }) as unknown as ModelRequest;

/** A provider that takes `msPerCall` for an answer; `refuses` decides with how many it has now and when they came. */
function provider(
  msPerCall: number,
  refuses: (now: { readonly asking: number; readonly lastMinute: number }) => number | true | undefined,
) {
  const seen = { asking: 0, most: 0, sent: 0, refused: 0, answered: 0 };
  const came: number[] = [];
  const model: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    async generate(): Promise<ModelResponse> {
      seen.sent += 1;
      while (came.length > 0 && came[0]! <= Date.now() - 60_000) came.shift();
      const no = refuses({ asking: seen.asking, lastMinute: came.length });
      if (no !== undefined) {
        seen.refused += 1;
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw tooMany(no === true ? undefined : no);
      }
      came.push(Date.now());
      seen.asking += 1;
      seen.most = Math.max(seen.most, seen.asking);
      await new Promise((resolve) => setTimeout(resolve, msPerCall));
      seen.asking -= 1;
      seen.answered += 1;
      return { content: "answered" };
    },
  };
  return { model, seen };
}

/** As the chat has it: the line stands below the retries. */
const asTheChat = (model: ModelProvider, pace = createProviderPace()): ModelProvider =>
  wrapCliModelRetry(withProviderPace({ ...model }, () => true, {}, pace), {});

async function minutes(work: Promise<unknown>, most: number): Promise<number> {
  const began = Date.now();
  let over = false;
  void work.finally(() => (over = true)).catch(() => undefined);
  while (!over && Date.now() - began < most * 60_000) await vi.advanceTimersByTimeAsync(250);
  expect(over, `not over after ${most} minutes`).toBe(true);
  return (Date.now() - began) / 60_000;
}

describe("the pace of a team at its provider", () => {
  it("lets all of them ask at once while nobody is refused", async () => {
    const { model, seen } = provider(1_000, () => undefined);
    const chat = asTheChat(model);
    await minutes(Promise.all(Array.from({ length: 200 }, () => chat.generate(ask()))), 1);
    expect(seen).toMatchObject({ most: 200, sent: 200, refused: 0 });
  });

  it("finds the number that the provider can take, and every one of 200 is answered", async () => {
    // It takes 20 at a time and refuses every other one.
    const { model, seen } = provider(2_000, ({ asking }) => (asking >= 20 ? true : undefined));
    const chat = asTheChat(model);
    const all = Promise.allSettled(Array.from({ length: 200 }, () => chat.generate(ask())));
    const took = await minutes(all, 10);
    expect((await all).filter((one) => one.status === "fulfilled")).toHaveLength(200);
    // 200 answers, 20 at a time, 2 s each: 20 s at the best.
    expect(took).toBeLessThan(2.5);
    expect(seen.refused).toBeLessThan(400);
  });

  it("goes on after a minute that was full, and all 200 are answered in the minutes they need", async () => {
    const { model, seen } = provider(1_000, ({ lastMinute }) => (lastMinute >= 50 ? true : undefined));
    const chat = asTheChat(model);
    const all = Promise.allSettled(Array.from({ length: 200 }, () => chat.generate(ask())));
    const took = await minutes(all, 20);
    expect((await all).filter((one) => one.status === "fulfilled")).toHaveLength(200);
    expect(took).toBeGreaterThan(3); // 50 in a minute: the last of 200 goes out after three
    expect(took).toBeLessThan(6);
    expect(seen.refused).toBeLessThan(450);
  });

  it("waits as long as the provider says, and then goes faster again until nobody stands in line", async () => {
    let full = true;
    const { model, seen } = provider(500, () => (full ? 10_000 : undefined));
    const pace = createProviderPace();
    const chat = asTheChat(model, pace);
    const all = Promise.all(Array.from({ length: 100 }, () => chat.generate(ask())));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(seen.sent).toBe(100); // each once, and none before the ten seconds are over
    expect(pace.places()).toBe(50);
    full = false;
    await minutes(all, 2);
    expect(seen.answered).toBe(100);
    // The next team is as fast as before.
    for (let round = 0; round < 12; round += 1)
      await minutes(Promise.all(Array.from({ length: 100 }, () => chat.generate(ask()))), 1);
    seen.most = 0;
    await minutes(Promise.all(Array.from({ length: 100 }, () => chat.generate(ask()))), 1);
    expect(seen.most).toBe(100);
  });

  it("tells all of them when the provider answers nobody for five minutes", async () => {
    const { model, seen } = provider(500, () => true);
    const chat = asTheChat(model);
    const all = Promise.allSettled(Array.from({ length: 200 }, () => chat.generate(ask())));
    const took = await minutes(all, 12);
    expect((await all).every((one) => one.status === "rejected" && isModelTransportFinal(one.reason))).toBe(true);
    expect(took).toBeLessThan(8);
    expect(seen.sent).toBeLessThan(500);
  });

  it("does not wait for the end of a long answer before the others go on", async () => {
    let full = true;
    const model: ModelProvider = {
      ...provider(500, () => (full ? true : undefined)).model,
      async *stream() {
        if (full) throw tooMany();
        yield { kind: "model.stream.delta", content: "It begins" } as const;
        await new Promise((resolve) => setTimeout(resolve, 5 * 60_000));
        yield { kind: "model.stream.completed", response: { content: "It begins" } } as const;
      },
    };
    const pace = createProviderPace();
    const chat = withProviderPace(model, () => true, {}, pace);
    await minutes(chat.generate(ask()).catch(() => undefined), 1);
    full = false;
    const read = async (): Promise<void> => {
      for await (const _event of chat.stream!(ask()));
    };
    const long = read();
    const second = chat.generate(ask());
    // One place, so the second waits for the first; what is said here is that one place is not held for the going ahead.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pace.asking()).toBe(1);
    await minutes(Promise.all([long, second]), 7);
    const more = [read(), read()];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pace.asking()).toBe(2);
    await minutes(Promise.all(more), 7);
  });

  it("lets a call that is ended leave the line, also the one that was to go ahead", async () => {
    let full = true;
    const { model } = provider(500, () => (full ? true : undefined));
    const pace = createProviderPace();
    const chat = withProviderPace({ ...model }, () => true, {}, pace);
    await expect(minutes(chat.generate(ask()), 1)).resolves.toBeLessThan(1);
    const end = new AbortController();
    const first = chat.generate(ask(end.signal));
    const second = chat.generate(ask());
    void first.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect(pace.inLine()).toBe(2);
    full = false;
    end.abort(new Error("stopped"));
    await expect(first).rejects.toThrow("stopped");
    await minutes(second, 1);
    await expect(second).resolves.toMatchObject({ content: "answered" });
    expect(pace.asking()).toBe(0);
  });

  it("does not make the chat's own call wait, and slows nobody for another failure", async () => {
    let own = true;
    const { model } = provider(500, () => true);
    const pace = createProviderPace();
    const chat = withProviderPace({ ...model }, () => !own, {}, pace);
    await minutes(chat.generate(ask()).catch(() => undefined), 1);
    expect(pace.places()).toBe(Number.POSITIVE_INFINITY);
    own = false;
    await minutes(chat.generate(ask()).catch(() => undefined), 1);
    expect(pace.places()).toBe(1);
    expect(asksForLess(tooMany())).toBe(true);
    expect(asksForLess(new ModelProviderHttpError("Overloaded", 529))).toBe(true);
    expect(asksForLess(new ModelProviderHttpError("Bad request", 400))).toBe(false);
    expect(asksForLess(new ModelProviderHttpError("Internal error", 500))).toBe(false);
    expect(asksForLess(new ModelProviderHttpError("You exceeded your current quota: insufficient_quota", 429))).toBe(false);
  });
});
