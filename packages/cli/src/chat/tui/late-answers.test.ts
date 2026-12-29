import { afterEach, describe, expect, it, vi } from "vitest";
import {
  answersCame,
  answersDue,
  awaitsAnswers,
  forgetAnswers,
  hearOutTerminal,
} from "./late-answers.js";

const ESC = "\u001b";
const CLOSING = `${ESC}[?62;22c`;
const COLOUR = `${ESC}]11;rgb:1c1c/1c1c/1c1c`;
const PLACES = `${ESC}[3;1R${ESC}[3;4R${ESC}[12;80R`;

afterEach(() => {
  vi.useRealTimers();
  forgetAnswers();
});

/** What is left for the shell of all that the terminal says, and whether anybody listened. */
function left(says: string, begun?: string): string | undefined {
  let rest: string | undefined;
  hearOutTerminal(begun, (isLast) => {
    const signs = [...says];
    while (signs.length > 0 && !isLast(signs.shift()!));
    rest = signs.join("");
  });
  return rest;
}

describe("answers that come while the program ends", () => {
  it.each([
    ["with BEL at its end", `${PLACES}${COLOUR}\u0007${CLOSING}`],
    ["with ST at its end", `${COLOUR}${ESC}\\${CLOSING}`],
    ["with the 8-bit end", `${COLOUR}\u009c${CLOSING}`],
    ["without a colour", CLOSING],
    ["with a name before it", `${ESC}P>|a terminal(1.0)${ESC}\\${CLOSING}`],
  ])("are read to the last one, %s, and nothing behind it", (_how, says) => {
    answersDue();
    expect(left(`${says}ls\r`)).toBe("ls\r");
    expect(awaitsAnswers()).toBe(false);
  });

  it("go on where another reader stopped", () => {
    answersDue();
    expect(left(`c/1c1c\u0007${CLOSING}ls`, `typed${ESC}]11;rgb:1c1c/1c1`)).toBe("ls");
    answersDue();
    expect(left("2;22cls", `${ESC}[?6`)).toBe("ls");
  });

  it("are heard for each question that is out", () => {
    answersDue();
    answersDue();
    expect(left(`${CLOSING}${COLOUR}\u0007${CLOSING}ls`)).toBe("ls");
    answersDue();
    answersDue();
    answersCame();
    expect(left(`${CLOSING}ls`)).toBe("ls");
  });

  it("are read past what a person presses in between, such as Ctrl+C once more", () => {
    answersDue();
    expect(left(`${PLACES}\u0003${COLOUR}\u0007\u001b[A\u0003${CLOSING}ls`)).toBe("ls");
  });

  it("are asked for once only", () => {
    answersDue();
    expect(left(CLOSING)).toBe("");
    expect(left("ls")).toBeUndefined();
  });

  it("a signal is still heard when all is said, and a program that ends itself goes first", () => {
    const ends = vi.spyOn(process, "kill").mockReturnValue(true);
    answersDue();
    answersCame();
    const heard = process.listenerCount("SIGTERM");
    const screen = vi.fn();
    process.on("SIGTERM", screen);
    process.emit("SIGTERM", "SIGTERM");
    expect([screen.mock.calls.length, ends.mock.calls.length]).toEqual([1, 0]);
    expect(process.listenerCount("SIGTERM"), "it has gone, so that nobody waits for it").toBe(
      heard,
    );
    process.off("SIGTERM", screen);
    ends.mockRestore();
  });

  it("are not waited for when all is said, when nobody asked, and long after the question", () => {
    expect(left("ls")).toBeUndefined();
    answersDue();
    answersCame();
    expect(left("ls")).toBeUndefined();
    vi.useFakeTimers({ toFake: ["performance"] });
    answersDue();
    vi.advanceTimersByTime(1_900);
    expect(awaitsAnswers()).toBe(true);
    vi.advanceTimersByTime(200);
    expect(left("ls")).toBeUndefined();
  });
});
