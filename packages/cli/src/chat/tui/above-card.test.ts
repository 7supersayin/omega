/** What stands above a card and at the upper edge of the chat: only whole things. */
import { describe, expect, it } from "vitest";
import { behindThing, firstWholeRow, roomForCard, seenRow, type SeenRow } from "./above-card.js";

const FILL = "\u001b[48;2;26;28;34m";
/** w: a row of words, .: an empty one, s: words on a surface, _: a surface without words, ^ and v: its edges. */
const ROWS: Readonly<Record<string, string>> = {
  w: "   some words",
  ".": "",
  s: `${FILL}   const a\u001b[0m`,
  _: `${FILL}            \u001b[0m`,
  "^": "  ▄▄▄▄▄▄",
  v: "  ▀▀▀▀▀▀",
};
const seen = (drawn: string): readonly SeenRow[] => [...drawn].map((sign) => seenRow(ROWS[sign]!));

describe("the rows of a painted picture", () => {
  it("are words, a surface with one of its edges, or nothing", () => {
    expect(seen("w.s_^v")).toEqual([
      { hasWords: true, isFilled: false, edge: undefined },
      { hasWords: false, isFilled: false, edge: undefined },
      { hasWords: true, isFilled: true, edge: undefined },
      { hasWords: false, isFilled: true, edge: undefined },
      { hasWords: false, isFilled: true, edge: "upper" },
      { hasWords: false, isFilled: true, edge: "lower" },
    ]);
    // A word in a colour, or on nothing but its own colour, is no surface.
    expect(seenRow("\u001b[1m\u001b[38;2;1;2;3mYou\u001b[0m").isFilled).toBe(false);
  });

  it("take no ink for a ground, whatever numbers it has", () => {
    // The dark inks of a light terminal have numbers from 40 to 48.
    for (const ink of ["38;2;44;48;56", "38;2;40;44;47", "38;5;44", "38:2::44:48:56", "38:2:44:48:56", "38:5;1", "1;38;2;44;48;56", "38;2;1;2;44;3", "58;2;44;45;46", "58;5;47", "4:3;58:5:45", "49", "39;49"])
      expect(seenRow(`\u001b[${ink}mwords\u001b[0m`), ink).toEqual({ hasWords: true, isFilled: false, edge: undefined });
    for (const ground of ["48;2;1;2;3", "48;5;7", "48:2::1:2:3", "44", "107", "1;44", "38;2;44;48;56;48;2;1;2;3", "38;5;44;47", "38:2::44:48:56;48:5:7", "0;38;2;4;5;6;104"])
      expect(seenRow(`\u001b[${ground}mwords\u001b[0m`).isFilled, ground).toBe(true);
  });
});

describe("the first row that is shown", () => {
  it("while one reads by hand only the rest of a surface without a word goes", () => {
    expect(firstWholeRow(seen("ww.w"), 0, false)).toBe(0);
    expect(firstWholeRow(seen("v.ww"), 0, false)).toBe(1);
    expect(firstWholeRow(seen("sv.w"), 0, false)).toBe(0);
    expect(firstWholeRow(seen("sv.w"), 1, false)).toBe(2);
    expect(firstWholeRow(seen("^sv"), 0, false)).toBe(0);
    expect(firstWholeRow(seen("...."), 2, false)).toBe(2);
  });

  it("above a card the rest of a sentence, of a table and of a surface goes, too", () => {
    expect(firstWholeRow(seen("ww.ww"), 0, true)).toBe(2);
    expect(firstWholeRow(seen("sssv.w"), 0, true)).toBe(4);
    // Below the row of the own message: what begins there is whole, and what goes through is not.
    expect(firstWholeRow(seen("w.ww"), 2, true)).toBe(2);
    expect(firstWholeRow(seen("wwww.w"), 2, true)).toBe(4);
    expect(firstWholeRow(seen("ws.w"), 1, true)).toBe(1);
    expect(firstWholeRow(seen("^sv.w"), 0, true)).toBe(0);
  });

  it("what is taller than the window is still shown: something is better than nothing", () => {
    expect(firstWholeRow(seen("wwwwww"), 2, true)).toBe(2);
    expect(firstWholeRow(seen("ssssv."), 0, true)).toBe(0);
  });
});

describe("the row behind a thing", () => {
  it("is the empty one after it, and there is none where nothing else would be left", () => {
    expect(behindThing(seen("..ss.w"), 2)).toBe(4);
    expect(behindThing(seen("..ww.s"), 2)).toBe(4);
    expect(behindThing(seen("..ss.."), 2)).toBeUndefined();
  });
});

describe("the room of a card", () => {
  it("leaves the person's own message above it", () => {
    expect(roomForCard(40, { isLow: false, hasSurfaces: true })).toBe(35);
    expect(roomForCard(40, { isLow: false, hasSurfaces: false })).toBe(37);
    expect(roomForCard(12, { isLow: true, hasSurfaces: true })).toBe(10);
    expect(roomForCard(3, { isLow: true, hasSurfaces: true })).toBe(5);
  });
});
