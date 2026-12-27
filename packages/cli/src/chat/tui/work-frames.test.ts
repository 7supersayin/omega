import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkFrames, WORK_FRAME_MS } from "./work-frames.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const start = () => {
  const shown: string[] = [];
  const frames = createWorkFrames(() => Date.now());
  return {
    shown,
    frames,
    add: (key: string, what = key) => frames.add(key, () => shown.push(what)),
  };
};

it("shows a few steps one by one, at once", () => {
  const { shown, add } = start();
  for (let step = 0; step < 12; step += 1) {
    add(`step ${step}`);
    expect(shown).toHaveLength(step + 1);
    vi.advanceTimersByTime(250);
  }
});

it("puts many together, in their order, the later one of the same step in its place", () => {
  const { shown, add } = start();
  for (let step = 0; step < 5; step += 1) add(`step ${step}`);
  add("a", "a runs");
  add("b", "b runs");
  add("a", "a is done");
  expect(shown).toHaveLength(5);
  vi.advanceTimersByTime(WORK_FRAME_MS);
  expect(shown.slice(5)).toEqual(["a is done", "b runs"]);
});

it("shows what waits when something comes that must not be ahead of it, and nothing after its end", () => {
  const { shown, frames, add } = start();
  for (let step = 0; step < 7; step += 1) add(`step ${step}`);
  frames.flush();
  expect(shown).toHaveLength(7);
  add("late");
  frames.dispose();
  vi.advanceTimersByTime(1_000);
  expect(shown).toHaveLength(7);
});
