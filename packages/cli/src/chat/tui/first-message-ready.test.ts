import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as helpers from "../approval-orchestration.js";
import { getReadyForFirstMessage, wordPieces } from "./first-message-ready.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("getting ready for the first message", () => {
  it("reads everyday sentences with the functions of a message, and no words of a person", async () => {
    const asked = vi.spyOn(helpers, "helpersRequested");
    getReadyForFirstMessage({ isOver: () => false });
    expect(asked).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(asked.mock.calls.map(([text]) => text)).toEqual([
      "What does this project do, and how do I run its tests?",
      "Please fix the bug in src/app.ts, then run the tests again.",
      "What does this project do, and how do I run its tests?",
      "Please fix the bug in src/app.ts, then run the tests again.",
    ]);
  });

  it("does one piece at a time, so that a pressed key does not wait for all of them", async () => {
    const done: string[] = [];
    getReadyForFirstMessage({
      isOver: () => false,
      more: [() => done.push("a"), () => done.push("b")],
      pauseMs: 10,
    });
    await vi.advanceTimersByTimeAsync(10 * (wordPieces().length + 1));
    expect(done).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toEqual(["a", "b"]);
  });

  it("stops when a message is on its way, and goes on after a piece that fails", async () => {
    let over = false;
    const done: string[] = [];
    getReadyForFirstMessage({
      isOver: () => over,
      more: [
        () => {
          throw new Error("no");
        },
        () => done.push("after the failure"),
        () => (over = true),
        () => done.push("too late"),
      ],
    });
    await vi.runAllTimersAsync();
    expect(done).toEqual(["after the failure"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
