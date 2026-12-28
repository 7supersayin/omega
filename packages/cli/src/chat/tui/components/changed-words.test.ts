import { describe, expect, it } from "vitest";
import { changedWords, differentWords, spanInPiece } from "./changed-words.js";

/** The words that are lit in the line before and in the line after. */
const lit = (before: string, after: string): readonly (string | undefined)[] => {
  const [old, fresh] = differentWords(before, after);
  return [
    old === undefined ? undefined : before.slice(...old),
    fresh === undefined ? undefined : after.slice(...fresh),
  ];
};

describe("the words of a changed line that are different", () => {
  it.each([
    [
      "export async function total(items) {",
      "export async function total(items, code) {",
      undefined,
      ", code",
    ],
    ["  return sum;", "  return withCoupon(sum, code);", "sum", "withCoupon(sum, code)"],
    ["  return a - b;", "  return a + b;", "-", "+"],
    ["const ready = false;", "const ready = true;", "false", "true"],
    ["one two  three", "one three", "two", undefined],
    ["größe = 4", "größe = 5", "4", "5"],
  ])("%s -> %s", (before, after, old, fresh) => {
    expect(lit(before, after)).toEqual([old, fresh]);
  });

  it("are none where the two lines have next to nothing in common, or are the same", () => {
    expect(lit("import fs from 'node:fs';", "export const tax = 4;")).toEqual([
      undefined,
      undefined,
    ]);
    expect(lit("same", "same")).toEqual([undefined, undefined]);
    expect(lit("", "new")).toEqual([undefined, undefined]);
    expect(lit(`a ${"x".repeat(700)}`, `b ${"x".repeat(700)}`)).toEqual([undefined, undefined]);
  });

  it("compare each line that goes with the one in its place, counted from the sign", () => {
    const lines = [
      " same",
      "-a = 1;",
      "-b = 1;",
      "+a = 2;",
      "+b = 3;",
      "+c = 4;",
      "-d = 5",
      "\\ No newline at end of file",
      "+d = 6",
    ];
    const spans = changedWords(lines);
    expect(
      lines.map((line, at) => (spans[at] === undefined ? undefined : line.slice(...spans[at]))),
    ).toEqual([undefined, "1", "1", "2", "3", undefined, "5", undefined, "6"]);
  });

  it("compare a line with the one that is most like it, also when new lines stand before that", () => {
    const lines = [
      "-  for (const item of items) sum += await getPrice(item.id);",
      "+  const prices = await getPrices(items.map((item) => item.id));",
      "+  for (const item of items) sum += prices[item.id];",
    ];
    const spans = changedWords(lines);
    expect(
      lines.map((line, at) => (spans[at] === undefined ? undefined : line.slice(...spans[at]))),
    ).toEqual(["await getPrice(item.id)", undefined, "prices[item.id]"]);
  });

  it("are found again in the pieces of a line that is broken", () => {
    expect(spanInPiece([4, 12], 0, 8)).toEqual([4, 8]);
    expect(spanInPiece([4, 12], 9, 8)).toEqual([0, 3]);
    expect(spanInPiece([4, 12], 20, 8)).toBeUndefined();
    expect(spanInPiece(undefined, 0, 8)).toBeUndefined();
  });
});
