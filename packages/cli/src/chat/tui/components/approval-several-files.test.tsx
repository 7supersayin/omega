/**
 * Several new files on one card. All names stand on it, their texts stand one behind the other, and the mark stands on a yes only when every line
 * of every file has been on the screen: then the person has seen what three cards would have shown. A hand that only presses Enter reads on.
 */
import { cleanup, render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editsAnswer } from "../../command-yes.js";
import type { CardYes } from "../../types.js";
import { keyAlone, noAnswerBefore, promptTakesEnter } from "../prompt-ready.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import type { TuiApprovalDecision, TuiApprovalRequest } from "../types.js";
import { approvalEnterDefault } from "./approval-default-tier.js";
import { layoutDetailRows } from "./approval-card-text.js";
import { ApprovalOverlay } from "./ApprovalOverlay.js";
import { withoutFrame } from "./card-frame.test-helper.js";

vi.setConfig({ testTimeout: 60_000 });
beforeEach(noAnswerBefore);
afterEach(cleanup);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const UP = "\u001b[A";
const DOWN = "\u001b[B";
const ENTER = "\r";
const ANSI = new RegExp(`${String.fromCodePoint(27)}\\[[0-9;:]*m`, "gu");
/** Longer than the time in which nobody can have read the card, and than the one behind the last lines. */
const READ = 1_400;
const LAST = 3_200;

type File = readonly [name: string, lines: readonly string[]];
const linesOf = (name: string, count: number): File => [
  name,
  Array.from({ length: count }, (_, at) => `${name} line ${at + 1}`),
];
const SHORT: readonly File[] = [
  linesOf("index.html", 3),
  linesOf("hours.html", 2),
  linesOf("style.css", 2),
];
const LONG: readonly File[] = [
  linesOf("index.html", 27),
  linesOf("hours.html", 30),
  linesOf("style.css", 86),
];

function requestFor(files: readonly File[], marksYes = true): TuiApprovalRequest {
  const yes: CardYes = {
    title: `write ${files.length} new files`,
    place: "shop",
    once: files.length === 2 ? "yes, both" : `yes, all ${files.length}`,
    ...editsAnswer(["shop"]),
    files: files.map(([name, lines]) => ({ name, lines: lines.length })),
    ...(marksYes ? { marksYes: true as const } : {}),
  };
  return {
    id: "files",
    command: `write ${files.length} new files`,
    detail: files
      .map(([name, lines]) =>
        [`@@ new file ${name} · ${lines.length} lines @@`, ...lines.map((line) => `+${line}`)].join(
          "\n",
        ),
      )
      .join("\n"),
    risk: "high",
    factor: "file_edit",
    kind: "file_edit",
    fromLocalGate: true,
    workspaceContained: true,
    allowedDecisions: ["once", "session", "deny"],
    yes,
  };
}

async function cardOf(
  request: TuiApprovalRequest,
  [columns, rows]: readonly [number, number] = [100, 40],
) {
  const answers: TuiApprovalDecision[] = [];
  const element = (height: number) => (
    <ApprovalOverlay
      theme={defaultTuiTheme}
      request={request}
      columns={columns}
      rows={height}
      draft={() => ""}
      onStrayInput={() => undefined}
      onDecide={(decision) => {
        answers.push(decision);
      }}
    />
  );
  const view = render(element(rows));
  Object.defineProperty(view.stdout, "columns", { value: columns, configurable: true });
  await promptTakesEnter();
  await wait(READ);
  const text = (): string => withoutFrame((view.lastFrame() ?? "").replace(ANSI, ""));
  const marked = (): string => /❯ (.*)/u.exec(text())?.[1]?.trim() ?? "";
  return {
    answers,
    text,
    marked,
    flat: () => text().replace(/\s+/gu, " "),
    press: async (key: string, then = 200) => {
      view.stdin.write(key);
      await wait(then);
    },
    lower: (height: number) => view.rerender(element(height)),
  };
}

