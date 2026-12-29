import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentStep, aroundAQuestion, boxHasKeys, mayHandOnNow } from "./keys-at-once.js";
import { questionOnScreen } from "./terminal-input-guard.js";

let leaves: (() => void)[] = [];
let tests = 0;
const wait = (ms: number): void => {
  for (let at = 0; at < ms; at += 100) {
    vi.advanceTimersByTime(100);
    agentStep();
  }
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  vi.advanceTimersByTime((tests += 1) * 100_000); // the made-up clock begins at 0 in each test, and time never goes back
  leaves = [boxHasKeys()];
  wait(1_200);
});
afterEach(() => {
  for (const leave of leaves.splice(0)) leave();
  vi.useRealTimers();
});

describe("a key is handed on in its own turn", () => {
  it.each([
    "a",
    "word and more",
    "é",
    "字",
    "👍",
    "7",
    "?",
    "\x7f",
    "\x1b[A",
    "\x1b[D\x1b[D",
    "\x1b[<64;10;5M\x1b[<65;10;5Mz",
  ])("%j in the message box while many agents work", (read) => {
    expect(mayHandOnNow(read)).toBe(true);
  });

  it.each([
    "\r",
    "\n",
    "\x1b",
    "\t",
    "\x1b[Z",
    "\x03",
    "\x1bb",
    "\x1b[1;5C",
    "\x1b[200~text\x1b[201~",
    "yes\r",
    "a\rb1",
    "\x1b[<0;10;5M",
    "\x1b[<64;10;5",
    "\x1b[",
    "\b",
    "",
  ])("never %j", (read) => {
    expect(mayHandOnNow(read)).toBe(false);
  });

  it("not while a question stands on the screen, and not for a second after it", () => {
    const off = questionOnScreen();
    expect(mayHandOnNow("1")).toBe(false);
    wait(1_200);
    expect(mayHandOnNow("1")).toBe(false);
    off();
    wait(900);
    expect(mayHandOnNow("1")).toBe(false);
    wait(200);
    expect(mayHandOnNow("1")).toBe(true);
  });

  it("not when a question is about to come up", () => {
    aroundAQuestion();
    expect(mayHandOnNow("y")).toBe(false);
  });

  it("not where something else has the keys, and not right after the box has them again", () => {
    leaves.pop()!();
    wait(1_200);
    expect(mayHandOnNow("k")).toBe(false);
    leaves.push(boxHasKeys());
    expect(mayHandOnNow("k")).toBe(false);
    wait(1_200);
    expect(mayHandOnNow("k")).toBe(true);
  });

  it("not when the program stood still: it may have been stopped", () => {
    vi.advanceTimersByTime(300);
    expect(mayHandOnNow("a")).toBe(false);
    expect(mayHandOnNow("b")).toBe(true); // that was a turn
  });

  it("not when no agents work", () => {
    for (let at = 0; at < 5_200; at += 200) {
      vi.advanceTimersByTime(200);
      mayHandOnNow("");
    }
    expect(mayHandOnNow("a")).toBe(false);
  });
});
