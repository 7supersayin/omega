/** What the mouse copies out of an answer as Omega really draws it: the words and the code of the model, nothing of the drawing. */
import { Box, type DOMElement } from "ink";
import { cleanup, render } from "ink-testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "./components/Markdown.js";
import { drawnRows, textBetween } from "./drawn-text.js";
import { defaultTuiTheme, plainTuiTheme } from "./theme.js";
import { resolveDesignerTheme } from "./themes.js";

afterEach(cleanup);

const THEMES = {
  default: defaultTuiTheme,
  plain: plainTuiTheme,
  "future-agi": resolveDesignerTheme("future-agi")!,
};
const COMMAND = `docker run --rm -it -v "$PWD:/work" -e NODE_ENV=production --name builder node:22-alpine sh -lc 'npm ci && npm test -- --coverage'`;
const CODE = `def f(a, b):\n    if a:\n        return ${"a + ".repeat(40)}b\n\n    return None`;
const WORDS = `The cookie is set twice, so the page goes back; 中文字 too, and this goes on ${"again and ".repeat(12)}again.`;

/** Marked from the row in which `first` stands to the end: a card of code may have its name above. */
function copied(
  text: string,
  first: string,
  theme: (typeof THEMES)[keyof typeof THEMES],
  columns: number,
): string {
  let box: DOMElement | null = null;
  render(
    <Box
      width={columns}
      flexDirection="column"
      ref={(one) => {
        box = one;
      }}
    >
      <Markdown theme={theme} text={text} columns={columns} />
    </Box>,
  );
  const rows = drawnRows(box!);
  const row = rows.findIndex((pieces) => pieces.some((piece) => piece.text.includes(first)));
  return textBetween(rows, { row, col: 0 });
}

describe.each(Object.entries(THEMES))("marked text of an answer, %s", (_, theme) => {
  it.each([40, 78, 120])(
    "is the source, without padding, gutter and breaks of a window of %i columns",
    (columns) => {
      for (const code of [COMMAND, CODE, "x".repeat(300), "two\n  four"])
        expect(copied(`\`\`\`sh\n${code}\n\`\`\``, code.slice(0, 3), theme, columns)).toBe(code);
      expect(copied(WORDS, "The", theme, columns)).toBe(WORDS);
      expect(copied(`${WORDS}\n\n${WORDS}`, "The", theme, columns)).toBe(`${WORDS}\n\n${WORDS}`);
      expect(copied(`- ${WORDS}\n- second`, "•", theme, columns)).toBe(`• ${WORDS}\n• second`);
    },
  );
});

describe("a row that is filled up to its edge", () => {
  it("loses the filling where the line ends", () => {
    const rows = [
      [{ x: 3, text: "npm install foo ", goesOn: true }],
      [{ x: 3, text: `--save-dev${" ".repeat(60)}`, goesOn: false }],
      [{ x: 3, text: `  next${" ".repeat(60)}`, goesOn: false }],
    ];
    expect(textBetween(rows, { row: 0, col: 0 }, { row: 2, col: 200 })).toBe(
      "npm install foo --save-dev\n  next",
    );
  });
});
