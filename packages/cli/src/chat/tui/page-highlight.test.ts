import { describe, expect, it } from "vitest";
import { guessLanguage, highlightLines, languageOfFile } from "./syntax-highlight.js";

const PAGE = [
  "<!DOCTYPE html>",
  '<html lang="en">',
  "<head>",
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  "<style>",
  "  * { box-sizing: border-box; }",
  "  body { margin: 0; background: #efe6d8; font-family: Georgia, serif; line-height: 1.45; }",
  "  /* the rows",
  "     of the menu */",
  "  .item:hover { color: rgb(1, 2, 3); }",
  "  @media print {",
  "    body { padding: 0 !important; }",
  "  }",
  "</style>",
  "</head>",
  "<body>",
  "  <!-- Change the prices",
  "       below. -->",
  "  <h1>Our Cafe</h1>",
  "  <p>Tomato &amp; Basil, 6 < 7, it's good</p>",
  "  <img",
  '    src="soup.jpg"',
  "    hidden>",
  "",
  "  <script>",
  '    const open = () => document.querySelector("h1");',
  "  </script>",
  "</body>",
  "</html>",
];
const piecesOf = (line: string, file = "menu.html") =>
  highlightLines([line], languageOfFile(file)!)[0]!;
const kindOf = (line: string, word: string, file?: string) =>
  piecesOf(line, file).find(({ text }) => text === word)?.kind;

describe("the colours of a page", () => {
  it("are known for pages and style sheets, by the end of a file's name and by the word above a block", () => {
    for (const name of ["index.html", "a.htm", "logo.svg", "feed.xml", "App.vue"])
      expect(languageOfFile(name)).toBe("page");
    for (const name of ["style.css", "a.scss", "b.less"])
      expect(languageOfFile(name)).toBe("sheet");
    expect(guessLanguage("html")).toBe("page");
    expect(guessLanguage("css")).toBe("sheet");
  });

  it("take nothing away and add nothing, for all lines at once and for each alone", () => {
    const whole = highlightLines(PAGE, "page");
    expect(whole.map((line) => line.map(({ text }) => text).join(""))).toEqual(PAGE);
    for (const line of PAGE)
      for (const file of ["menu.html", "style.css"])
        expect(
          piecesOf(line, file)
            .map(({ text }) => text)
            .join(""),
        ).toBe(line);
  });

  it("know the tags, their words, what stands in quotes, and leave the text alone", () => {
    const line = '  <a class="button" href="hours.html">See opening hours</a>';
    expect(kindOf(line, "a")).toBe("keyword");
    expect(kindOf(line, "class")).toBe("builtin");
    expect(kindOf(line, '"button"')).toBe("string");
    expect(kindOf(line, "See opening hours")).toBeUndefined();
    expect(
      piecesOf(line)
        .filter(({ kind }) => kind === "plain")
        .map(({ text }) => text),
    ).toContain(">See opening hours</");
    expect(piecesOf("  Come in, sit down and stay a while.")).toEqual([
      { text: "  Come in, sit down and stay a while.", kind: "plain" },
    ]);
  });

  it("know what a line without a tag belongs to when all lines are there", () => {
    const whole = highlightLines(PAGE, "page");
    const kinds = (line: string): string[] => [
      ...new Set(whole[PAGE.indexOf(line)]!.map(({ kind }) => kind)),
    ];
    expect(kinds("     of the menu */")).toEqual(["comment"]);
    expect(kinds("       below. -->")).toEqual(["comment"]);
    expect(whole[PAGE.indexOf("    hidden>")]).toContainEqual({ text: "hidden", kind: "builtin" });
    expect(
      whole[PAGE.indexOf('    const open = () => document.querySelector("h1");')],
    ).toContainEqual({ text: "const", kind: "keyword" });
    expect(whole[PAGE.indexOf("  <h1>Our Cafe</h1>")]).toContainEqual({
      text: "h1",
      kind: "keyword",
    });
  });

  it("know a rule of a style sheet, also alone in a page", () => {
    const rule =
      "  h2 { margin: 2rem 0 1rem; border-bottom: 1px solid #d9c9b4; color: rgb(1, 2, 3); }";
    for (const file of ["menu.html", "style.css"]) {
      expect(kindOf(rule, "h2", file)).toBe("keyword");
      expect(kindOf(rule, "margin", file)).toBe("builtin");
      expect(kindOf(rule, "2rem", file)).toBe("number");
      expect(kindOf(rule, "#d9c9b4", file)).toBe("number");
      expect(kindOf(rule, "rgb", file)).toBe("function");
    }
    expect(kindOf("a:hover { color: red; }", "hover", "style.css")).toBe("type");
    expect(kindOf("a:hover { color: red; }", "color", "style.css")).toBe("builtin");
    expect(kindOf(".fade { opacity: .5 }", "fade", "style.css")).toBe("type");
    expect(kindOf("@media print {", "@media")).toBe("keyword");
    const rest = "6px solid #a4502f; font-size: 1rem; }";
    expect([
      kindOf(rest, "6px"),
      kindOf(rest, "solid"),
      kindOf(rest, "#a4502f"),
      kindOf(rest, "font-size"),
    ]).toEqual(["number", "type", "number", "builtin"]);
  });

  it("end for every line, whatever stands in it", () => {
    for (const line of [
      "<",
      "<<a",
      '<a b="',
      "<!--",
      "-->",
      "/*",
      "*/",
      "{",
      "@",
      "#",
      "a:",
      "<style>a{",
      "</style",
      "\t\u{1F600} é <ü>",
      "'",
      "<a b='c",
      "<br/>x",
    ])
      for (const file of ["menu.html", "style.css"])
        expect(
          piecesOf(line, file)
            .map(({ text }) => text)
            .join(""),
        ).toBe(line);
  });
});
