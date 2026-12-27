import { Box, renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { defaultTuiTheme } from "../theme.js";
import { withEvenGaps } from "../markdown-format.js";
import { Markdown } from "./Markdown.js";
import { markdownParts, MarkdownParts } from "./MarkdownParts.js";

const SECTION = [
  "## A heading",
  "",
  "A paragraph that is long enough to be broken by the window, with `code`, **bold** and a [link](https://example.com).",
  "",
  "1. one",
  "2. two",
  "   - inner",
  "",
  "3. three after an empty line",
  "",
  "```ts",
  "const a = 1;",
  "",
  "const b = 2;",
  "```",
  "",
  "| name | price |",
  "| --- | --- |",
  "| apple | 2 |",
  "",
  "> a quote",
  "",
  "$$",
  "a^2",
  "",
  "b",
  "$$",
  "",
  "```",
  "",
  "plain",
  "```",
  "",
  "[1] a note",
  "",
  "{ not json",
  "",
  "",
].join("\n");
const LONG = Array.from({ length: 30 }, (_, i) => `Section ${i}\n\n${SECTION}`).join("\n");

/** One list without an empty line in it, with everything that can stand between two points. */
const LIST = Array.from({ length: 90 }, (_, i) =>
  [
    `- point ${i} with \`code\` and **bold** words that are long enough to be broken by the window at its right edge`,
    "  a line that goes on",
    `${i + 1}. a number`,
    "   - [x] done",
    "- - -",
    "- a | b",
    "| --- | --- |",
    "- c | d",
    "- after a table",
    "- ```",
    "- in the code",
    "```",
  ]
    .slice(0, i % 3 === 0 ? 12 : 4)
    .join("\n"),
).join("\n");

/** One paragraph without an empty line in it, and what can stand between its lines. */
const WORDS = Array.from({ length: 160 }, (_, i) =>
  [
    `The price of item ${i} is asked alone, so ten items need ten requests, and this line is long enough to be broken.`,
    "A short line with `code`, **bold** and a [link](https://example.com).",
    "**Bold** at the beginning",
    "2026 was a year",
    ...(i % 5 === 0 ? ["name | price", "--- | ---", "apple | 2", "after a table"] : []),
    ...(i % 7 === 0 ? ["$$ a^2", "b and c", "d $$", "\\[ x", "= y \\]", "after a formula"] : []),
    ...(i % 9 === 0 ? ["```", "in the code", "more of it", "```", "after the code"] : []),
    ...(i % 11 === 0 ? ["> a quote", "- a point", "***", "# A heading", "after a heading"] : []),
  ].join("\n"),
).join("\n");

const draw = (text: string, isInParts: boolean): string => {
  const Text = isInParts ? MarkdownParts : Markdown;
  return renderToString(
    <Box flexDirection="column" paddingLeft={2}>
      <Text theme={defaultTuiTheme} text={text} columns={80} />
    </Box>,
    { columns: 80 },
  );
};

describe("markdown in parts", () => {
  it("draws the same rows as the whole text, wherever it ends", () => {
    expect(markdownParts(LONG).length).toBeGreaterThan(5);
    for (let end = 3_000; end <= LONG.length; end += 1_357)
      expect(draw(LONG.slice(0, end), true)).toBe(draw(LONG.slice(0, end), false));
  });
  it("cuts a long list between two points, and draws the same rows", () => {
    expect(markdownParts(LIST).length).toBeGreaterThan(5);
    for (let end = 3_000; end <= LIST.length; end += 1_500)
      expect(draw(LIST.slice(0, end), true)).toBe(draw(LIST.slice(0, end), false));
  }, 60_000);
  it("cuts a long paragraph between two of its lines, and draws the same rows", () => {
    expect(markdownParts(WORDS).length).toBeGreaterThan(10);
    for (let end = 3_000; end <= WORDS.length; end += 2_311)
      expect(draw(WORDS.slice(0, end), true)).toBe(draw(WORDS.slice(0, end), false));
  }, 60_000);
  it("draws only the end of a long paragraph again when the next line is written", () => {
    const line = "The price of an item is asked alone, so ten items need ten requests.\n";
    const before = markdownParts(line.repeat(4_000));
    const after = markdownParts(line.repeat(4_001));
    const again = after.filter((part, at) => part !== before[at]).join("\n");
    expect(again.length).toBeLessThan(2_000);
  });
  it.each([LONG, LIST, WORDS])(
    "keeps the finished parts while the text grows, and loses no letter",
    (whole) => {
      let before: readonly string[] = [];
      for (let end = 0; end <= whole.length; end += 53) {
        const parts = markdownParts(whole.slice(0, end));
        if (parts.length > 1) expect(parts.join("\n")).toBe(withEvenGaps(whole.slice(0, end).split("\n")).join("\n"));
        expect(parts.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
        before = parts;
      }
    },
  );
  it("leaves alone what is only something as a whole", () => {
    for (const text of [`\`\`\`md\n${LONG}\n\`\`\``, `{"a": "${"x\\n\\n".repeat(2000)}"}`])
      expect(markdownParts(text)).toEqual([text]);
  });
});
