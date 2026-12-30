/** Swarms that work at the same time under one cost limit (`--max-budget-usd`). The model is made up, its prices are the list's. */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelProvider, ModelRequest, ModelResponse } from "@omega/core";
import { describe, expect, it } from "vitest";
import { ChatHardBudgetExceededError, createChatHardBudgetController } from "./hard-budget.js";

const MODEL = "gpt-4o-mini";
/** Its list price: $0.15 and $0.60 for a million tokens. */
const usdOf = (inputTokens: number, outputTokens: number): number =>
  (inputTokens * 0.15 + outputTokens * 0.6) / 1_000_000;
/** What the made-up provider says a request is at most. */
const INPUT = 10_000;
const SHORTEST_USD = usdOf(INPUT, 1_024);

const requestOf = (more: Partial<ModelRequest> = {}): ModelRequest => ({
  agent: { id: "a", name: "A", instructions: "", model: MODEL, tools: [] },
  messages: [{ role: "user", content: "work" }],
  tools: [],
  modalities: ["text"],
  ...more,
});

interface Out {
  readonly request: ModelRequest;
  /** Ends the call with so many tokens written; without a number it used all that it was allowed. */
  readonly end: (outputTokens?: number) => void;
  readonly fail: (error: unknown) => void;
}

function chat(budgetUsd: number | undefined, leaf: Partial<ModelProvider> = {}) {
  const agents = new AsyncLocalStorage<true>();
  const budget = createChatHardBudgetController({
    budgetUsd,
    getContext: () => ({ providerId: MODEL, model: MODEL }),
    isAgent: () => agents.getStore() === true,
  });
  const out: Out[] = [];
  let most = 0;
  const provider = budget.wrapProvider({
    id: MODEL,
    supports: ["text"],
    honorsMaxOutputTokens: true,
    hardBudget: { estimateInputTokens: () => INPUT },
    generate: async (request) =>
      new Promise<ModelResponse>((resolve, reject) => {
        const over = (act: () => void) => () => {
          out.splice(out.indexOf(call), 1);
          act();
        };
        const call: Out = {
          request,
          end: (outputTokens = request.maxOutputTokens ?? 0) =>
            over(() => resolve({ content: "ok", usage: { inputTokens: INPUT, outputTokens } }))(),
          fail: (error) => over(() => reject(error))(),
        };
        out.push(call);
        most = Math.max(most, out.length);
        request.signal?.addEventListener("abort", () => call.fail(request.signal!.reason), {
          once: true,
        });
      }),
    ...leaf,
  } as ModelProvider);
  const ask = async (more?: Partial<ModelRequest>) => provider.generate(requestOf(more));
  return {
    budget,
    provider,
    out,
    most: () => most,
    /** A call of the chat itself, and one of an agent. */
    ask,
    agent: async (more?: Partial<ModelRequest>) => agents.run(true, async () => ask(more)),
    inAgent: <T>(work: () => T): T => agents.run(true, work),
  };
}
const soon = async (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const settle = async (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => "done",
    (error: unknown) => error,
  );

describe("two swarms under one cost limit", () => {
  it("work at the same time and never spend more than the limit, whatever their calls cost", async () => {
    for (let round = 0; round < 40; round += 1) {
      // From one call at a time to more than all eight agents need at once.
      const limit = 0.005 + round * 0.002;
      const t = chat(limit);
      const swarmsAtWork = new Set<string>();
      let isSideBySide = false;
      let refused = 0;
      // Eight agents, four in each swarm, that ask again and again until nothing more goes out.
      const agent = async (swarm: string): Promise<void> => {
        for (;;) {
          const answer = settle(
            t.agent({ messages: [{ role: "user", content: swarm }], maxOutputTokens: 30_000 }),
          );
          const end = await answer;
          if (end !== "done") {
            expect(end).toBeInstanceOf(ChatHardBudgetExceededError);
            refused += 1;
            return;
          }
        }
      };
      const all = Promise.all(
        ["one", "two"].flatMap((swarm) => [1, 2, 3, 4].map(() => agent(swarm))),
      );
      let isOver = false;
      void all.then(() => (isOver = true));
      let seed = round + 1;
      const random = (): number => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
      for (let turn = 0; !isOver; turn += 1) {
        expect(turn).toBeLessThan(20_000);
        await soon();
        swarmsAtWork.clear();
        for (const { request } of t.out) swarmsAtWork.add(String(request.messages[0]!.content));
        isSideBySide ||= swarmsAtWork.size === 2;
        const next = t.out[Math.floor(random() * t.out.length)];
        // One in three uses all that it was allowed.
        next?.end(
          random() < 0.34 ? undefined : Math.floor(random() * next.request.maxOutputTokens!),
        );
      }
      // As soon as there is room for more calls than one swarm has agents, both are out together.
      if (limit > 5 * usdOf(INPUT, 8_192)) expect(isSideBySide).toBe(true);
      expect(refused).toBe(8);
      expect(t.budget.spentUsd()).toBeLessThanOrEqual(limit);
      // And no more is left than what one more call could have cost.
      expect(limit - t.budget.spentUsd()).toBeLessThan(SHORTEST_USD);
    }
  });

  it("take turns where only one of their calls fits, and nobody waits for ever", async () => {
    const t = chat(SHORTEST_USD * 1.5);
    const calls = [t.agent(), t.agent(), t.agent()].map(settle);
    await soon();
    expect(t.out).toHaveLength(1);
    t.out[0]!.end(0);
    await soon();
    // What the first one did not use is there for the next one: nothing for its answer has been spent.
    expect(await calls[1]).toBeInstanceOf(ChatHardBudgetExceededError);
    expect(await calls[2]).toBeInstanceOf(ChatHardBudgetExceededError);
    expect(t.budget.spentUsd()).toBeLessThanOrEqual(SHORTEST_USD * 1.5);
  });

  it("a call that waits goes out when another one has ended, with the room that is left", async () => {
    const limit = usdOf(INPUT, 8_192) + usdOf(INPUT, 500);
    const t = chat(limit);
    const first = settle(t.agent({ maxOutputTokens: 8_192 }));
    const second = settle(t.agent({ maxOutputTokens: 8_192 }));
    await soon();
    expect(t.out.map(({ request }) => request.maxOutputTokens)).toEqual([8_192]);
    t.out[0]!.end(2_000);
    expect(await first).toBe("done");
    await soon();
    const [next] = t.out;
    expect(next!.request.maxOutputTokens).toBeLessThan(8_192);
    expect(next!.request.maxOutputTokens).toBeGreaterThanOrEqual(1_024);
    next!.end();
    expect(await second).toBe("done");
    expect(t.budget.spentUsd()).toBeLessThanOrEqual(limit);
  });

  it("is refused before it is sent when it would not fit alone, in words that say why", async () => {
    const t = chat(SHORTEST_USD * 0.9);
    const error = await settle(t.agent());
    expect(error).toBeInstanceOf(ChatHardBudgetExceededError);
    expect((error as Error).message).toMatch(
      /^Too little is left of the cost limit \(\$0\.00 of \$0\.0019 used\): the next call of an agent can cost \$0\.0021, so it was not sent\. To go on, start again with a higher limit: --max-budget-usd 0\.0038$/u,
    );
    expect(t.most()).toBe(0);
    // The chat itself still answers: its last call may go over the limit, as before.
    const own = settle(t.ask());
    await soon();
    expect(t.out).toHaveLength(1);
    expect(t.out[0]!.request.maxOutputTokens).toBeUndefined();
    t.out[0]!.end(0);
    expect(await own).toBe("done");
  });

  it("a higher limit lets those go that wait", async () => {
    const t = chat(SHORTEST_USD * 1.5);
    const calls = [t.agent(), t.agent()].map(settle);
    await soon();
    expect(t.out).toHaveLength(1);
    expect(t.budget.setBudget(1)).toBeUndefined();
    await soon();
    expect(t.out).toHaveLength(2);
    for (const one of [...t.out]) one.end(1);
    expect(await Promise.all(calls)).toEqual(["done", "done"]);
  });

  it("one that is stopped while it waits leaves the line, and the next one goes", async () => {
    const t = chat(usdOf(INPUT, 1_100) * 2.5);
    const stop = new AbortController();
    const first = settle(t.agent({ maxOutputTokens: 1_100 }));
    const other = settle(t.agent({ maxOutputTokens: 1_100 }));
    const stopped = settle(t.agent({ maxOutputTokens: 1_100, signal: stop.signal }));
    const last = settle(t.agent({ maxOutputTokens: 1_100 }));
    await soon();
    expect(t.out).toHaveLength(2);
    stop.abort(new Error("Esc"));
    expect(await stopped).toMatchObject({ message: "Esc" });
    // Both that are out end: then there is room for one more, and it is the one behind the one that left.
    t.out[0]!.end(0);
    t.out[0]!.end(0);
    expect(await Promise.all([first, other])).toEqual(["done", "done"]);
    await soon();
    expect(t.out).toHaveLength(1);
    t.out[0]!.end(0);
    expect(await last).toBe("done");
  });
});

describe("a call that broke off", () => {
  it("keeps its room when it may be on the bill, and gives it back when it was refused", async () => {
    const limit = SHORTEST_USD * 2.5;
    const stop = new AbortController();
    const t = chat(limit);
    const broken = settle(t.agent({ maxOutputTokens: 1_024, signal: stop.signal }));
    await soon();
    stop.abort(new Error("stopped"));
    await broken;
    expect(t.budget.spentUsd()).toBe(0);
    const second = settle(t.agent({ maxOutputTokens: 1_024 }));
    await soon();
    t.out[0]!.end();
    expect(await second).toBe("done");
    const third = (await settle(t.agent({ maxOutputTokens: 1_024 }))) as Error;
    expect(third.message).toContain("and up to $0.0021 for calls that broke off");

    const again = chat(limit);
    for (let tries = 0; tries < 5; tries += 1) {
      const refused = settle(again.agent({ maxOutputTokens: 1_024 }));
      await soon();
      again.out[0]!.fail(Object.assign(new Error("slow down"), { status: 429 }));
      expect(await refused).toMatchObject({ status: 429 });
    }
    const after = settle(again.agent({ maxOutputTokens: 1_024 }));
    await soon();
    again.out[0]!.end();
    expect(await after).toBe("done");
  });

  it("counts a stream that nobody reads to its end", async () => {
    const t = chat(SHORTEST_USD * 1.5, {
      async *stream() {
        yield { kind: "model.stream.delta", content: "a" };
        yield { kind: "model.stream.delta", content: "b" };
      },
    });
    await t.inAgent(async () => {
      for await (const _ of t.provider.stream!(requestOf())) break;
    });
    expect(await settle(t.agent())).toBeInstanceOf(ChatHardBudgetExceededError);
  });
});

describe("other calls", () => {
  it("on a route that takes no output limit an agent's call goes unchanged, and alone where it might not fit", async () => {
    const t = chat(0.05, { honorsMaxOutputTokens: false });
    const calls = [t.agent(), t.agent()].map(settle);
    await soon();
    expect(t.out).toHaveLength(1);
    expect(t.out[0]!.request).not.toHaveProperty("maxOutputTokens");
    t.out[0]!.end(10);
    await soon();
    expect(t.out).toHaveLength(1);
    t.out[0]!.end(10);
    expect(await Promise.all(calls)).toEqual(["done", "done"]);

    const roomy = chat(5, { honorsMaxOutputTokens: false });
    const both = [roomy.agent(), roomy.agent()].map(settle);
    await soon();
    expect(roomy.out).toHaveLength(2);
    for (const one of [...roomy.out]) one.end(1);
    expect(await Promise.all(both)).toEqual(["done", "done"]);
  });

  it("the chat itself is answered at once while agents work, and still after they have used up the rest", async () => {
    const t = chat(0.05);
    const first = settle(t.ask());
    await soon();
    t.out[0]!.end(100);
    expect(await first).toBe("done");
    let isOver = false;
    const agents = Promise.all(
      Array.from({ length: 6 }, async () => {
        while ((await settle(t.agent())) === "done");
      }),
    ).then(() => (isOver = true));
    for (let turn = 0; !isOver; turn += 1) {
      expect(turn).toBeLessThan(1_000);
      await soon();
      if (turn % 5 === 0) {
        const own = settle(t.ask({ messages: [{ role: "user", content: "the chat" }] }));
        await soon();
        // It never stands in the line.
        const mine = t.out.find(({ request }) => request.messages[0]!.content === "the chat");
        expect(mine).toBeDefined();
        mine!.end(0);
        expect(await own).toBe("done");
      }
      t.out[0]?.end();
    }
    await agents;
    expect(t.budget.spentUsd()).toBeLessThanOrEqual(0.05);
    const last = settle(t.ask());
    await soon();
    t.out[0]!.end(500);
    expect(await last).toBe("done");
  });

  it("the chat itself stands in front of the agents that wait", async () => {
    const t = chat(usdOf(INPUT, 8_192) * 1.2);
    const agents = [t.agent(), t.agent()].map(settle);
    await soon();
    expect(t.out).toHaveLength(1);
    const own = settle(t.ask({ messages: [{ role: "user", content: "the chat" }] }));
    await soon();
    expect(t.out).toHaveLength(1);
    t.out[0]!.end(0);
    await soon();
    expect(t.out[0]!.request.messages[0]!.content).toBe("the chat");
    t.out[0]!.end(0);
    expect(await own).toBe("done");
    await soon();
    for (const one of [...t.out]) one.end(0);
    await Promise.all(agents);
  });

  it("without a limit nothing is held and no request is changed", async () => {
    const t = chat(undefined);
    const calls = Array.from({ length: 20 }, () => settle(t.agent()));
    await soon();
    expect(t.out).toHaveLength(20);
    expect(t.out.every(({ request }) => request.maxOutputTokens === undefined)).toBe(true);
    for (const one of [...t.out]) one.end(1);
    await Promise.all(calls);
  });
});
