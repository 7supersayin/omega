import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createKeyPainter } from "./key-painter.js";

/** A screen on which a frame takes `cost` ms. `at`: when each frame began. */
function screen(cost: number) {
  let clock = 0;
  const at: number[] = [];
  const painter = createKeyPainter(
    () => {
      at.push(clock);
      clock += cost;
    },
    () => clock,
  );
  return {
    painter,
    at,
    /** The time goes on, for the clock and for the timers. */
    pass: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(0);
      for (let gone = 0; gone < ms; gone += 1) {
        clock += 1;
        await vi.advanceTimersByTimeAsync(1);
      }
    },
  };
}

describe("createKeyPainter", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("draws once for all keys of one read, and once more for what React did in the next turn", async () => {
    const { painter, at, pass } = screen(0);
    painter.keyCame();
    painter.keyCame();
    painter.keyCame();
    expect(at).toEqual([]);
    await pass(0);
    expect(at).toHaveLength(2);
  });

  it("draws the next key as soon as it comes", async () => {
    const { painter, at, pass } = screen(0);
    painter.keyCame();
    await pass(5);
    painter.keyCame();
    await pass(5);
    expect(at).toEqual([0, 0, 5, 5]);
  });

  it("takes at most half of the time for frames that are dear", async () => {
    const { painter, at, pass } = screen(20);
    for (let key = 0; key < 100; key += 1) {
      painter.keyCame();
      await pass(5);
    }
    expect(at.length).toBeGreaterThan(5);
    for (const [index, begun] of at.entries()) {
      if (index > 0) expect(begun - at[index - 1]!).toBeGreaterThanOrEqual(40);
    }
  });

  it("draws nothing any more after the end", async () => {
    const { painter, at, pass } = screen(20);
    painter.keyCame();
    painter.stop();
    painter.keyCame();
    await pass(100);
    expect(at).toEqual([]);
  });
});
