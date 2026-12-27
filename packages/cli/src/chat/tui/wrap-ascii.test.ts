import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bidiVisualText } from "./bidi.js";

const wrapText = (
  (await import(
    pathToFileURL(
      path.join(path.dirname(createRequire(import.meta.url).resolve("ink")), "wrap-text.js"),
    ).href
  )) as {
    default: (text: string, width: number, how: string) => string;
  }
).default;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** An old chat of a thousand messages is wrapped in one go, so a line of plain letters may not be cut into its characters. */
describe("a line of plain letters (patches/string-width@7.2.0.patch)", () => {
  it("is wrapped without looking at each character", () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    const line =
      "The parser reads every file from disk again before it answers, one after the other. ".repeat(
        6,
      );
    const rows = wrapText(line, 40, "wrap").split("\n");
    expect(rows.every((row) => row.length <= 40)).toBe(true);
    expect(rows.join("")).toBe(line);
    expect(segment).not.toHaveBeenCalled();
  });

  it("takes one cell for each printable character, and other text what it took before", () => {
    for (let code = 0x20; code <= 0x7e; code += 1)
      expect(
        wrapText(String.fromCharCode(code).repeat(7), 3, "wrap")
          .split("\n")
          .map((row) => row.length),
      ).toEqual([3, 3, 1]);
    expect(wrapText("\u4f60\u597d\u4f60\u597d", 4, "wrap")).toBe("\u4f60\u597d\n\u4f60\u597d");
    expect(wrapText("a\u2705b\u2705", 3, "wrap")).toBe("a\u2705\nb\u2705");
    expect(wrapText("\u001b[31mred red\u001b[39m", 3, "wrap").replace(/\u001b\[\d+m/gu, "")).toBe(
      "red\n \nred",
    );
  });

  it("stays as it is where right-to-left text is not reordered", () => {
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    const text = "one line\n\u05e9\u05dc\u05d5\u05dd abc";
    vi.stubEnv("OMEGA_TUI_BIDI", "");
    expect(bidiVisualText(text)).toBe(text);
    vi.stubEnv("OMEGA_TUI_BIDI", "on");
    expect(bidiVisualText(text, { direction: "ltr" })).toBe(text);
    expect(segment).not.toHaveBeenCalled();
    expect(bidiVisualText(text)).not.toBe(text);
  });
});
