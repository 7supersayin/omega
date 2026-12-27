import { stripVTControlCharacters } from "node:util";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { cellWidth } from "../cell-width.js";
import { surfaceEdge, surfaceWidth } from "./page.js";
import {
  drawNews,
  hasBarColumn,
  drawOmegasName,
  drawOwnMessage,
  isNamed,
  lighter,
  thumbOf,
  withBar,
  withOmegasName,
  type OwnMessageRow,
} from "./scroll-rows.js";
import {
  defaultTuiTheme,
  plainTuiTheme,
  resolveTuiTheme,
  rolesOf,
  setAutoThemeBackground,
  setTuiColourDepth,
  tuiColourDepth,
} from "./theme.js";

const depth = tuiColourDepth();
afterAll(() => setTuiColourDepth(depth));
beforeEach(() => setTuiColourDepth("truecolor"));

const TEXTS = [
  "short",
  "why is the checkout so slow? ".repeat(20),
  "first\n\nsecond",
  "中文字 👍🏽 ".repeat(40),
  "",
  "שלום ".repeat(30),
];
const WIDTHS = [20, 24, 40, 59, 60, 79, 80, 120, 240];
const theme = defaultTuiTheme;
const paint = (hex: string, text = ""): string =>
  `\u001b[48;2;${[1, 3, 5].map((from) => Number.parseInt(hex.slice(from, from + 2), 16)).join(";")}m${text}`;

const own = (text: string, columns: number, more: Partial<OwnMessageRow> = {}): string =>
  drawOwnMessage({ text, columns, theme, hasMouse: true, ...more });
const plain = stripVTControlCharacters;

