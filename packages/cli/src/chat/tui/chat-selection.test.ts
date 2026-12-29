import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatSelection, type MarkedChat } from "./chat-selection.js";
import type { DrawnRows } from "./drawn-text.js";

/** A chat of one message that begins in the first row of the terminal. */
function chatOf(...first: readonly string[]) {
  let rows = first;
  const drawn = (): DrawnRows => rows.map((text) => [{ x: 1, text, goesOn: false }]);
  const said: string[] = [];
  const chat: MarkedChat = {
    pointAt: (row) => ({ id: "a", row }),
    window: () => ({ top: 0, rows: rows.length }),
    drawn: () => ["a"],
    textOf: () => drawn(),
    order: () => 0,
    between: () => ["a"],
    scrollBy: () => false,
    hold: () => {},
    repaint: () => {},
    copy: () => ["Copied"],
    columns: () => 40,
    foundMoved: (from, to) => said.push(`moved ${from.row}:${from.col}-${to.col}`),
    foundLost: () => said.push("lost"),
    rests: (isResting) => said.push(isResting ? "rests" : "moves"),
  };
  const selection = new ChatSelection(chat);
  return {
    selection,
    said,
    becomes: (...now: readonly string[]) => {
      rows = now;
      return selection.stay();
    },
    /** The words that are shown reversed. */
    lit: () =>
      [
        ...selection
          .paint(rows.map((row) => ` ${row}`).join("\n"))
          // biome-ignore lint/suspicious/noControlCharactersInRegex: the code for reversed words is looked for
          .matchAll(/\u001B\[7m(.*?)\u001B\[27m/gu),
      ]
        .map(([, words]) => words)
        .join("|"),
  };
}

describe("found words while the text above them changes", () => {
  it("go along with their text, and light up no other words when they are gone", () => {
    const { selection, said, becomes, lit } = chatOf("one line", "the pear is here", "more");
    selection.showFound({ id: "a", row: 1, col: 5 }, { id: "a", row: 1, col: 8 });
    expect(lit()).toBe("pear");
    expect(becomes("one", "line", "the pear is here", "more")).toBe(1);
    expect(lit()).toBe("pear");
    expect(said).toEqual(["moved 2:5-8"]);
    expect(becomes("quite", "other", "words stand here", "now")).toBe(0);
    expect(lit()).toBe("");
    expect(said).toEqual(["moved 2:5-8", "lost"]);
    becomes("and", "again", "other words here", "now");
    expect(said).toHaveLength(2);
  });
});

describe("a button that is held", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says when the pointer has rested for two seconds, and when it moves again; nothing after the button is up", () => {
    const { selection, said } = chatOf("one line", "the pear is here");
    const mouse = (kind: "press" | "drag" | "release", col: number) =>
      selection.mouse({ kind, button: "left", col, row: 2 } as never);
    mouse("press", 6);
    vi.advanceTimersByTime(1500);
    mouse("drag", 8);
    vi.advanceTimersByTime(1500);
    expect(said).not.toContain("rests");
    vi.advanceTimersByTime(600);
    expect(said.at(-1)).toBe("rests");
    mouse("drag", 9);
    expect(said.at(-1)).toBe("moves");
    mouse("release", 9);
    vi.advanceTimersByTime(5000);
    expect(said.filter((one) => one === "rests")).toHaveLength(1);
  });
});
