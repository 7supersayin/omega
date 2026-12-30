import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import wrapAnsi from "wrap-ansi";
import { lineAt, markCells, placesOf, rowsOfPlainLine, textBetween, withWord, wordAt, type DrawnRows } from "./drawn-text.js";

const piece = (x: number, text: string, goesOn = false) => ({ x, text, goesOn });
/** What stands in reverse. */
const marked = (row: string): string =>
  row.split("\u001B[7m").slice(1).map((part) => stripVTControlCharacters(part.split("\u001B[27m")[0]!)).join("");

describe("textBetween", () => {
  const rows: DrawnRows = [
    [piece(2, "The cookie is set ", true)],
    [piece(2, "twice, so the page ", true)],
    [piece(2, "goes back.")],
    [],
    [piece(2, "if (a) {")],
    [piece(2, "  go();")],
    [piece(2, "}")],
  ];

  it("gives a line that the window has broken as one line, and real lines as lines", () => {
    expect(textBetween(rows, { row: 0, col: 0 })).toBe("The cookie is set twice, so the page goes back.\n\nif (a) {\n  go();\n}");
  });

  it("gives a line of code that goes on set in as one line", () => {
    const code: DrawnRows = [
      [{ ...piece(4, "curl -sS -X POST ", true), setIn: 0 }],
      [{ ...piece(6, "localhost:4000 ", true), setIn: 2 }],
      [{ ...piece(6, "-d x"), setIn: 2 }],
      [piece(4, "ls")],
    ];
    expect(textBetween(code, { row: 0, col: 0 })).toBe("curl -sS -X POST localhost:4000 -d x\nls");
    expect(lineAt(code, 1)).toEqual({ from: 0, to: 2 });
  });

  it("begins and ends at the cells that were marked, both included", () => {
    expect(textBetween(rows, { row: 0, col: 6 }, { row: 0, col: 11 })).toBe("cookie");
    expect(textBetween(rows, { row: 0, col: 16 }, { row: 1, col: 6 })).toBe("set twice");
    expect(textBetween(rows, { row: 4, col: 2 }, { row: 5, col: 5 })).toBe("if (a) {\n  go");
  });

  it("does not take the indent of the message, but that of the code", () => {
    expect(textBetween(rows, { row: 5, col: 0 }, { row: 6, col: 99 })).toBe("  go();\n}");
  });

  it("keeps the columns of a table and joins the rest of a point", () => {
    const table: DrawnRows = [[piece(2, "apple"), piece(10, "2")], [piece(2, "pear"), piece(10, "3")]];
    expect(textBetween(table, { row: 0, col: 0 })).toBe("apple   2\npear    3");
    const point: DrawnRows = [[piece(2, "•"), piece(4, "a long ", true)], [piece(4, "point")], [piece(2, "•"), piece(4, "next")]];
    expect(textBetween(point, { row: 0, col: 0 })).toBe("• a long point\n• next");
  });

  it("leaves out who speaks and the mark of the person's words", () => {
    const labelled: DrawnRows = [[], [piece(0, "▌ omega")], [piece(2, "first")], [piece(2, "second")]];
    expect(textBetween(labelled, { row: 0, col: 0 })).toBe("first\nsecond");
    expect(textBetween([[], [piece(0, "❯"), piece(2, "why so")], [piece(2, "and why")]], { row: 0, col: 0 })).toBe("why so\nand why");
  });

  it("counts wide characters by their cells", () => {
    const wide: DrawnRows = [[piece(0, "中文字 ok 👍🏽 end")]];
    expect(textBetween(wide, { row: 0, col: 2 }, { row: 0, col: 3 })).toBe("文");
    expect(textBetween(wide, { row: 0, col: 7 }, { row: 0, col: 8 })).toBe("ok");
  });
});

