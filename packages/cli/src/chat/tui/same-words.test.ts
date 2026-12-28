import { describe, expect, it } from "vitest";
import type { DrawnRows } from "./drawn-text.js";
import { sameRows, sameWords } from "./same-words.js";

/** Rows as they are drawn, each one text that begins in this column. */
const drawn = (x: number, ...rows: readonly string[]): DrawnRows =>
  rows.map((text) => (text === "" ? [] : [{ x, text, goesOn: false }]));
/** The cells that a word takes, the first time it stands there, or the time after `behind`. */
function cells(rows: DrawnRows, word: string, behind = 0) {
  let seen = 0;
  for (const [row, pieces] of rows.entries())
    for (const piece of pieces) {
      const at = piece.text.indexOf(word);
      if (at < 0 || seen++ < behind) continue;
      return {
        from: { row, col: piece.x + at },
        to: { row, col: piece.x + at + word.length - 1 },
      };
    }
  throw new Error(`no ${word}`);
}

describe("the same words in another drawing", () => {
  it("in a code block that gets its frame, its margin and whole lines", () => {
    const before = drawn(
      2,
      "Look:",
      "",
      'const a = compute(1, "a long…',
      "const found = 1; // here",
    );
    const after = drawn(
      3,
      "Look:",
      "",
      "                    ts",
      'const a = compute(1, "a long one',
      'that goes on");',
      "const found = 1; // here",
    );
    expect(sameWords(before, cells(before, "found"), after)).toEqual(cells(after, "found"));
    // From a sign to a sign, as it was marked.
    expect(sameWords(before, cells(before, "= 1; //"), after)).toEqual(cells(after, "= 1; //"));
  });

  it("with the signs that were marked in rows of their own, behind the last letter and before the first one", () => {
    const code = [
      "function total(items) {",
      "  if (items) {",
      "    return sum(items, 0);",
      "  }",
      "}",
    ];
    const before = drawn(
      2,
      "Look:",
      "",
      'const a = compute(1, "a long…',
      "(",
      "{",
      ...code,
      "next",
    );
    const after = drawn(
      3,
      "Look:",
      "",
      'const a = compute(1, "a long one',
      'that goes on");',
      "(",
      "{",
      ...code,
      "next",
    );
    const row = (rows: DrawnRows, text: string): number =>
      rows.findIndex((pieces) => pieces[0]?.text === text);
    const isLast = { row: row(before, "}"), col: 2 };
    expect(sameWords(before, { from: cells(before, "function").from, to: isLast }, after)).toEqual({
      from: cells(after, "function").from,
      to: { row: row(after, "}"), col: 3 },
    });
    // Up to the brace before the last one, and to the free room behind the last one.
    expect(
      sameWords(
        before,
        { from: cells(before, "sum").from, to: { row: row(before, "  }"), col: 4 } },
        after,
      )?.to,
    ).toEqual({ row: row(after, "  }"), col: 5 });
    expect(
      sameWords(
        before,
        { from: cells(before, "sum").from, to: { ...isLast, col: Number.MAX_SAFE_INTEGER } },
        after,
      )?.to,
    ).toEqual({ row: row(after, "}"), col: Number.MAX_SAFE_INTEGER });
    expect(
      sameWords(
        before,
        { from: { row: row(before, "("), col: 2 }, to: cells(before, "total").to },
        after,
      ),
    ).toEqual({
      from: { row: row(after, "("), col: 3 },
      to: cells(after, "total").to,
    });
  });

  it("of signs alone, by the letters on both sides of them", () => {
    const before = drawn(2, "a(", "  one();", "});", "b(", "  two();", "});", "end");
    const after = drawn(3, "new", "a(", "  one();", "});", "b(", "  two();", "});", "end");
    for (const [old, now] of [
      [2, 3],
      [5, 6],
    ] as const)
      expect(
        sameWords(before, { from: { row: old, col: 2 }, to: { row: old, col: 4 } }, after),
      ).toEqual({ from: { row: now, col: 3 }, to: { row: now, col: 5 } });
  });

  it("in a paragraph whose signs go and whose lines break elsewhere", () => {
    const before = drawn(0, "This has **very many bold", "words** and the target here");
    const after = drawn(0, "This has very many bold words", "and the target here");
    expect(sameWords(before, cells(before, "the target"), after)).toEqual(
      cells(after, "the target"),
    );
  });

  it("of many like it the one with the same words beside it, not the nearest one", () => {
    const before = drawn(0, "one stop here", "two stop there", "three stop then");
    const after = drawn(
      0,
      "zero stop",
      "zero stop",
      "one stop here",
      "two stop there",
      "three stop then",
    );
    for (const time of [0, 1, 2])
      expect(sameWords(before, cells(before, "stop", time), after)).toEqual(
        cells(after, "stop", time + 2),
      );
  });

  it("a whole line stays a whole line, and one end alone is found by the words beside it", () => {
    const before = drawn(0, "first", "the second line", "third");
    const after = drawn(4, "new", "first", "the second line", "third");
    const line = { from: { row: 1, col: 0 }, to: { row: 1, col: Number.MAX_SAFE_INTEGER } };
    expect(sameWords(before, line, after)).toEqual({
      from: { row: 2, col: 0 },
      to: { row: 2, col: Number.MAX_SAFE_INTEGER },
    });
    expect(sameWords(before, { from: { row: 1, col: 4 } }, after)).toEqual({
      from: { row: 2, col: 8 },
    });
    expect(sameWords(before, { to: { row: 1, col: 9 } }, after)).toEqual({
      to: { row: 2, col: 13 },
    });
  });

  it("both ends are found when the words between them have changed", () => {
    const before = drawn(
      0,
      "begin here with [a link](https://example.com/x) and then it ends there",
    );
    const after = drawn(0, "begin here with a link and then", "it ends there");
    const range = { from: { row: 0, col: 0 }, to: cells(before, "there").to };
    expect(sameWords(before, range, after)).toEqual({
      from: { row: 0, col: 0 },
      to: cells(after, "there").to,
    });
  });

  it("wide letters and letters of two parts count as what they take", () => {
    const before = drawn(0, "中文字 ok", "e\u0301te\u0301 target");
    const after = drawn(2, "", "中文字 ok", "e\u0301te\u0301 target");
    expect(sameWords(before, { from: { row: 0, col: 2 }, to: { row: 0, col: 5 } }, after)).toEqual({
      from: { row: 1, col: 4 },
      to: { row: 1, col: 7 },
    });
    expect(sameWords(before, { from: { row: 1, col: 4 }, to: { row: 1, col: 9 } }, after)).toEqual({
      from: { row: 2, col: 6 },
      to: { row: 2, col: 11 },
    });
  });

  it("nothing where the words are gone, and nothing for blanks", () => {
    const before = drawn(0, "some words", "", "the target");
    expect(sameWords(before, cells(before, "target"), drawn(0, "other text"))).toBeUndefined();
    expect(sameWords(before, cells(before, "target"), [])).toBeUndefined();
    expect(
      sameWords(before, { from: { row: 1, col: 0 }, to: { row: 1, col: 9 } }, before),
    ).toBeUndefined();
  });

  it("a long message is searched in little time", () => {
    const rows = Array.from(
      { length: 5_000 },
      (_, i) => `line ${i} of a long text with the word target in it`,
    );
    const before = drawn(0, ...rows);
    const after = drawn(3, "new", ...rows);
    const at = performance.now();
    expect(sameWords(before, cells(before, "target", 4_000), after)).toEqual(
      cells(after, "target", 4_000),
    );
    expect(performance.now() - at).toBeLessThan(1_000);
  });
});

it("rows are the same only with the same text in the same column", () => {
  const rows = drawn(0, "one", "two", "three");
  expect(sameRows(rows, drawn(0, "other", "two", "three"), 1, 2)).toBe(true);
  expect(sameRows(rows, drawn(1, "one", "two", "three"), 1, 2)).toBe(false);
  expect(sameRows(rows, drawn(0, "one", "two"), 1, 2)).toBe(false);
});
