import { stripVTControlCharacters } from "node:util";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { cellWidth } from "../cell-width.js";
import {
  drawNewer,
  hasBarColumn,
  drawOmegasName,
  drawOwnMessage,
  isNamed,
  lighter,
  rowsLeftOut,
  thumbOf,
  withBar,
  withOmegasName,
  type NewerRow,
  type OwnMessageRow,
  type WaysDown,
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
const ways: WaysDown = {
  hasKeys: true,
  escGoesDown: true,
  escStops: false,
  hasMouse: true,
  findKey: undefined,
};
const newer = (columns: number, more: Partial<NewerRow> = {}): string =>
  drawNewer({
    rows: 33,
    isAbout: false,
    messages: 0,
    isWriting: false,
    hasCome: false,
    ways,
    columns,
    theme,
    isRead: false,
    ...more,
  });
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

describe("the row about newer text", () => {
  it("is one row, exactly as wide as the window", () => {
    for (const columns of WIDTHS)
      for (const more of [
        {},
        { rows: 1_234_567, isAbout: true, messages: 12 },
        { isWriting: true },
        { theme: plainTuiTheme },
      ])
        for (const escStops of [true, false]) {
          const row = newer(columns, { ...more, ways: { ...ways, escStops, findKey: "Ctrl+F" } });
          expect(cellWidth(plain(row)), JSON.stringify({ columns, more })).toBe(columns);
        }
  });

  it("says how much there is and how to get there; the words at its ends give way", () => {
    expect(plain(newer(100))).toMatch(
      /^ {13}Scrolled up · 33 lines below {2,}click or Esc: go to the newest line {4}$/u,
    );
    expect(plain(newer(100, { rows: 1 }))).toContain(" · 1 line below ");
    expect(plain(newer(120, { messages: 2, ways: { ...ways, findKey: "Ctrl+F" } }))).toMatch(
      /33 lines below · 2 new messages {2,}Ctrl\+F: find words · click or Esc: go to/u,
    );
    expect(plain(newer(120, { ways: { ...ways, findKey: "Ctrl+F" } }))).toMatch(
      /33 lines below {2,}Ctrl\+F: find words · click or Esc: go to/u,
    );
    expect(plain(newer(100, { messages: 1, ways: { ...ways, findKey: "Ctrl+F" } }))).toMatch(
      /Scrolled up · 33 lines below · 1 new message {2,}click or Esc: go to the newest line {4}$/u,
    );
    expect(plain(newer(60))).toMatch(
      /^ {3}Scrolled up · 33 lines below {2,}Esc: newest line {3}$/u,
    );
    expect(plain(newer(80, { messages: 1 }))).toMatch(
      /^ {4}Scrolled up · 33 lines below · 1 new message {2,}click or Esc: newest line {4}$/u,
    );
    expect(plain(newer(60, { messages: 1 }))).toMatch(
      /^ {3}33 lines below · 1 new message {2,}Esc: newest line {3}$/u,
    );
    expect(plain(newer(50))).toMatch(
      /^ {2}Scrolled up · 33 lines below {2,}Esc: newest line {2}$/u,
    );
    expect(plain(newer(40))).toMatch(/^ {2}33 lines below {2,}Esc: newest line {2}$/u);
  });

  it("a guess is not said to the row", () => {
    const said = (rows: number): string =>
      plain(newer(100, { rows, isAbout: true }))
        .split(" · ")[1]!
        .split("  ")[0]!;
    expect([4, 37, 123, 2_345, 61_234].map(said)).toEqual([
      "about 10 lines below",
      "about 40 lines below",
      "about 120 lines below",
      "about 2,300 lines below",
      "about 61,000 lines below",
    ]);
  });

  it("while Omega writes there is no number, and the row says what the next Esc does", () => {
    const working = {
      isWriting: true,
      hasCome: true,
      messages: 2,
      ways: { ...ways, escStops: true },
    };
    expect(plain(newer(100, working))).toMatch(
      /^ {13}Scrolled up · new text below {2,}click or Esc: go to the newest line · Esc again: stop {4}$/u,
    );
    expect(plain(newer(60, working))).toMatch(
      /^ {3}new text below {2,}Esc: newest line · Esc again: stop {3}$/u,
    );
    // Nothing came since the end was left: then nothing is called new.
    expect(plain(newer(100, { ...working, hasCome: false }))).toContain(" · newer text below ");
    // Something runs, but nothing is written: the number stands still.
    expect(plain(newer(100, { ways: { ...ways, escStops: true } }))).toContain("33 lines");
  });

  it("names no key while a question has them, and none that does something else", () => {
    expect(plain(newer(100, { ways: { ...ways, hasKeys: false, findKey: "Ctrl+F" } }))).toMatch(
      /below {2,}click: go to the newest line {4}$/u,
    );
    expect(plain(newer(100, { ways: { ...ways, hasKeys: false, hasMouse: false } })).trim()).toBe(
      "Scrolled up · 33 lines below",
    );
    // The message box has the Esc key in its vim mode.
    expect(plain(newer(100, { ways: { ...ways, escGoesDown: false, escStops: true } }))).toMatch(
      / click or End: go to the newest line {4}$/u,
    );
  });

  it("has an empty row above it, and the edge of a surface that only begins there stays out with it", () => {
    const { youBand, surface } = rolesOf(theme);
    const words = "  some words";
    expect(rowsLeftOut([words, ""])).toBe(0);
    expect(rowsLeftOut(["", words])).toBe(1);
    expect(rowsLeftOut([words, paint(surface!, " code ")])).toBe(1);
    expect(rowsLeftOut([words, paint(youBand!, "      ")])).toBe(1);
    expect(rowsLeftOut([words, "  \u001b[38;2;1;2;3m▄▄▄▄\u001b[39m"])).toBe(1);
    expect(rowsLeftOut([paint(youBand!, "      "), paint(youBand!, " You  ")])).toBe(2);
    expect(rowsLeftOut(["  ▄▄▄▄", paint(youBand!, " You  ")])).toBe(2);
    expect(rowsLeftOut([paint(youBand!, " You  "), paint(youBand!, " words")])).toBe(1);
    // A title of which nothing more is seen stays out, one that is closed below stands.
    const [title, air, line] = [" JavaScript", "  ", " const a"].map((row) =>
      paint(surface!, row),
    ) as [string, string, string];
    expect(rowsLeftOut([words, "", "  ▄▄▄▄", title, air])).toBe(3);
    expect(rowsLeftOut(["", "  ▄▄▄▄", title, air, line])).toBe(1);
    expect(rowsLeftOut(["  ▄▄▄▄", title, "  ▀▀▀▀"])).toBe(1);
  });

  it("is the same row in every place for a reader that says each row that changes", () => {
    const rows = [1, 50, 900].map((count) =>
      newer(100, { rows: count, messages: count, isRead: true }),
    );
    expect(new Set(rows).size).toBe(1);
    expect(rows[0]).toBe("             Newer text below · click or Esc: go to the newest line");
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
        `${row}\u001b[0m${bar}\u001b[2m▐\u001b[0m`,
      );
    }
    expect([30, 39, 40, 80, 200].map(hasBarColumn)).toEqual([false, false, true, true, true]);
  });
});
