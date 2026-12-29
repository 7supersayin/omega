import { cellsAtMost } from "ink";
import { afterEach, describe, expect, it } from "vitest";
import wrapAnsi from "wrap-ansi";
import { cellWidth, countWideSigns } from "../cell-width.js";
import { inkCountsWideSigns } from "./ink-widths.js";
import { wrapLine } from "./wrap-by-signs.js";

const SIGNS = [
  ..."abcXYZ019-_/.,:;()",
  ..."漢字かな한국어中文、。",
  ..."हिन्दीनमस्तेक्षितமிழ்বাংলা",
  ..."مرحبا بالعالم",
  ..."\u0600\u06DD\u0D4E\u0301\u0308\u200D\u200B\uFE0F\u00AD\u0E33",
  ..."●…→─“”яé",
  "👩‍👩‍👧",
  "👨‍👩‍👧‍👦",
  "👩🏾‍💻",
  "🇩🇪",
  "🇯",
  "🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}",
  "🏳️‍🌈",
  "❤️",
  "1️⃣",
  "👍🏽",
  "😀",
  "क्षि",
  "각",
  "\u1112\u1161\u11AB",
];

/** Lines of one script, of a few, and of everything together; the same ones in every run. */
function* lines(count: number): Generator<{ readonly line: string; readonly width: number }> {
  let seed = 11;
  const upTo = (most: number): number => (seed = (seed * 48_271) % 2_147_483_647) % (most + 1);
  for (let round = 0; round < count; round += 1) {
    const [from, many] = [upTo(SIGNS.length - 1), upTo(2) === 0 ? SIGNS.length : 12];
    const sign = (): string => SIGNS[(from + upTo(many - 1)) % SIGNS.length]!;
    const word = (): string => Array.from({ length: upTo(upTo(3) === 0 ? 30 : 7) }, sign).join("");
    const blanks = " ".repeat(1 + (upTo(4) === 0 ? upTo(3) : 0));
    yield { line: Array.from({ length: upTo(9) }, word).join(blanks), width: 1 + upTo(24) };
  }
}

afterEach(() => countWideSigns(undefined));

describe("wrapLine", () => {
  it("breaks a line where wrap-ansi breaks it, whatever signs stand in it", () => {
    for (const { line, width } of lines(6_000))
      expect(wrapLine(line, width).join("\n"), JSON.stringify({ line, width })).toBe(
        wrapAnsi(line, width, { trim: false, hard: true }),
      );
  });

  it("carries colours and links from row to row", () => {
    const line =
      "a \u001B[1mनमस्ते दुनिया\u001B[22m and \u001B]8;;https://a.b\u0007漢字かな交じり文\u001B]8;;\u0007 end";
    for (let width = 1; width < 30; width += 1)
      expect(wrapLine(line, width).join("\n")).toBe(
        wrapAnsi(line, width, { trim: false, hard: true }),
      );
  });

  it("goes with a measure that is the one Ink draws with, for whole lines too", () => {
    inkCountsWideSigns();
    for (const signs of [
      undefined,
      { isWide: () => true, isTold: true },
      { isWide: (sign: string) => sign !== "─", isTold: false },
    ]) {
      countWideSigns(signs);
      for (const { line } of lines(1_500))
        for (const text of [line, `\u001B[1m${line}\u001B[22m`])
          expect(cellWidth(text), JSON.stringify(text)).toBe(cellsAtMost(text));
    }
  }, 20_000);
});
