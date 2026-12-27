import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { defaultTuiTheme } from "../theme.js";
import { aroundHit, hitsIn, nothingFound, SearchLine } from "./found-words.js";

describe("the letters a search found", () => {
  it("are every place of every typed word, whatever the case", () => {
    expect(hitsIn("Price and prices", "price")).toEqual([0, 1, 2, 3, 4, 10, 11, 12, 13, 14]);
    expect(hitsIn("src/cart.js", "js car")).toEqual([9, 10, 4, 5, 6]);
    expect(hitsIn("step 5, line 9 of step 57 line 9", "step 57 line 9")).toEqual([
      18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
    ]);
    expect(hitsIn("src/cart.js", " ")).toEqual([]);
    expect(hitsIn("👍 price", "pr")).toEqual([2, 3]);
  });

  it("stand in the part of a long line that is shown", () => {
    const line = `${"word ".repeat(40)}needle at the end`;
    expect(aroundHit(line, "needle", 60)).toMatch(/^….{20}needle at the end$/u);
    expect(aroundHit(line, "word", 60)).toBe(line);
    expect(aroundHit("short needle", "needle", 60)).toBe("short needle");
    expect(aroundHit("a line with the needle in it, in a small window", "needle", 21)).toBe(
      "…th the needle in it, in a small window",
    );
    expect(aroundHit("in the needle", "needle", 8)).toBe("…e needle");
  });
});

describe("the words of every search", () => {
  it("say how to begin, what is looked for and how many there are", () => {
    const drawn = (typed: string, count?: number) =>
      render(<SearchLine theme={defaultTuiTheme} typed={typed} count={count} />).lastFrame();
    expect(drawn("")).toBe("Type to search");
    expect(drawn("price")).toBe("Search: price▏");
    expect(drawn("price", 1200)).toBe("Search: price▏ · 1,200 found");
  });

  it("say what to do when nothing is found, and keep the first part in a narrow window", () => {
    expect(nothingFound("zebra")).toBe(
      'Nothing found for "zebra". Try other words, or press Esc to see all again.',
    );
    expect(nothingFound("zebra", 60)).toBe('Nothing found for "zebra". Esc shows all again.');
    expect(nothingFound("zebra", 40)).toBe('Nothing found for "zebra".');
    expect(nothingFound("zebra", 80, true)).toBe('Nothing found for "zebra". Try other words.');
    expect(nothingFound("z".repeat(60), 30)).toBe(`Nothing found for "${"z".repeat(40)}…".`);
  });
});