describe("rowsOfPlainLine", () => {
  it("breaks a line of plain letters in the places where Ink breaks it", () => {
    // The same numbers in every run.
    let seed = 7;
    const upTo = (most: number): number => (seed = (seed * 48_271) % 2_147_483_647) % (most + 1);
    const letters = "abcXYZ019-_/.,:;()";
    for (let round = 0; round < 4_000; round += 1) {
      const line = Array.from({ length: upTo(9) }, () => Array.from({ length: upTo(upTo(3) === 0 ? 40 : 9) }, () => letters[upTo(letters.length - 1)]).join("")).join(" ".repeat(1 + (upTo(4) === 0 ? upTo(5) : 0)));
      const width = 1 + upTo(24);
      expect(rowsOfPlainLine(line, width).join("\n"), JSON.stringify({ line, width })).toBe(wrapAnsi(line, width, { trim: false, hard: true }));
    }
  });
});

describe("wordAt and lineAt", () => {
  const row = (text: string): DrawnRows => [[piece(2, text)]];
  const word = (text: string, col: number): string => {
    const found = wordAt(row(text), 0, col);
    return textBetween(row(text), { row: 0, col: found.from }, { row: 0, col: found.to });
  };
  it("takes a word, a path, an address, and not the sign behind them", () => {
    expect(word("open the door", 8)).toBe("the");
    expect(word("see src/chat/a-b.ts. Then", 12)).toBe("src/chat/a-b.ts");
    expect(word("see https://example.com/a?b=c&d#e, or not", 20)).toBe("https://example.com/a?b=c&d#e");
    expect(word("a (b) c", 5)).toBe("b");
  });
  it("takes the one cell where there is no word", () => {
    expect(wordAt(row("a b"), 0, 40)).toEqual({ from: 40, to: 40 });
  });
  it("takes the whole line, also where the window has broken it", () => {
    const rows: DrawnRows = [[piece(2, "one")], [piece(2, "a ", true)], [piece(2, "b ", true)], [piece(2, "c")], [piece(2, "two")]];
    expect(lineAt(rows, 2)).toEqual({ from: 1, to: 3 });
    expect(lineAt(rows, 4)).toEqual({ from: 4, to: 4 });
  });
});

