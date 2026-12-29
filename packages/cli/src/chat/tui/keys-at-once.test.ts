import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentStep, aroundAQuestion, boxHasKeys, commandPrinted, mayHandOnNow } from "./keys-at-once.js";
import { questionOnScreen } from "./terminal-input-guard.js";

let leaves: (() => void)[] = [];
let tests = 0;
const wait = (ms: number, works: () => void = agentStep): void => {
  for (let at = 0; at < ms; at += 100) {
    vi.advanceTimersByTime(100);
    works();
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

  it("not when nothing works", () => {
    wait(5_200, () => mayHandOnNow(""));
    expect(mayHandOnNow("a")).toBe(false);
  });
});

describe("while a command prints without pause and no agent works", () => {
  beforeEach(() => {
    wait(5_200, () => mayHandOnNow("")); // the agents of above are done
    expect(mayHandOnNow("a")).toBe(false);
    wait(1_200, commandPrinted);
  });

  it.each(["a", "word and more", "é", "字", "\x7f", "\x1b[A", "\x1b[<64;10;5M"])("%j is handed on in its own turn", (read) => {
    expect(mayHandOnNow(read)).toBe(true);
  });

  it.each(["\r", "\x1b", "\t", "\x03", "\x13", "\x1bb", "\x1b[200~text\x1b[201~", "yes\r", ""])("%j never is", (read) => {
    expect(mayHandOnNow(read)).toBe(false);
  });

  it("not while a question stands on the screen, for a second after it, or when one is about to come up", () => {
    const off = questionOnScreen();
    wait(1_200, commandPrinted);
    expect(mayHandOnNow("1")).toBe(false);
    off();
    wait(900, commandPrinted);
    expect(mayHandOnNow("1")).toBe(false);
    wait(200, commandPrinted);
    expect(mayHandOnNow("1")).toBe(true);
    aroundAQuestion();
    expect(mayHandOnNow("1")).toBe(false);
  });

  it("not where something else than the message box has the keys", () => {
    leaves.pop()!();
    wait(1_200, commandPrinted);
    expect(mayHandOnNow("k")).toBe(false);
  });

  it("not after the program stood still, also when output comes before the key that was typed meanwhile", () => {
    vi.advanceTimersByTime(300);
    expect(mayHandOnNow("a")).toBe(false);
    commandPrinted();
    expect(mayHandOnNow("b")).toBe(false);
    for (let n = 0; n < 10; n += 1) commandPrinted(); // what had gathered comes at once
    expect(mayHandOnNow("c")).toBe(false);
    wait(300, commandPrinted);
    expect(mayHandOnNow("d")).toBe(true);
  });

  it("the step of an agent right after a stop does not hide it either", () => {
    vi.advanceTimersByTime(300);
    agentStep();
    commandPrinted();
    expect(mayHandOnNow("a")).toBe(false);
  });

  it("not once the command is done, and not for one that prints a line now and then", () => {
    wait(1_200, () => {});
    expect(mayHandOnNow("a")).toBe(false);
    for (let n = 0; n < 20; n += 1) {
      vi.advanceTimersByTime(300);
      commandPrinted();
      expect(mayHandOnNow("a")).toBe(false);
    }
  });
});
