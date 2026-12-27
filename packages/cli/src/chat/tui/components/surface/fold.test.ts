import { describe, expect, it } from "vitest";
import { cellWidth } from "../../../cell-width.js";
import { foldWords } from "./fold.js";

const plain = (...from: Parameters<typeof foldWords>): readonly string[] =>
  foldWords(...from).map((row) => row.map(({ text }) => text).join(""));

describe("sentences in rows", () => {
  it("break between words, and no row begins or ends with a blank", () => {
    expect(plain("before it edits files and before most commands", 20)).toEqual([
      "before it edits",
      "files and before",
      "most commands",
    ]);
    expect(plain("short", 20)).toEqual(["short"]);
    expect(plain("two\nrows", 20)).toEqual(["two", "rows"]);
    expect(plain("", 20)).toEqual([""]);
  });

  it("leave no single short word in the last one", () => {
    const text = "before it edits files and before most commands that change or send something.";
    expect(plain(text, 68)).toEqual([
      "before it edits files and before most commands that change or",
      "send something.",
    ]);
    expect(plain(text, 64)).toEqual([
      "before it edits files and before most commands that change or",
      "send something.",
    ]);
    expect(plain(text, 80)).toEqual([text]);
  });

  it("keep the colour of each word in every row", () => {
    const rows = foldWords(
      [
        "Press ",
        { text: "i", tone: "ice", bold: true },
        ", then Enter, to run ",
        { text: "/init", tone: "omega" },
        " now",
      ],
      16,
    );
    expect(rows.map((row) => row.map(({ text }) => text).join(""))).toEqual([
      "Press i, then",
      "Enter, to run",
      "/init now",
    ]);
    expect(rows.flat().find(({ text }) => text.trim() === "i")).toMatchObject({
      tone: "ice",
      bold: true,
    });
    expect(rows.flat().find(({ text }) => text.trim() === "/init")).toMatchObject({
      tone: "omega",
    });
  });

  it("cut only what is longer than a row, and count wide signs", () => {
    expect(plain("https://api.example.com/v1/models", 10)).toEqual([
      "https://ap",
      "i.example.",
      "com/v1/mod",
      "els",
    ]);
    for (const row of plain("これは長い文です。 もう一つ", 9))
      expect(cellWidth(row)).toBeLessThanOrEqual(9);
  });
});