describe("the card of several new files", () => {
  it("says all names with their lines, and each text stands under its name, numbered from 1", async () => {
    const card = await cardOf(requestFor(SHORT));
    expect(card.flat()).toContain("Omega wants to write 3 new files in shop");
    expect(card.flat()).toContain("index.html 3 lines, hours.html 2 lines, style.css 2 lines");
    const rows = card
      .text()
      .split("\n")
      .map((row) => row.trim());
    const at = (words: string): number => rows.findIndex((row) => row === words);
    expect(
      [at("index.html New file, 3 lines"), at("index.html  New file, 3 lines")].some(
        (row) => row >= 0,
      ),
    ).toBe(true);
    expect(rows.filter((row) => /^1 \+ {2}\S+ line 1$/u.test(row))).toHaveLength(3);
    expect(card.flat()).toContain("Yes, all 3 No Yes, and all edits in shop in this chat");
  });

  it("with everything on the screen the mark stands on the yes, and an Enter gives it", async () => {
    const card = await cardOf(requestFor(SHORT));
    expect(card.marked()).toBe("Yes, all 3");
    await card.press(ENTER, 700);
    expect(card.answers).toEqual(["once"]);
  });

  it("where the card of one of them would not mark its yes, an Enter alone is the no, also with everything on the screen", async () => {
    const card = await cardOf(requestFor(SHORT, false));
    expect(card.marked()).toBe("No");
    await card.press(ENTER, 700);
    expect(card.answers).toEqual(["deny"]);
    const other = await cardOf(requestFor(SHORT, false));
    await other.press(UP);
    expect(other.marked()).toBe("Yes, all 3");
    await other.press(ENTER, 700);
    expect(other.answers).toEqual(["once"]);
  });

  it.each([300, 700, 1_200])(
    "a hand that presses Enter every %i ms gives no yes before all of it was there",
    async (beat) => {
      const card = await cardOf(requestFor(LONG));
      expect(card.marked()).toMatch(/^Show the rest first, \d+ more lines$/u);
      const seen = new Set<string>();
      const look = (): void => {
        for (const [found] of card.text().matchAll(/\S+ line \d+/gu)) seen.add(found);
      };
      look();
      const until = Date.now() + 25_000;
      while (Date.now() < until && card.answers.length === 0) {
        await card.press(ENTER, beat);
        if (card.answers.length === 0) look();
      }
      if (card.answers.length > 0) expect(seen.size).toBe(27 + 30 + 86);
      expect(card.answers.every((answer) => answer === "once")).toBe(true);
    },
  );

  it("before that, the yes names each file that was not seen to its end", async () => {
    const card = await cardOf(requestFor(LONG));
    await card.press(ENTER, 1_300);
    expect(card.marked()).toBe("Show more");
    // The first page ends within the first or the second file.
    expect(card.flat()).toMatch(
      /Yes, all 3, also to \d+ lines you have not seen \((?:index\.html, )?hours\.html, style\.css\) No (?:You )?❯ Show more/u,
    );
  });

  it("says how many lines are left, and counts no row that is no line of a file", async () => {
    const card = await cardOf(requestFor(LONG));
    const there = [...card.text().matchAll(/\S+ line \d+/gu)].length;
    expect(card.marked()).toBe(`Show the rest first, ${27 + 30 + 86 - there} more lines`);
  });

  it("a list of names that marks no yes is read first too: the mark stands on the rest, and on the no at the end", async () => {
    const files = Array.from({ length: 8 }, (_, nth) => linesOf(`page-${nth + 1}.html`, 9));
    const card = await cardOf(requestFor(files, false));
    expect(card.marked()).toMatch(/^Show the rest first/u);
    for (let nth = 0; nth < 9 && !card.text().includes("Yes, and all edits"); nth += 1) {
      await card.press(ENTER, 1_300);
      expect(card.answers).toEqual([]);
    }
    expect(card.marked()).toBe("No");
  });

  it("a page that begins in the middle of a file says which one it is, and from which line", async () => {
    const card = await cardOf(requestFor(LONG));
    for (let page = 0; page < 3; page += 1) {
      await card.press(ENTER, 1_300);
      const [, name, line] = /\+ {2}(\S+) line (\d+)/u.exec(card.text())!;
      expect(card.flat()).toContain(
        `Omega wants to write 3 new files in shop ${name}, from line ${line} `,
      );
    }
  });

  it.each([
    ["at once", 0],
    ["after they had time to be read", READ],
  ])("a window that grows brings rows: %s the text goes on behind them", async (_when, stood) => {
    const card = await cardOf(requestFor(LONG), [100, 30]);
    const lines = (): string[] =>
      [...card.text().matchAll(/\+ {2}(\S+ line \d+)/gu)].map(([, line]) => line!);
    const inSmall = lines().at(-1);
    card.lower(44);
    await wait(60);
    const inLarge = lines().at(-1);
    expect(inLarge).not.toBe(inSmall);
    if (stood > 0) await wait(stood);
    await card.press(ENTER, 700);
    expect(lines()[0]).toBe(stood === 0 ? inSmall : inLarge);
  });

  it("in a narrow window the names stay, and the number goes", async () => {
    const card = await cardOf(requestFor(LONG), [60, 30]);
    await card.press(ENTER, 1_300);
    expect(card.flat()).toMatch(
      /Yes, all 3, also to what you have not seen of (?:index\.html, )?hours\.html, style\.css No/u,
    );
  });

  it("after all of it was read, the mark stands on the yes, or on the no where it may not stand there", async () => {
    for (const [marksYes, mark] of [
      [true, "Yes, all 3"],
      [false, "No"],
    ] as const) {
      const card = await cardOf(
        requestFor([linesOf("a.txt", 20), linesOf("b.txt", 20), linesOf("c.txt", 5)], marksYes),
      );
      for (let nth = 0; nth < 8 && !card.text().includes("Yes, and all edits"); nth += 1)
        await card.press(ENTER, 1_300);
      expect(card.marked()).toBe(mark);
      expect(card.flat()).not.toContain("have not seen");
      await wait(LAST);
      await card.press(ENTER, 700);
      expect(card.answers).toEqual([marksYes ? "once" : "deny"]);
    }
  });

  it("seven files and more are a list of names, one below the other", async () => {
    const files = Array.from({ length: 8 }, (_, nth) => linesOf(`page-${nth + 1}.html`, 2));
    const card = await cardOf(requestFor(files, false), [100, 60]);
    const rows = card
      .text()
      .split("\n")
      .map((row) => row.trim());
    for (const [name] of files) expect(rows).toContain(`${name} 2 lines`);
    expect(card.marked()).toBe("No");
  });

  it("in a window that gets too low for the names no yes is taken", async () => {
    const files = Array.from({ length: 10 }, (_, nth) => linesOf(`page-${nth + 1}.html`, 2));
    const card = await cardOf(requestFor(files, false), [100, 60]);
    card.lower(12);
    await wait(READ);
    for (const key of ["1", ENTER, "y", ENTER]) await card.press(key, 700);
    expect(card.answers.filter((answer) => answer !== "deny")).toEqual([]);
  });

  it("puts a name into marks that could be read as two", async () => {
    const card = await cardOf(
      requestFor([
        ["index.html 27 lines, hours.html", ["a"]],
        ["b.txt", ["b"]],
      ]),
    );
    expect(card.flat()).toContain("“index.html 27 lines, hours.html” 1 line, b.txt 1 line");
  });
});

