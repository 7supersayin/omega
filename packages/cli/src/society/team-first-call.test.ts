import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelProvider, ModelRequest } from "@omega/core";
import { withProviderPace } from "./provider-pace.js";
import { firstCallGoesAhead } from "./team-first-call.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const ask = { agent: { id: "helper" }, messages: [] } as unknown as ModelRequest;
/** Says when each request came, and answers in words after 2 s, whole after 10 s. */
function model() {
  const came: number[] = [];
  const began = Date.now();
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    generate: async () => ({ content: "" }),
    async *stream() {
      came.push(Date.now() - began);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      yield { kind: "model.stream.delta", content: "It" };
      await new Promise((resolve) => setTimeout(resolve, 8_000));
      yield { kind: "model.stream.completed", response: { content: "It" } };
    },
  };
  return { came, provider: withProviderPace(provider, () => true) };
}
const read = async (provider: ModelProvider): Promise<void> => {
  for await (const _event of provider.stream!(ask));
};

it("sends one request of a team ahead, and the others when its answer begins", async () => {
  const { came, provider } = model();
  const all = firstCallGoesAhead(() =>
    Promise.all(Array.from({ length: 16 }, () => read(provider))),
  );
  await vi.advanceTimersByTimeAsync(1_900);
  expect(came).toEqual([0]);
  await vi.advanceTimersByTimeAsync(20_000);
  await all;
  expect(came).toHaveLength(16);
  expect(new Set(came.slice(1))).toEqual(new Set([2_000]));
});

it("holds nobody for a first answer that does not come, and nobody of another team", async () => {
  const sent: number[] = [];
  const silent: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    generate: () => {
      sent.push(Date.now());
      return new Promise(() => {});
    },
  };
  const provider = withProviderPace(silent, () => true);
  firstCallGoesAhead(() => {
    for (let i = 0; i < 5; i += 1) void provider.generate(ask);
  });
  void provider.generate(ask);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(sent).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(sent).toHaveLength(6);
});

it("lets the others go when the first one fails, and one that is ended leaves", async () => {
  let nth = 0;
  const provider = withProviderPace(
    {
      id: "fixture",
      supports: ["text"],
      generate: async () => {
        nth += 1;
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (nth === 1) throw new Error("no");
        return { content: "yes" };
      },
    },
    () => true,
  );
  const end = new AbortController();
  const all = firstCallGoesAhead(() =>
    Promise.allSettled([
      provider.generate(ask),
      provider.generate(ask),
      provider.generate({ ...ask, signal: end.signal }),
    ]),
  );
  end.abort(new Error("stopped"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect((await all).map((one) => one.status)).toEqual(["rejected", "fulfilled", "rejected"]);
});
