/** Which frames wait for the second, and which are drawn at once. */
import { expect, it, vi } from "vitest";
import { changesTheState, createStatusFrames, VERBOSE_STATUS_FRAME_MS } from "./status-frames.js";

it("draws another branch at once, because a card can stand above it, and numbers once a second", () => {
  expect(changesTheState({ branch: "next" })).toBe(true);
  expect(changesTheState({ usedTokens: 900 })).toBe(false);
});

it("coalesces rapid numeric status updates at custom verbose cadence and flushes before state changes", () => {
  vi.useFakeTimers();
  try {
    const shown: Array<Record<string, unknown>> = [];
    const frames = createStatusFrames((status) => shown.push(status));
    frames.add({ usedTokens: 100 }, VERBOSE_STATUS_FRAME_MS);
    expect(shown).toEqual([{ usedTokens: 100 }]);
    frames.add({ usedTokens: 200 }, VERBOSE_STATUS_FRAME_MS);
    frames.add({ usedTokens: 300 }, VERBOSE_STATUS_FRAME_MS);
    expect(shown).toHaveLength(1);
    vi.advanceTimersByTime(VERBOSE_STATUS_FRAME_MS);
    expect(shown).toEqual([{ usedTokens: 100 }, { usedTokens: 300 }]);
    frames.add({ usedTokens: 400 }, VERBOSE_STATUS_FRAME_MS);
    frames.flush();
    expect(shown).toEqual([{ usedTokens: 100 }, { usedTokens: 300 }, { usedTokens: 400 }]);
    frames.dispose();
  } finally {
    vi.useRealTimers();
  }
});
