import { describe, expect, it } from "vitest";
import { answerAtTerminal } from "./society-run-answer.js";

const ANSWER = [
  "**1. `total()`, line 33:** the percent is not handed on to shipping, so an order just over the limit pays nothing.",
  "```js",
  "const price = shipping(basket, percent); // one line of code that is longer than the window is wide",
  "```",
  "## Worth checking",
  "- **Amounts:** `addLine()` takes `1 | 2.5` and strings, so adding one gives eleven.",
  "",
  "A short end.",
].join("\n");

describe("the answer of a society run at a terminal", () => {
  it("has no signs of its markup, and no word is cut at the edge", () => {
    const rows = answerAtTerminal(ANSWER, 60, false).split("\n");
    expect(rows).toEqual([
      "1. total(), line 33: the percent is not handed on to",
      "   shipping, so an order just over the limit pays nothing.",
      expect.stringMatching(/^┌─ js ─+$/u),
      "│ const price = shipping(basket, percent); // one line of code that is longer than the window is wide",
      expect.stringMatching(/^└─+$/u),
      "Worth checking",
      "• Amounts: addLine() takes 1 | 2.5 and strings, so adding",
      "  one gives eleven.",
      "",
      "A short end.",
    ]);
  });

  it("counts the cells of the words and not the signs that colour them", () => {
    const coloured = answerAtTerminal(ANSWER, 60, true);
    expect(coloured).toContain("\u001b[1m");
    expect(coloured.replace(/\u001b\[[0-9;]*m/gu, "")).toBe(answerAtTerminal(ANSWER, 60, false));
  });

  it("keeps every word in the narrowest window, also one that is longer than it", () => {
    const words = `see https://example.com/${"a".repeat(40)} for all of it`;
    expect(answerAtTerminal(words, 20, false).split(/\s+/u)).toEqual(words.split(" "));
    expect(answerAtTerminal("", 20, false)).toBe("");
  });
});
