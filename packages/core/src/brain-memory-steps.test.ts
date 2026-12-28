import { describe, expect, it } from "vitest";
import { BrainMemoryBackend, lexicalSimilarityPort } from "./brain-memory.js";
import { createIntrinsicCuriosityEngine, type WorldModel } from "./intrinsic-curiosity.js";
import { behaviorEmbeddingFor } from "./runtime-curiosity.js";

/** A run asks its memory at every step with the same question, and adds one entry for each step. */
function memoryThatCounts(entries: number) {
  const asked = { count: 0 };
  let now = 1_000_000;
  const memory = new BrainMemoryBackend({
    now: () => now,
    similarity: {
      id: "counts",
      similarity: (query, text) => {
        asked.count += 1;
        return lexicalSimilarityPort.similarity(query, text);
      },
    },
  });
  const add = async (at: number) => {
    now += 1_000;
    await memory.store({
      id: `e${at}`,
      content: `Turn ${at}: read module ${at % 7} of the price form`,
      tags: [`t${at % 11}`],
      importance: (at % 5) / 5,
    });
  };
  return {
    asked,
    memory,
    add,
    later: () => {
      now += 60_000;
    },
    fill: async () => {
      for (let at = 0; at < entries; at += 1) await add(at);
    },
  };
}

describe("recall in a run of many steps", () => {
  it("compares the question only with entries that are new", async () => {
    const { asked, memory, add, fill } = memoryThatCounts(300);
    await fill();
    await memory.retrieve("move the price form", 5);
    expect(asked.count).toBe(300);
    await add(300);
    await memory.retrieve("move the price form", 5);
    expect(asked.count).toBe(301);
    await memory.retrieve("another question", 5);
    expect(asked.count).toBe(602);
  });

  it("compares again when an entry is replaced", async () => {
    const { memory, fill } = memoryThatCounts(20);
    await fill();
    await memory.retrieve("zebra crossing", 3);
    await memory.store({ id: "e4", content: "zebra crossing", importance: 1 });
    expect((await memory.retrieve("zebra crossing", 1))[0]?.id).toBe("e4");
  });

  it("gives the hits of a full sort: the same ones, in the same order, with the same numbers", async () => {
    const { memory, later, fill } = memoryThatCounts(200);
    await fill();
    for (const k of [1, 3, 7, 50, 200, 500]) {
      later();
      const all = (await memory.retrieve("read module 3 of the price form", 10_000)).map(
        ({ id, score }) => ({ id, score }),
      );
      // Asking writes associations between the hits, so the smaller question is put to a copy of the same state.
      const sorted = [...all].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
      expect(all).toEqual(sorted);
      const copy = new BrainMemoryBackend({ now: () => 9_000_000 });
      const other = new BrainMemoryBackend({ now: () => 9_000_000 });
      const state = await memory.exportState();
      await copy.importState(state);
      await other.importState(state);
      expect(await copy.retrieve("read module 3", k)).toEqual(
        (await other.retrieve("read module 3", 10_000)).slice(0, k),
      );
    }
  });
});

describe("novelty in a run of many steps", () => {
  it("does not sort everything the run has done to find the three nearest", () => {
    const engine = createIntrinsicCuriosityEngine({
      enabled: true,
      budget: { maxExperimentsPerTick: 1 },
      baseSeed: 42,
    });
    const worldModel: WorldModel = {
      beliefs: [],
      predict: () => ({ prediction: "same", nll: 5 }),
      incorporate: () => ({ nllBefore: 5, nllAfter: 4 }),
    };
    const longest = { length: 0 };
    const sort = Array.prototype.sort;
    const tick = (at: number) =>
      engine.tick({
        worldModel,
        regionKey: `r${at % 3}`,
        observedError: 0.5,
        behaviorEmbedding: behaviorEmbeddingFor(`file_read:${at}`),
      });
    for (let at = 0; at < 200; at += 1) tick(at);
    Array.prototype.sort = function (this: unknown[], ...compare: []) {
      longest.length = Math.max(longest.length, this.length);
      return sort.apply(this, compare);
    };
    try {
      tick(200);
    } finally {
      Array.prototype.sort = sort;
    }
    expect(longest.length).toBeLessThan(200);
  });
});
