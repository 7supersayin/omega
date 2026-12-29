/** Where lines of code go on in the next row. */
import { describe, expect, it } from "vitest";
import { cellWidth } from "../../../cell-width.js";
import { breakCode, hangOf } from "./code-break.js";

const PRICES = "const prices = await getPrices(items.map((item) => item.id));";
const shown = (line: string, room: number): readonly string[] =>
  breakCode(line, room).map((row) => row.trimEnd());

describe("the breaks of code", () => {
  it("tear least: outside of brackets first, never between await and what it waits for, never inside (item) =>", () => {
    expect(shown(PRICES, 80)).toEqual([PRICES]);
    expect(shown(PRICES, 54)).toEqual([
      "const prices =",
      "await getPrices(items.map((item) => item.id));",
    ]);
    expect(shown(PRICES, 34)).toEqual([
      "const prices = await getPrices(",
      "items.map((item) => item.id));",
    ]);
    expect(shown("for (const item of items) sum += await getPrice(item.id);", 34)).toEqual([
      "for (const item of items) sum +=",
      "await getPrice(item.id);",
    ]);
    expect(shown('say("a text in quotes stays in one row", name, count);', 44)).toEqual([
      'say("a text in quotes stays in one row",',
      "name, count);",
    ]);
  });

  it("take as few rows as there can be", () => {
    const line =
      "const total = items.reduce((sum, item) => sum + prices[item.id], 0) + shipping(country);";
    expect(breakCode(line, 60)).toHaveLength(2);
    expect(breakCode(line, 34)).toHaveLength(4);
  });

  it("no row begins with a sign or a bracket that closes", () => {
    for (let room = 24; room < 70; room += 1)
      for (const line of [
        PRICES,
        "if (a === b && c !== d || (e < f && g > h)) return a ? b : c;",
        "let sum = first + second - third * fourth / fifth;",
      ])
        for (const row of breakCode(line, room).slice(1))
          expect(row, `${room}: ${line}`).not.toMatch(/^[-+*/<>=!&|?:);,.]/u);
  });

  it("together the rows are the line, letter for letter, each in its room", () => {
    const lines = [
      "",
      "short",
      "  ",
      PRICES,
      "x".repeat(300),
      "全角".repeat(40),
      `    ${"a b ".repeat(60)}`,
      `${"word ".repeat(700)}`,
      `f(${"[".repeat(3000)}`,
      '"'.repeat(501),
      "👍🏽 ".repeat(50),
    ];
    for (const line of lines)
      for (const room of [12, 40, 77]) {
        const rows = breakCode(line, room);
        expect(rows.join("")).toBe(line);
        rows.forEach((row, at) =>
          expect(cellWidth(row.trimEnd()), `${room}: ${row}`).toBeLessThanOrEqual(
            at === 0 ? room : room - hangOf(line, room),
          ),
        );
      }
  });

  it("the rest of a line is set in by two, and never past the middle", () => {
    expect([hangOf("a", 40), hangOf("    a", 40), hangOf(" ".repeat(60), 40)]).toEqual([2, 6, 20]);
  });
});
