import { describe, expect, it } from "vitest";
import { boxNote, keptMessages } from "./box-words.js";
import { wholeParts } from "./components/surface/WriteBox.js";
import { createTuiTurnQueue, type WaitingLine } from "./turn-queue.js";

const line = (words: string, isHeld = false): WaitingLine => ({ line: words, isHeld });
const said = (waiting: readonly WaitingLine[], rows = 40): readonly string[] =>
  keptMessages(waiting, rows).map(({ when, words }) => `${when}| ${words}`);

describe("the messages that wait in the box", () => {
  it("say when each goes out, and one from an earlier day that it does not go alone", () => {
    expect(said([line("and check\n  the tax file"), line("run the tests again")])).toEqual([
      "goes out next| and check the tax file",
      "then| run the tests again",
    ]);
    expect(said([line("old", true), line("new")])).toEqual([
      "from last time| old",
      "goes out next| new",
    ]);
  });

  it("are never more rows than there is room for, and the last row never stands for one message", () => {
    const many = ["a", "b", "c", "d", "e"].map((words) => line(words));
    expect(said(many.slice(0, 4))).toHaveLength(4);
    expect(said(many)).toEqual([
      "goes out next| a",
      "then| b",
      "then| c",
      "and 2 more · /queue: all of them| ",
    ]);
    expect(said(many.slice(0, 2), 16)).toEqual(["goes out next| a", "then| b"]);
    expect(said(many.slice(0, 3), 12)).toEqual(["3 messages wait, next:| a"]);
    expect(said([line("a")], 12)).toEqual(["goes out next| a"]);
  });

  it("keep a pasted text as one word", () => {
    const queue = createTuiTurnQueue();
    queue.add("line 1\nline 2\nwhat is this?", "[300 pasted lines] what is this?");
    expect(queue.lines()).toEqual([{ line: "[300 pasted lines] what is this?", isHeld: false }]);
  });
});

describe("the last row of the box", () => {
  it("says what Enter does while Omega works, and only what works then", () => {
    expect(boxNote({ waiting: [], isBusy: true, takesWordsNow: true })).toEqual({
      written: "Enter: after this · Ctrl+S: send it now",
    });
    expect(boxNote({ waiting: [], isBusy: true, takesWordsNow: false })).toEqual({
      written: "Enter: after this",
    });
    expect(boxNote({ waiting: [], isBusy: false, takesWordsNow: true })).toEqual({});
  });

  it("says how to get a waiting message back", () => {
    const words = (waiting: readonly WaitingLine[], isBusy: boolean) =>
      boxNote({ waiting, isBusy, takesWordsNow: true }).empty;
    expect(words([line("a")], true)).toBe("Up: change it · Ctrl+S: send it now");
    expect(words([line("a"), line("b")], true)).toBe(
      "Up: change the last one · Ctrl+S: send it now · /queue: all of them",
    );
    expect(words([line("a", true)], false)).toBe("Up: change it");
    // Where the rows above name /queue, it is not said twice; in the lowest window only one message stands there, and it is said here.
    const five = ["a", "b", "c", "d", "e"].map((one) => line(one));
    const inWindow = (rows: number) =>
      boxNote({ waiting: five, isBusy: true, takesWordsNow: true, rows }).empty;
    expect(inWindow(20)).toBe("Up: change the last one · Ctrl+S: send it now");
    expect(inWindow(12)).toContain("/queue: all of them");
  });

  it("drops its last part, never half a word, where there is no room", () => {
    expect(wholeParts("Enter: after this · Ctrl+S: send it now", 30)).toBe("Enter: after this");
    expect(wholeParts("Enter: after this", 5)).toBe("Enter: after this");
  });
});
