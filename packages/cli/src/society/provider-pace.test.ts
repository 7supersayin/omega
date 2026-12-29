import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createProviderFromModel,
  createRetryingModelProvider,
  createSocietyRunLimiter,
  isOneKeyFailoverForbidden,
  runElasticSociety,
  isModelTransportFinal,
  ModelProviderHttpError,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelRetryOptions,
  withRefusedRetry,
} from "@omega/core";
import { ownCopyOf, tellChatOfWaits } from "../chat/inner-waits.js";
import { modelRetryOption } from "../chat/retry-policy.js";
import { wrapCliModelRetry } from "../backend-provider.js";
import { createSocietyRetryWait, type SocietyRetryWait } from "../chat/tui/society-retry-wait.js";
import {
  withChatProviderPace,
  asksForLess,
  createProviderPace,
  type ProviderPace,
  withProviderPace,
} from "./provider-pace.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const tooMany = (retryAfterMs?: number): ModelProviderHttpError =>
  new ModelProviderHttpError("Rate limit reached, too many requests", 429, retryAfterMs);
const ask = (signal?: AbortSignal): ModelRequest =>
  ({
    agent: { id: "helper" },
    messages: [],
    ...(signal === undefined ? {} : { signal }),
  }) as unknown as ModelRequest;

/** A provider that takes `msPerCall` for an answer; `refuses` decides with how many it has now and when they came. */
function provider(
  msPerCall: number,
  refuses: (now: {
    readonly asking: number;
    readonly lastMinute: number;
  }) => number | true | undefined,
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
/** What the line can do when the screen sets no bound: more than a chat lets work at once. */
const widePace = () => createProviderPace({ first: 32, most: 1_000 });

const asTheChat = (model: ModelProvider, pace = widePace()): ModelProvider =>
  wrapCliModelRetry(
    withProviderPace({ ...model }, () => true, {}, pace),
    {},
  );

async function minutes(work: Promise<unknown>, most: number): Promise<number> {
  const began = Date.now();
  let over = false;
  void work.finally(() => (over = true)).catch(() => undefined);
  while (!over && Date.now() - began < most * 60_000) await vi.advanceTimersByTimeAsync(250);
  expect(over, `not over after ${most} minutes`).toBe(true);
  return (Date.now() - began) / 60_000;
}

describe("the pace of a team at its provider", () => {
  it("begins with 32 and lets more ask with every round, until 200 ask at once", async () => {
    const { model, seen } = provider(1_000, () => undefined);
    const chat = asTheChat(model);
    const team = async (): Promise<number> => {
      seen.most = 0;
      await minutes(Promise.all(Array.from({ length: 200 }, () => chat.generate(ask()))), 1);
      return seen.most;
    };
    const first = chat.generate(ask());
    void Array.from({ length: 199 }, () => chat.generate(ask()));
    await vi.advanceTimersByTimeAsync(500);
    expect(seen.asking).toBe(32);
    await minutes(first, 1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen).toMatchObject({ answered: 200, refused: 0 });
    for (let more = 0; more < 5; more += 1) await team();
    expect(await team()).toBe(200);
    expect(seen.refused).toBe(0);
  });

  it("does not wait for the end of long answers to let more ask", async () => {
    let asking = 0;
    const model: ModelProvider = {
      ...provider(0, () => undefined).model,
      async *stream() {
        asking += 1;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        yield { kind: "model.stream.delta", content: "It begins" } as const;
        await new Promise((resolve) => setTimeout(resolve, 60_000));
        asking -= 1;
        yield { kind: "model.stream.completed", response: { content: "It begins" } } as const;
      },
    };
    const chat = withProviderPace(model, () => true, {}, widePace());
    const all = Promise.all(
      Array.from({ length: 200 }, async () => {
        for await (const _event of chat.stream!(ask()));
      }),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(asking).toBe(32);
    // At the most a second for each step: 40, 50, 63, 79, 99, 124, 155, 194, 200.
    await vi.advanceTimersByTimeAsync(9_000);
    expect(asking).toBe(200);
    await minutes(all, 3);
  });

  it("never lets more than 32 ask at once in a chat", async () => {
    const { model, seen } = provider(1_000, () => undefined);
    const chat = asTheChat(model, createProviderPace());
    const all = Promise.all(Array.from({ length: 400 }, () => chat.generate(ask())));
    await vi.advanceTimersByTimeAsync(500);
    expect(seen.asking).toBe(32);
    await minutes(all, 2);
    expect(seen).toMatchObject({ most: 32, answered: 400, refused: 0 });
  });

  it("finds the number that the provider can take, and every one of 200 is answered", async () => {
    // It takes 20 at a time and refuses every other one.
    const { model, seen } = provider(2_000, ({ asking }) => (asking >= 20 ? true : undefined));
    const chat = asTheChat(model);
    const all = Promise.allSettled(Array.from({ length: 200 }, () => chat.generate(ask())));
    const took = await minutes(all, 10);
    expect((await all).filter((one) => one.status === "fulfilled")).toHaveLength(200);
    // 200 answers, 20 at a time, 2 s each: 20 s at the best.
    expect(took).toBeLessThan(1);
    expect(seen.refused).toBeLessThan(30);
  });

  it("paces a 200-agent swarm below a known 100-rpm limit without a 429 cascade", async () => {
    const { model, seen } = provider(0, ({ lastMinute }) =>
      lastMinute >= 100 ? 1_000 : undefined,
    );
    const chat = asTheChat(model, createProviderPace({ first: 32, most: 200, ratePerMinute: 100 }));
    const all = Promise.all(Array.from({ length: 200 }, () => chat.generate(ask())));
    const took = await minutes(all, 3);
    const refusalRate = seen.refused / (seen.refused + seen.answered);
    console.log("provider pace benchmark", {
      answered: seen.answered,
      refused: seen.refused,
      refusalRate,
      minutes: took,
    });
    expect(seen.answered).toBe(200);
    expect(refusalRate).toBeLessThan(0.05);
    expect(took).toBeLessThan(2);
  });

  it("goes on after a minute that was full, and all 200 are answered in the minutes they need", async () => {
    const { model, seen } = provider(1_000, ({ lastMinute }) =>
      lastMinute >= 50 ? true : undefined,
    );
    const chat = asTheChat(model);
    const all = Promise.allSettled(Array.from({ length: 200 }, () => chat.generate(ask())));
    const took = await minutes(all, 20);
    expect((await all).filter((one) => one.status === "fulfilled")).toHaveLength(200);
    expect(took).toBeGreaterThan(3); // 50 in a minute: the last of 200 goes out after three
    expect(took).toBeLessThan(6);
    // Those that were on their way when the first minute was full, and hardly one after that.
    expect(seen.refused).toBeLessThan(50);
  });

  it("waits as long as the provider says, and then goes faster again until nobody stands in line", async () => {
    let full = true;
    const { model, seen } = provider(500, () => (full ? 10_000 : undefined));
    const pace = widePace();
    const chat = asTheChat(model, pace);
    const all = Promise.all(Array.from({ length: 100 }, () => chat.generate(ask())));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(seen.sent).toBe(32); // each once, and none before the ten seconds are over
    expect(pace.places()).toBe(4); // it took nobody: so many ask afterwards, as without this, and then more with every round
    full = false;
    await minutes(all, 2);
    expect(seen.answered).toBe(100);
    // The next team is as fast as before.
    for (let round = 0; round < 80; round += 1)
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
    expect(
      (await all).every((one) => one.status === "rejected" && isModelTransportFinal(one.reason)),
    ).toBe(true);
    expect(took).toBeLessThan(8);
    expect(seen.sent).toBeLessThan(500);
  });

  it("holds back the tries that a provider makes inside, which nobody above it hears of", async () => {
    const { model, seen } = provider(1_000, ({ asking }) => (asking >= 10 ? true : undefined));
    // As every provider of a chat is made (backend-resolution.ts): with a retry of its own, below everything else.
    const own = createRetryingModelProvider(
      model,
      withRefusedRetry(modelRetryOption(undefined, {}, tellChatOfWaits).retry as ModelRetryOptions),
    );
    const opaque: ModelProvider = {
      id: "fixture",
      supports: ["text"],
      generate: (request) => own.generate(request),
      async *stream(request) {
        yield { kind: "model.stream.completed", response: await own.generate(request) };
      },
    };
    const chat = withProviderPace(opaque, () => true, {}, widePace());
    const read = async (): Promise<string> => {
      for await (const event of chat.stream!(ask()))
        if (event.kind === "model.stream.completed") return String(event.response?.content);
      return "";
    };
    const all = Promise.allSettled(
      Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? read() : chat.generate(ask()))),
    );
    await minutes(all, 3);
    expect((await all).every((one) => one.status === "fulfilled")).toBe(true);
    expect(seen.most).toBe(10);
    expect(seen.refused).toBeLessThan(40);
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
    const pace = widePace();
    const chat = withProviderPace(model, () => true, {}, pace);
    await minutes(
      chat.generate(ask()).catch(() => undefined),
      1,
    );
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

  it("goes on after a wait of no time at all, and forgets a limit after a long pause", async () => {
    let refusals = 3;
    const model = {
      ...provider(500, () => undefined).model,
      generate: async (): Promise<ModelResponse> => {
        if (refusals-- > 0) throw tooMany(0);
        return { content: "answered" };
      },
    };
    const pace = widePace();
    const chat = asTheChat(model, pace);
    const all = Promise.all(Array.from({ length: 5 }, () => chat.generate(ask())));
    await minutes(all, 2);
    expect(pace.places()).toBeLessThan(32);
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await minutes(chat.generate(ask()), 1);
    expect(pace.places()).toBe(32);
    expect(pace.inAMinute()).toBeUndefined();
    expect(pace.refusal()).toBeUndefined();
  });

  it("does not take one refusal of a small team for a limit by the minute", async () => {
    let refuses = false;
    const { model } = provider(500, () => (refuses ? 2_000 : undefined));
    const chat = asTheChat(model);
    await minutes(chat.generate(ask()), 1); // the planner
    refuses = true;
    const both = Promise.all([chat.generate(ask()), chat.generate(ask())]);
    await vi.advanceTimersByTimeAsync(100);
    refuses = false;
    expect(await minutes(both, 2)).toBeLessThan(0.2);
  });

  /** 200 helpers with three calls each: `width` at the same time, with the pace or without it. In seconds. */
  const team = async (
    refuses: (nth: number, now: { asking: number; lastMinute: number }) => true | undefined,
    width: number,
    paced: boolean,
  ) => {
    let nth = 0;
    const { model, seen } = provider(3_000, (now) => refuses((nth += 1), now));
    const pace = createProviderPace();
    const chat = paced ? asTheChat(model, pace) : wrapCliModelRetry({ ...model }, {});
    let begun = 0;
    const all = Promise.all(
      Array.from({ length: width }, async () => {
        while (begun < 200) {
          begun += 1;
          for (let call = 0; call < 3; call += 1) await chat.generate(ask());
        }
      }),
    );
    return { seconds: 60 * (await minutes(all, 30)), pace, seen };
  };

  it.each([100, 20, 12])(
    "is much faster than four at a time when the provider refuses every %ith call",
    { timeout: 60_000 },
    async (every) => {
      const now = await team((nth) => (nth % every === 0 ? true : undefined), 32, true);
      const four = await team((nth) => (nth % every === 0 ? true : undefined), 4, false);
      expect(now.seconds).toBeLessThan(four.seconds / 2);
      expect(now.pace.inAMinute()).toBeUndefined(); // a refusal now and then says nothing about a minute
    },
  );

  it("is not slower than four at a time when it refuses every eighth call", {
    timeout: 60_000,
  }, async () => {
    const rule = (nth: number): true | undefined => (nth % 8 === 0 ? true : undefined);
    const four = await team(rule, 4, false);
    expect((await team(rule, 32, true)).seconds).toBeLessThan(four.seconds * 1.05);
  });

  it("lets a limit by the minute hold a team, with few refusals", { timeout: 60_000 }, async () => {
    const { seconds, pace, seen } = await team(
      (_nth, { lastMinute }) => (lastMinute >= 100 ? true : undefined),
      32,
      true,
    );
    expect(seconds).toBeLessThan(345); // 600 calls, 100 in a minute: the last ones go out after 300 s
    expect(pace.inAMinute()).toBeGreaterThanOrEqual(99);
    expect(seen.refused / seen.sent).toBeLessThan(0.08);
  });

  it("goes fast again within seconds when the limit by the minute is gone", {
    timeout: 60_000,
  }, async () => {
    const lifted = Date.now() + 150_000;
    const { seconds, pace } = await team(
      (_nth, { lastMinute }) => (Date.now() < lifted && lastMinute >= 30 ? true : undefined),
      32,
      true,
    );
    // Thirty in each of three minutes, and then the other 500 of them, 32 at a time: that needs 47 s at the best.
    expect(seconds).toBeLessThan(150 + 47 + 60);
    expect(pace.inAMinute()).toBeGreaterThan(300);
  });

  it("is as fast as before for the next team when one of the last calls of a small one was refused", async () => {
    let refusesOne = false;
    const { model } = provider(3_000, () => {
      if (!refusesOne) return undefined;
      refusesOne = false;
      return true;
    });
    const chat = asTheChat(model, createProviderPace());
    const calls = (many: number): Promise<unknown> =>
      Promise.all(Array.from({ length: many }, () => chat.generate(ask())));
    await minutes(calls(48), 2);
    refusesOne = true;
    await minutes(calls(2), 1);
    // 600 calls of 3 s, 32 at a time: 57 s at the best. Four hundred seconds and more before.
    expect(await minutes(calls(600), 10)).toBeLessThan(75 / 60);
  });

  it("does not let a call that is out without a word hold up all the others", async () => {
    let nth = 0;
    const model: ModelProvider = {
      ...provider(0, () => undefined).model,
      async generate() {
        nth += 1;
        if (nth <= 32) throw tooMany();
        // The one that goes ahead thinks for five minutes.
        await new Promise((resolve) => setTimeout(resolve, nth === 33 ? 5 * 60_000 : 1_000));
        return { content: "answered" };
      },
    };
    const chat = asTheChat(model, createProviderPace());
    let done = 0;
    for (let call = 0; call < 32; call += 1) void chat.generate(ask()).then(() => (done += 1));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(done).toBe(31);
  });

  it("does not count it against a call that it was sent ahead and refused", async () => {
    // Refused for a minute and a half. With two tries allowed and nobody else, such a call gave up after some seconds.
    const until = Date.now() + 90_000;
    const { model } = provider(500, () => (Date.now() < until ? true : undefined));
    const chat = wrapCliModelRetry(
      withProviderPace({ ...model }, () => true, {}),
      {},
      2,
    );
    const all = Promise.allSettled(Array.from({ length: 12 }, () => chat.generate(ask())));
    await minutes(all, 4);
    expect((await all).map((one) => one.status)).toEqual(
      Array.from({ length: 12 }, () => "fulfilled"),
    );
  });

  it.each([
    [2, 1],
    [2, undefined],
    [1, 0],
  ])(
    "sends a call that waits alone again %i times and no more, with a named wait of %s ms",
    async (retries, waitMs) => {
      const { model, seen } = provider(500, () => waitMs ?? true);
      const chat = wrapCliModelRetry(
        withProviderPace({ ...model }, () => true, {}),
        {},
        retries,
      );
      const one = Promise.allSettled([chat.generate(ask())]);
      await minutes(one, 2);
      expect((await one)[0]!.status).toBe("rejected");
      expect(seen.sent).toBe(retries + 1);
    },
  );

  it("does not flood a provider that names next to no wait and takes nobody", async () => {
    const { model, seen } = provider(500, () => 1);
    const chat = wrapCliModelRetry(
      withProviderPace({ ...model }, () => true, {}),
      {},
      2,
    );
    const all = Promise.allSettled(Array.from({ length: 12 }, () => chat.generate(ask())));
    await minutes(all, 12);
    expect((await all).every((one) => one.status === "rejected")).toBe(true);
    expect(seen.sent).toBeLessThan(80);
  });

  it("tells the true time of the next try, also when it learns only later that a minute counts", async () => {
    const { model } = provider(1_000, ({ lastMinute }) => (lastMinute >= 30 ? true : undefined));
    let shown: SocietyRetryWait | undefined;
    const inLine = new Set<ModelRequest>();
    const sentAt: number[] = [];
    const counted: ModelProvider = {
      ...model,
      generate: (request) => {
        sentAt.push(Date.now());
        return model.generate(request);
      },
    };
    const wait = createSocietyRetryWait((now) => (shown = now));
    const onLine = (request: ModelRequest, waits: boolean): void =>
      void (waits ? inLine.add(request) : inLine.delete(request));
    const chat = createRetryingModelProvider(
      withProviderPace(counted, () => true, { ...wait, onLine }),
      withRefusedRetry(modelRetryOption(undefined, {}, wait).retry as ModelRetryOptions),
    );
    let over = false;
    void Promise.all(
      Array.from({ length: 20 }, async () => {
        for (let call = 0; call < 3; call += 1) await chat.generate(ask());
      }),
    ).then(() => (over = true));
    const told: { readonly at: number; readonly next: number }[] = [];
    let mostInLine = 0;
    while (!over) {
      await vi.advanceTimersByTimeAsync(500);
      mostInLine = Math.max(mostInLine, inLine.size);
      if (shown !== undefined && shown.nextAtMs > Date.now() + 1_000)
        told.push({ at: Date.now(), next: shown.nextAtMs });
      // For seconds nothing goes out: then it is said that they wait.
      if (Date.now() - (sentAt.at(-1) ?? Date.now()) > 5_000 && !over) expect(shown).toBeDefined();
    }
    expect(mostInLine).toBeGreaterThan(10);
    expect(inLine.size).toBe(0);
    expect(shown).toBeUndefined();
    // Whatever time was told: the next request really went out then, and not a minute later.
    expect(told.length).toBeGreaterThan(5);
    for (const { at, next } of told) {
      const went = sentAt.find((one) => one >= at);
      expect(Math.abs((went ?? next) - next), `told at ${at}`).toBeLessThanOrEqual(1_500);
    }
  });

  it("lets a call that is ended leave the line, also the one that was to go ahead", async () => {
    let full = true;
    const { model } = provider(500, () => (full ? true : undefined));
    const pace = widePace();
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
    const pace = widePace();
    const chat = withProviderPace({ ...model }, () => !own, {}, pace);
    await minutes(
      chat.generate(ask()).catch(() => undefined),
      1,
    );
    expect(pace.places()).toBe(32);
    own = false;
    await minutes(
      chat.generate(ask()).catch(() => undefined),
      1,
    );
    expect(pace.places()).toBe(4);
    expect(asksForLess(tooMany())).toBe(true);
    expect(asksForLess(new ModelProviderHttpError("Overloaded", 529))).toBe(true);
    expect(asksForLess(new ModelProviderHttpError("Bad request", 400))).toBe(false);
    expect(asksForLess(new ModelProviderHttpError("Internal error", 500))).toBe(false);
    expect(
      asksForLess(
        new ModelProviderHttpError("You exceeded your current quota: insufficient_quota", 429),
      ),
    ).toBe(false);
  });

  it("detects a 100 rpm limit on the first burst without cascading 429 storms across 200 members", async () => {
    const { model, seen } = provider(250, ({ lastMinute }) =>
      lastMinute >= 100 ? true : undefined,
    );
    const chat = asTheChat(model, createProviderPace());
    const all = Promise.allSettled(Array.from({ length: 200 }, () => chat.generate(ask())));
    const took = await minutes(all, 10);
    expect((await all).filter((one) => one.status === "fulfilled")).toHaveLength(200);
    expect(took).toBeGreaterThan(1);
    expect(took).toBeLessThan(4);
    expect(seen.refused).toBeLessThan(60);
  });

  it("recovers configured RPM smoothly via AIMD after 429 backoff without exceeding the ceiling", async () => {
    let throttled = true;
    const { model } = provider(100, ({ lastMinute }) =>
      throttled && lastMinute >= 4 ? 5_000 : undefined,
    );
    const pace = createProviderPace({ first: 8, most: 32, ratePerMinute: 100 });
    const chat = asTheChat(model, pace);

    // Burst into temporary 4 RPM 429s so effective RPM drops to 4.
    const burst = Promise.all(Array.from({ length: 6 }, () => chat.generate(ask())));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pace.inAMinute()).toBeLessThanOrEqual(4);

    // Rate-limit clears; finish burst and send steady consecutive requests (not filling a minute).
    throttled = false;
    await minutes(burst, 2);

    let previous = pace.inAMinute()!;
    expect(previous).toBeLessThan(100);
    for (let i = 0; i < 40; i += 1) {
      await minutes(chat.generate(ask()), 1);
      const current = pace.inAMinute()!;
      expect(current).toBeGreaterThanOrEqual(previous);
      expect(current).toBeLessThanOrEqual(100);
      previous = current;
    }
    expect(pace.inAMinute()).toBe(100);
  });

  it("recovers configured RPM after occasional near-ceiling 429 reductions instead of staying pinned", async () => {
    const pace = createProviderPace({ first: 8, most: 32, ratePerMinute: 10 });
    // Seed 9 successful calls so `last` has LOOKS_AT entries and `sent.length` is near `inAMinute - 1`.
    for (let i = 0; i < 9; i += 1) {
      const place = await pace.take();
      place.over();
    }
    expect(pace.inAMinute()).toBe(10);

    // Trigger occasional 429 near the minute cap (not a streak of 3).
    const refusedPlace = await pace.take();
    refusedPlace.over(tooMany(1_000));
    expect(pace.inAMinute()).toBe(9);

    // Advance past the minute window and issue consecutive successes; RPM recovers back to 10.
    await vi.advanceTimersByTimeAsync(62_000);
    for (let i = 0; i < 8; i += 1) {
      const place = await pace.take();
      place.over();
    }
    expect(pace.inAMinute()).toBe(10);
  });
});

it("paces chat helpers from OMEGA_PROVIDER_RPM even without retries and lets the lead through", async () => {
  const { model, seen } = provider(10, () => undefined);
  let helper = true;
  const chat = withChatProviderPace(model, () => helper, false, { OMEGA_PROVIDER_RPM: "2" }, {});
  const work = Promise.all([chat.generate(ask()), chat.generate(ask()), chat.generate(ask())]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(seen.sent).toBe(2);
  helper = false;
  const lead = chat.generate(ask());
  await vi.advanceTimersByTimeAsync(1000);
  expect(seen.answered).toBe(3);
  await vi.advanceTimersByTimeAsync(61000);
  await Promise.all([lead, work]);
  expect(seen.answered).toBe(4);
});

it("recovers across 16 nested groups after the provider briefly takes only 29 concurrent calls", async () => {
  const start = Date.now();
  const { model, seen } = provider(100, ({ asking }) =>
    Date.now() - start < 100 && asking >= 29 ? 250 : undefined,
  );
  const pace = createProviderPace({ first: 32, most: 32, ratePerMinute: 320 });
  const chat = asTheChat(model, pace);
  const pool = createSocietyRunLimiter(64);
  const units = async () =>
    Array.from({ length: 16 }, (_, i) => ({ id: String(i), subtask: "read" }));
  const common = {
    maxMembers: 16,
    decomposeParallel: units,
    collaborate: async () => {},
    verify: async () => ({ passed: true }),
    circuitBreakerRounds: 1,
  };
  const run = runElasticSociety({
    ...common,
    runLimiter: pool,
    solveMember: async () => {
      const children = await runElasticSociety({
        ...common,
        solveMember: async (_, ctx) => {
          await chat.generate(ask(ctx.signal));
          return "read";
        },
      });
      if (!children.accepted) throw new Error("Child group failed");
      return "joined";
    },
  });
  await vi.advanceTimersByTimeAsync(75);
  expect(pace.places()).toBeLessThan(32);
  await minutes(run, 2);
  expect((await run).accepted).toBe(true);
  expect(seen.answered).toBe(256);
  expect(seen.refused).toBeGreaterThan(0);
  expect(seen.refused / seen.sent).toBeLessThan(0.02);
  expect([pace.places(), pace.asking(), pace.inLine(), pool.active(), pool.waiting()]).toEqual([
    32, 0, 0, 0, 0,
  ]);
  console.info(seen);
});

describe("behind the one-key gateway", () => {
  /** A pace that would let every refused call go out once more, as it does for one that went ahead of others in line. */
  const goesOutAgain = (): ProviderPace => {
    let refused = 0;
    return {
      places: () => 1,
      inAMinute: () => undefined,
      asking: () => 0,
      inLine: () => 0,
      refusal: () => undefined,
      take: async () => ({
        answers: () => undefined,
        over: (error) => error !== undefined && (refused += 1) <= 1,
      }),
    };
  };
  for (const method of ["generate", "stream"] as const)
    it.each([
      ["rate_limit_exceeded", undefined, 1],
      ["rate_limit_exceeded", "true", 1],
      ["not_a_known_code", "false", 1],
      ["rate_limit_exceeded", "false", 2],
    ] as const)(
      `${method}: %s with dispatched %s is sent %i time(s)`,
      async (code, dispatched, sends) => {
        const fetch = vi.fn<typeof globalThis.fetch>(
          async () =>
            new Response(JSON.stringify({ error: { code, message: "too many requests" } }), {
              status: 429,
              headers: {
                "content-type": "application/json",
                ...(dispatched === undefined ? {} : { "x-agentcc-dispatched": dispatched }),
              },
            }),
        );
        const model = createProviderFromModel("futureagi:openai/gpt-4o-mini", {
          env: {
            AGENTCC_API_KEY: "sk-agentcc-pace-public-fixture",
            AGENTCC_BASE_URL: "https://pace.example.invalid/v1",
          },
          fetch,
          retry: false,
        });
        const paced = withProviderPace(ownCopyOf(model), () => true, {}, goesOutAgain());
        const request = {
          agent: { id: "helper", name: "helper", instructions: "", model: model.id },
          messages: [{ role: "user", content: "hello" }],
          tools: [],
          modalities: ["text"],
        } as ModelRequest;
        const call = async (): Promise<void> => {
          if (method === "generate") await paced.generate(request);
          else for await (const _event of paced.stream!(request));
        };
        const error = await call().catch((failure: unknown) => failure);
        expect(isOneKeyFailoverForbidden(error)).toBe(sends === 1);
        expect(fetch).toHaveBeenCalledTimes(sends);
      },
    );
});