describe("the lines between two files", () => {
  it("cannot be made by a file: its own rows stand in, also the rest of a long line", () => {
    const name = "style.css  New file, 86 lines";
    const long = `${"x".repeat(60)} ${name}`;
    for (const width of [40, 60, 90]) {
      const rows = layoutDetailRows(
        [
          `@@ new file a.txt · 2 lines @@`,
          `+${long}`,
          `+${name}`,
          "@@ new file b.txt · 1 line @@",
          "+b",
        ].join("\n"),
        width,
        true,
      );
      const heads = rows.filter(({ tone }) => tone === "hunk").map(({ text }) => text);
      expect(heads).toEqual(["a.txt  New file, 2 lines", "", "b.txt  New file, 1 line"]);
      expect(
        rows
          .filter(({ tone }) => tone === "add")
          .every(({ text, goesOn }) => goesOn === true || text.startsWith("+")),
      ).toBe(true);
      expect(rows.map(({ file }) => file)).toEqual(
        rows.map((_, at) => (at < rows.length - 3 ? "a.txt" : "b.txt")),
      );
    }
  });
});

it("an Enter alone is no yes to several where the gate does not say so, whatever else the request says", () => {
  expect(approvalEnterDefault(requestFor(SHORT))).toBe("once");
  expect(approvalEnterDefault(requestFor(SHORT, false))).toBe("deny");
  expect(approvalEnterDefault({ ...requestFor(SHORT), workspaceContained: false })).toBe("deny");
  expect(approvalEnterDefault({ ...requestFor(SHORT), hasHiddenControlCharacters: true })).toBe(
    "deny",
  );
});

it("Down is the no, as on every card", async () => {
  const card = await cardOf(requestFor(SHORT));
  await card.press(DOWN);
  await keyAlone();
  expect(card.marked()).toBe("No");
});