describe("the own message at the top", () => {
  it("is one row, exactly as wide as the window, whatever it holds", () => {
    for (const columns of WIDTHS)
      for (const text of TEXTS)
        for (const more of [{}, { theme: plainTuiTheme }, { hasMouse: false }]) {
          const row = own(text, columns, more);
          expect(row).not.toContain("\n");
          expect(cellWidth(plain(row)), JSON.stringify({ columns, text: text.slice(0, 20) })).toBe(
            columns,
          );
          expect(plain(row)).toMatch(/^ *You /u);
        }
  });

  it("says who, the first words, and at the right how to go there", () => {
    const words = "why is the checkout so slow?";
    expect(plain(own(words, 100))).toMatch(
      /^ {5}You {5}why is the checkout so slow\? {2,}click or Shift\+Up: go to it {4}$/u,
    );
    expect(plain(own(words, 100, { hasMouse: false }))).toMatch(
      /slow\? {2,}Shift\+Up: go to it {4}$/u,
    );
    expect(plain(own(words, 60))).toMatch(
      /^ {3}You {2}why is the checkout so slow\? {2,}click or Shift\+Up {3}$/u,
    );
    expect(plain(own(words, 50))).toMatch(
      /^ {2}You {2}why is the checkout so slow\? +click(?: or Shift\+Up)? {2}$/u,
    );
    expect(plain(own(words, 42))).toMatch(/^ {2}You {2}why is the checkout so slow\? *$/u);
    expect(plain(own("a message\n\nof some\nlines", 100))).toMatch(
      /You {5}a message {2}and 2 more lines {2,}click or/u,
    );
    expect(plain(own("a message\n\nof some lines", 60))).toMatch(
      /You {2}a message … {2,}click or Shift\+Up {3}$/u,
    );
    expect(plain(own(words.repeat(20), 100))).toMatch(/… {2}click or Shift\+Up: go to it {4}$/u);
    expect(plain(own(words, 30))).toMatch(/^ *You {2}why is the checkout.*…/u);
  });

  it("names no way there while a list or a question has the keys, and its hint is quiet all through", () => {
    const words = "why is the checkout so slow?";
    for (const columns of WIDTHS)
      expect(plain(own(words, columns, { hasKeys: false }))).not.toMatch(/click|Shift/u);
    expect(plain(own("a message\nof two lines", 100, { hasKeys: false }))).toMatch(
      /You {5}a message {2}and 1 more line +$/u,
    );
    const { dim, bright } = rolesOf(theme);
    const ink = (hex: string): string => paint(hex).replace("[48;", "[38;");
    const row = own(words, 100);
    expect(row).toContain(`${ink(dim)}click or Shift+Up: go to it`);
    expect(row.split(ink(bright))).toHaveLength(2 + (rolesOf(theme).you === bright ? 1 : 0));
  });

  it("stands on the lighter band of the person, and without colour nothing is reversed", () => {
    expect(own("a", 60)).toContain(paint(rolesOf(theme).youLanding!));
    const row = own("a", 60, { theme: plainTuiTheme });
    expect(row).toContain("\u001b[1mYou");
    expect(row).not.toMatch(/\u001b\[(?:7|[34]8;)/u);
  });

  it("the message that one went to settles from the lighter band to its own, edges and all, and nothing else of the picture", () => {
    const { youBand, youLanding, surface } = rolesOf(theme);
    const edge = (hex: string): string => paint(hex).replace("[48;", "[38;");
    const picture = (hex: string): string => `${edge(hex)}▄▄${paint(hex)} You ${paint(surface!)} x`;
    expect(youLanding).not.toBe(youBand);
    expect(lighter(picture(youBand!), theme, 1)).toBe(picture(youLanding!));
    expect(lighter(picture(youBand!), theme, 0)).toBe(picture(youBand!));
    const half = lighter(picture(youBand!), theme, 0.5);
    expect([picture(youLanding!), picture(youBand!)]).not.toContain(half);
    expect(half).toContain(`${paint(surface!)} x`);
    expect(lighter("You", plainTuiTheme, 1)).toBe("You");
  });

  it("has the name in the margin of a wide window, on the page and not on the band; without a band it stands before the words", () => {
    const { youLanding } = rolesOf(theme);
    const row = own("a", 100);
    expect(row.slice(0, row.indexOf("You"))).not.toContain("[48;");
    expect(row.indexOf(paint(youLanding!))).toBeGreaterThan(row.indexOf("You"));
    const narrow = own("a", 90);
    expect(narrow.indexOf(paint(youLanding!))).toBeLessThan(narrow.indexOf("You"));
    expect(plain(own("a message", 100, { theme: plainTuiTheme }))).toContain("You  a message");
  });

  it("holds nothing of a pasted text that a terminal would obey, and nothing that turns its direction round", () => {
    const text =
      "\u001b[2Jgone\u0007 \u001b]0;title\u0007hello\u202eevil\u2066 world\u061c\u200f\u009b1m";
    for (const more of [{}, { theme: plainTuiTheme }]) {
      const row = own(text, 100, more);
      expect(row.replace(/\u001b\[[\d;]*m/gu, "")).not.toMatch(
        /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u,
      );
      expect(plain(row)).toMatch(/^ +You {2,}gone helloevil world {2,}click or/u);
    }
  });
});

describe("the name of Omega at the first words that one sees", () => {
  const text = `${" ".repeat(13)}Ask once for the whole cart.`;

  it("stands in the margin of a wide window, and nothing of the row moves", () => {
    for (const isDone of [true, false]) {
      const row = withOmegasName(text, 100, theme, isDone);
      expect(plain(row)).toBe(
        `${isDone ? " \u25c6 Omega" : "   Omega"}${" ".repeat(5)}Ask once for the whole cart.`,
      );
      expect(isNamed(row, 100)).toBe(true);
    }
    // The colours that were on before the words are still on.
    const code = `${" ".repeat(10)}${paint(rolesOf(theme).surface!, "   const a")}\u001b[0m`;
    expect(withOmegasName(code, 100, theme, true)).toContain(
      paint(rolesOf(theme).surface!, "   const a"),
    );
    expect(withOmegasName("something stands there", 100, theme, true)).toBe(
      "something stands there",
    );
    expect(isNamed(text, 100)).toBe(false);
  });

  it("has the accent of a terminal with sixteen colours", () => {
    setTuiColourDepth("ansi16");
    setAutoThemeBackground("dark");
    expect(drawOmegasName(60, resolveTuiTheme("auto"), true)).toContain("\u001b[36m\u25c6 Omega");
    setAutoThemeBackground(undefined);
    expect(drawOmegasName(60, plainTuiTheme, true)).toContain("\u001b[1m\u25c6 Omega");
  });

  it("has a row of its own in a narrow window, as wide as the window", () => {
    expect(plain(drawOmegasName(60, theme, true))).toBe(" \u25c6 Omega".padEnd(60));
    expect(plain(drawOmegasName(60, theme, false))).toBe("   Omega".padEnd(60));
    expect(
      [" \u25c6 Omega", "   Omega", "   Omega said so"].map((row) => isNamed(row, 60)),
    ).toEqual([true, true, false]);
  });
});

describe("the line about a new message", () => {
  it("is these two words in the middle, in a row as wide as the window", () => {
    for (const columns of WIDTHS) {
      const row = plain(drawNews(columns, theme));
      expect(cellWidth(row)).toBe(columns);
      expect(row.trim()).toBe("New message");
      const [left, right] = [row.indexOf("New"), row.trimEnd().length].map((at) => at - surfaceEdge(columns));
      expect(Math.abs(left! - (surfaceWidth(columns) - right!))).toBeLessThanOrEqual(1);
    }
  });

  it("has no band and one colour, and bold letters where there is none", () => {
    expect(drawNews(100, theme)).not.toContain("\u001b[48;");
    expect(drawNews(100, plainTuiTheme)).toContain("\u001b[1mNew message");
  });
});

describe("the scroll bar", () => {
  it("shows the share that is seen and where it is, touches the upper end only at the start and the lower one never", () => {
    const seen = 20;
    const all = 400;
    let before = 0;
    for (let above = 0; above < all - seen; above += 1) {
      const { from, to } = thumbOf({ above, seen, all }, 20)!;
      expect(to - from).toBe(2);
      expect(from - before, `at ${above}`).toBeGreaterThanOrEqual(0);
      expect(from - before, `at ${above}`).toBeLessThanOrEqual(1);
      expect(from === 0).toBe(above === 0);
      expect(to).toBeLessThan(20);
      before = from;
    }
    expect(before, "just above the end it is just above the end").toBe(17);
    expect(thumbOf({ above: 5, seen: 20, all: 40 }, 20)).toEqual({ from: 3, to: 13 });
    // Hardly more than the window, a chat of 60,000 rows, and a window of few rows.
    expect(thumbOf({ above: 1, seen: 20, all: 21 }, 20)).toEqual({ from: 1, to: 19 });
    expect(thumbOf({ above: 59_970, seen: 20, all: 60_000 }, 20)).toEqual({ from: 17, to: 19 });
    expect(thumbOf({ above: 9, seen: 5, all: 60 }, 5)).toEqual({ from: 1, to: 3 });
    expect(thumbOf({ above: 9, seen: 4, all: 60 }, 4)).toBeUndefined();
  });

  it("stands in the last column whatever the row holds, and takes no colour where there is none", () => {
    const bar = "\u001b[80G";
    for (const row of ["", "words", paint("#123456", "x".repeat(80))]) {
      expect(withBar(row, 80, theme, true).startsWith(`${row}\u001b[0m${bar}`)).toBe(true);
      expect(withBar(row, 80, theme, true)).not.toBe(withBar(row, 80, theme, false));
      // Without colour only the thumb is there: two bars of one look would say nothing.
      expect(withBar(row, 80, plainTuiTheme, false)).toBe(row);
      expect(withBar(row, 80, plainTuiTheme, true)).toBe(
        `${row}\u001b[0m${bar}▐\u001b[0m`,
      );
    }
    expect([30, 39, 40, 80, 200].map(hasBarColumn)).toEqual([false, false, true, true, true]);
  });
});