describe("the marks on a painted row", () => {
  it("reverses the marked cells, no blank before or behind the text, and keeps the letters and colours", () => {
    const painted = "  \u001B[31mred\u001B[39m and plain   ";
    expect(marked(markCells(painted, 0, Infinity))).toBe("red and plain");
    expect(marked(markCells(painted, 3, 6))).toBe("ed a");
    expect(stripVTControlCharacters(markCells(painted, 3, 6))).toBe(stripVTControlCharacters(painted));
    expect(markCells(painted, 3, 6)).toContain("\u001B[31m");
  });
  it("finds text that Ink puts to its column", () => {
    const painted = "  a   \u001B[7G👍🏽 b";
    expect(marked(markCells(painted, 6, 7))).toBe("👍🏽");
    expect(markCells(painted, 90, 99)).toContain("\u001B[7G");
  });
  it("writes a short word behind a row, in place of its last parts where there is no room", () => {
    expect(withWord("  shop, main", ["Copied"], 60)).toBe("  shop, main\u001B[13G\u001B[0m\u001B[K · Copied");
    expect(withWord("  shop · 0123456789", ["Copied"], 20)).toBe("  shop · 0123456789\u001B[7G\u001B[0m\u001B[K · Copied");
    expect(withWord("", ["Copied"], 60)).toBe("  Copied");
  });
  it("takes the shorter word before anything gives way", () => {
    const row = "  shop, main · stand-in · 15 tokens";
    const start = (columns: number): number => Number(/\u001B\[(\d+)G/u.exec(withWord(row, ["Copied, if your terminal allows it", "Copied?"], columns))![1]) - 1;
    expect(start(row.length + 10)).toBe(row.length);
    expect(start(row.length + 9)).toBe("  shop, main · stand-in".length);
  });
  it("is left out in a low window where what runs or the context would have to give way", () => {
    const words = ["Copied, if your terminal allows it", "Copied?"], kept = "  asks first · npm run dev, 12m · 62% of context left";
    expect(withWord(`${kept} · shop · stand-in`, words, 80, true)).toContain("\u001B[61G\u001B[0m\u001B[K · Copied?");
    expect(withWord(`${kept} · shop`, words, 63, true)).toContain("\u001B[54G\u001B[0m\u001B[K · Copied?");
    expect(withWord(`${kept} · shop`, words, 62, true)).toBe(`${kept} · shop`);
    expect(withWord("  asks first · npm run dev, 12m", words, 40, true)).toBe("  asks first · npm run dev, 12m");
  });
  it("takes the place of the folder, then the model and the money, in the only row: what runs and the context stay", () => {
    const words = ["Copied, if your terminal allows it", "Copied?"], left = "  asks first \u00B7 npm run dev, 12m";
    /** The row as the terminal shows it after the words are written over it. */
    const seen = (row: string, columns: number): string => {
      const [painted, over] = withWord(row, words, columns, true).split(/\u001B\[\d+G\u001B\[0m/u) as [string, string?];
      if (over === undefined) return painted;
      const at = Number(/\u001B\[(\d+)G/u.exec(withWord(row, words, columns, true))![1]) - 1;
      return painted.slice(0, at) + over + painted.slice(at + over.length);
    };
    const right = "shop, main \u00B7 Opus 5.6 \u00B7 $0.26 \u00B7 62% of context left";
    expect(seen(`${left}     ${right}`, 85)).toBe(`${left} \u00B7 Copied?        Opus 5.6 \u00B7 $0.26 \u00B7 62% of context left`);
    expect(seen(`${left}  Opus 5.6 \u00B7 $0.26 \u00B7 62% left`, 60)).toBe(`${left} \u00B7 Copied?   $0.26 \u00B7 62% left`);
    expect(seen(`${left}${" ".repeat(42)}${right}`, 122)).toBe(`${left} \u00B7 ${words[0]}${" ".repeat(5)}${right}`);
    for (const context of ["62% of context left", "62% left"])
      for (let room = 2; room < 50; room += 1) {
        const row = `${left}${" ".repeat(room)}shop, main \u00B7 Opus 5.6 \u00B7 $0.26 \u00B7 ${context}  \u2501\u2501\u2501\u2501`;
        const now = seen(row, row.length);
        expect(now.startsWith(left) && now.endsWith(`${context}  \u2501\u2501\u2501\u2501`), now).toBe(true);
        expect(now).toContain("Copied");
        expect(now).toHaveLength(row.length);
      }
    // Nothing but the context stands at the right: no word covers it.
    expect(seen(`${left}   62% left`, 45)).toBe(`${left}   62% left`);
  });
  it("never covers what Omega may do: a shorter word, or none", () => {
    const row = "  asks first · 100% of context left";
    const words = ["Copied, if your terminal allows it", "Copied?"];
    const shown = (columns: number): string => /m\u001B\[K · (.*)$/u.exec(withWord(row, words, columns))?.[1] ?? "";
    expect([80, 72, 71, 22, 21].map(shown)).toEqual([words[0], words[0], words[1], words[1], ""]);
    for (let columns = 10; columns < 90; columns += 1) {
      const start = /\u001B\[(\d+)G/u.exec(withWord(row, words, columns))?.[1];
      if (start !== undefined) expect(Number(start) - 1, `${columns} columns`).toBeGreaterThanOrEqual("  asks first".length);
    }
  });
});

describe("placesOf", () => {
  it("finds words over a break of the window, in a table, and among wide letters, whatever their capitals", () => {
    const rows: DrawnRows = [
      [piece(0, "\u276F"), piece(2, "The Cookie is set ", true)],
      [piece(2, "twice")],
      [piece(2, "apple"), piece(10, "2")],
      [piece(2, "\u4E2D\u6587\u5B57 and \u4E2D\u6587")],
    ];
    expect(placesOf(rows, "SET TWICE")).toEqual([{ from: { row: 0, col: 16 }, to: { row: 1, col: 6 } }]);
    expect(placesOf(rows, "apple 2")).toEqual([{ from: { row: 2, col: 2 }, to: { row: 2, col: 10 } }]);
    expect(placesOf(rows, "\u6587")).toEqual([
      { from: { row: 3, col: 4 }, to: { row: 3, col: 5 } },
      { from: { row: 3, col: 15 }, to: { row: 3, col: 16 } },
    ]);
    expect(placesOf(rows, "\u276F")).toEqual([]);
    expect(placesOf(rows, "")).toEqual([]);
  });
});
