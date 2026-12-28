// What `omega runs cost` and `omega runs stats` take from one run's totals when its agent asked others: their calls are in runs that no list has.
import { describe, expect, it } from "vitest";
import { readTotals } from "./runs-cost.js";

const usage = (over: object = {}) => ({
  modelCalls: 2,
  toolCalls: 0,
  tokens: { input: 1000, output: 200, reasoning: 50, total: 1250, reportedCalls: 2 },
  cost: { usd: 0.0056, pricedCalls: 2, unpriced: [] },
  ...over,
});
const totals = (over: object = {}) => ({ runId: "run_1", wallMs: 2200, ...usage(), ...over });
const asked = (over: object = {}) => ({
  runs: 1,
  byModel: [],
  ...usage({ cost: { usd: 0.0043, pricedCalls: 2, unpriced: [] } }),
  ...over,
});
const unread = {
  modelCalls: 2,
  tokens: { input: 0, output: 0, reasoning: 0, total: 0, reportedCalls: 0 },
  cost: {
    usd: null,
    pricedCalls: 0,
    unpriced: [{ model: "house", calls: 2, reason: "no-usage", pricedNow: false }],
  },
};
const unpriced = [{ model: "house", calls: 2, reason: "no-price", pricedNow: false }];

describe("a run whose agent asked others", () => {
  it("counts what they used with its own, and keeps its own time", () => {
    const alone = readTotals(totals(), "run_1")!;
    expect(alone).toMatchObject({
      usd: 5_600_000_000n,
      tokensIn: 1000,
      tokensOut: 250,
      wallMs: 2200,
      incomplete: false,
      unknownUsage: false,
    });
    expect(readTotals(totals({ asked: asked() }), "run_1")).toEqual({
      ...alone,
      usd: 9_900_000_000n,
      tokensIn: 2000,
      tokensOut: 500,
    });
  });

  it("is a lower bound when their calls have no price or no token counts, and unknown only when nothing is known", () => {
    const half = readTotals(
      totals({ asked: asked({ cost: { usd: null, pricedCalls: 0, unpriced } }) }),
      "run_1",
    )!;
    expect(half).toMatchObject({ usd: 5_600_000_000n, incomplete: true, unknownUsage: false });
    expect(half.unpriced.map(({ model, calls }) => [model, calls])).toEqual([["house", 2]]);
    expect(readTotals(totals({ asked: asked(unread) }), "run_1")).toMatchObject({
      usd: 5_600_000_000n,
      incomplete: true,
      unknownUsage: false,
    });
    expect(readTotals(totals({ ...unread, asked: asked(unread) }), "run_1")).toMatchObject({
      usd: null,
      incomplete: true,
      unknownUsage: true,
    });
    // The agent itself called no model: what is known is what the others say.
    const none = {
      modelCalls: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, reportedCalls: 0 },
      cost: { usd: null, pricedCalls: 0, unpriced: [] },
    };
    expect(readTotals(totals({ ...none, asked: asked() }), "run_1")).toMatchObject({
      usd: 4_300_000_000n,
      incomplete: false,
      unknownUsage: false,
    });
    expect(readTotals(totals({ ...none, asked: asked(unread) }), "run_1")).toMatchObject({
      usd: null,
      unknownUsage: true,
    });
  });

  it("is not read at all when that part is not one", () => {
    for (const wrong of [
      null,
      7,
      {},
      asked({ tokens: {} }),
      asked({ cost: { usd: "1", unpriced: [] } }),
    ])
      expect(readTotals(totals({ asked: wrong }), "run_1")).toBeUndefined();
  });
});
