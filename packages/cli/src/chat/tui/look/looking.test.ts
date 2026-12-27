/** What stands on the screen of a file, where it stays, and that no sign in a file can do anything to the terminal. */
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FileLines, lookForFilesIn } from "../answer-files.js";
import { lookAtFile, type Looking, lookInto } from "./looking.js";

let shop: string;
const opened: Looking[] = [];
beforeEach(() => {
  shop = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-looking-")));
});
afterEach(() => {
  for (const look of opened.splice(0)) look.close();
  lookForFilesIn(undefined);
  rmSync(shop, { recursive: true, force: true });
});
const put = (name: string, text: string | Buffer): string => {
  const file = path.join(shop, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const open = async (name: string, text?: string | Buffer, line?: number): Promise<Looking> => {
  const file = text === undefined ? path.join(shop, name) : put(name, text);
  const look = await lookInto({ name, path: file, line }, [shop]);
  if ("why" in look) throw new Error(look.why);
  opened.push(look);
  return look;
};
const words = (look: Looking, width = 80, height = 10): string[] =>
  look
    .screen(width, height)
    .rows.map(({ number, parts }) => `${number ?? ""}|${parts.map(({ text }) => text).join("")}`);
const numbered = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, at) => `line ${from + at}\n`).join("");
const settled = async (is: () => boolean): Promise<void> => {
  await vi.waitFor(() => expect(is()).toBe(true), { timeout: 5_000, interval: 5 });
};
/** Beside each other the drawing and the counting take turns. */
const steps = (many = 6): Promise<void> => new Promise((done) => setTimeout(done, many * 5));

describe("reading", () => {
  it("shows the beginning with numbers, goes a row and a page on, and stops at both ends", async () => {
    const look = await open("a.txt", numbered(1, 100));
    expect(words(look)).toEqual(Array.from({ length: 10 }, (_, at) => `${at + 1}|line ${at + 1}`));
    look.scroll(1);
    expect(words(look)[0]).toBe("2|line 2");
    look.page(1);
    expect(words(look)[0]).toBe("10|line 10");
    look.toEnd();
    expect(words(look).at(-1)).toBe("100|line 100");
    look.scroll(5);
    expect(words(look).at(-1)).toBe("100|line 100");
    look.scroll(-500);
    expect(words(look)[0]).toBe("1|line 1");
  });

  it("opens at the line that was named, one third down, and marks it", async () => {
    const look = await open("a.txt", numbered(1, 100), 50);
    const { rows, lines, percent } = look.screen(80, 12);
    expect(rows.findIndex(({ isNamed }) => isNamed)).toBe(4);
    expect(rows[4]?.number).toBe("50");
    expect(lines).toEqual([46, 57]);
    expect(percent).toBeGreaterThan(50);
    expect(look.markedLine).toBe(50);
    look.toBeginning();
    look.screen(80, 12);
    expect(look.markedLine).toBeUndefined();
  });

  it("breaks a long line, numbers it once, and stays on it when the window gets narrow", async () => {
    const look = await open(
      "a.txt",
      `${numbered(1, 20)}${"0123456789".repeat(20)}\n${numbered(22, 60)}`,
      21,
    );
    const wide = look.screen(65, 12).rows.filter(({ isNamed }) => isNamed);
    expect(wide.map(({ number }) => number)).toEqual(["21", "", "", ""]);
    look.scroll(5);
    const [top] = words(look, 65, 12);
    expect(top).toMatch(/^\|0123/u);
    expect(words(look, 30, 12)[0]).toMatch(/^\|\d{10}/u);
    expect(words(look, 65, 12)[0]).toBe(top);
  });

  it("breaks a line of words between two words, and leaves nothing out", async () => {
    const said =
      "The quick brown fox jumps over the lazy dog and runs into the wood behind the house.";
    const rows = words(await open("a.txt", `${said}\n`), 33, 10).map((row) =>
      row.replace(/^\d*\|/u, ""),
    );
    expect(rows.join("")).toBe(said);
    expect(rows.slice(0, -1).every((row) => row.endsWith(" "))).toBe(true);
  });

  it.each(["one.json", "one.log"])(
    "comes to rest in %s, a file of one single line",
    async (name) => {
      const look = await open(
        name,
        `[${'{"id":17,"name":"Ada","price":19.9},'.repeat(300_000)}{}]`,
      );
      words(look, 100, 20);
      look.toEnd();
      await vi.waitFor(() => expect(words(look, 100, 20).at(-1)).toMatch(/\{\}\]$/u));
      await settled(() => look.lineCount !== undefined && (!look.isLog || look.areErrorsCounted));
      await steps(20);
      words(look, 100, 20);
      const drawn = look.version();
      for (let again = 0; again < 10; again += 1) {
        words(look, 100, 20);
        await steps(1);
      }
      expect(look.version()).toBe(drawn);
    },
  );

  it("knows an empty file", async () => {
    const look = await open("a.txt", "");
    expect([words(look), look.isEmpty, look.lineCount]).toEqual([[], true, 0]);
  });
});

describe("no sign in a file does anything", () => {
  it("writes out what steers a terminal, turns the text or is not seen", async () => {
    const evil = "a\u001b[2Jb\u0007c\u009b31md\u202ee\u200bf\u001b]0;title\u0007g\rh";
    const text = words(await open("ask.txt", `${evil}\n❯ Yes\n`));
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what must not be there
    expect(text.join("\n")).not.toMatch(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u200b]/u,
    );
    expect(text[0]).toBe(
      "1|a\\u001b[2Jb\\u0007c\\u009b31md\\u202ee\\u200bf\\u001b]0;title\\u0007g\\u000dh",
    );
    // Nothing can look like the marked line of a question.
    expect(text[1]).toBe("2|» Yes");
  });

  it("cuts an order in no way that brings it back, in a line that is read in parts", async () => {
    const look = await open(
      "long.txt",
      `${"x".repeat(32 * 1024 - 1)}\u001b[2J${"y".repeat(40_000)}\n`,
    );
    let all = "";
    look.screen(120, 20);
    for (let page = 0; page < 60; page += 1) {
      for (const { parts } of look.screen(120, 18).rows)
        all += parts.map(({ text }) => text).join("");
      look.scroll(18);
    }
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what must not be there
    expect(all).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/u);
    expect(all).toContain("\\u001b[2J");
  });

  it("hides keys as every screen does, also a key in several lines and one that a cut goes through", async () => {
    const key = `sk-ant-api03-${"A1b2C3d4".repeat(8)}`;
    const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
    const pem = `-----BEGIN PRIVATE KEY-----\n${`${body}\n`.repeat(30)}-----END PRIVATE KEY-----\n`;
    const look = await open("prod.env", `NAME=shop\nAPI_KEY=${key}\n${pem}TAX=on\n`);
    const screens = [words(look).join("\n")];
    expect(look.screen(80, 10).hidesKeys).toBe(true);
    look.scroll(12);
    screens.push(words(look).join("\n"));
    look.toEnd();
    screens.push(words(look).join("\n"));
    expect(screens.join("\n")).not.toContain(body.slice(0, 20));
    expect(screens.join("\n")).not.toContain("A1b2C3d4");
    expect(screens[0]).toContain("NAME=shop");
    expect(screens[2]).toContain("TAX=on");

    for (const before of [16_384 - 30, 16_384 - 10, 32_768 - 30]) {
      const one = await open("one.json", `${" ".repeat(before)}${key} ${" ".repeat(40_000)}\n`);
      let all = "";
      for (let page = 0; page < 60; page += 1) {
        all += words(one, 120, 20).join("");
        one.page(1);
      }
      expect(all).not.toContain("A1b2C3d4");
    }
  });
});

describe("colours", () => {
  const kinds = (look: Looking): string[] =>
    look
      .screen(80, 6)
      .rows.map(({ parts }) => [...new Set(parts.map(({ kind }) => kind))].join(" "));

  it("gives code its colours, and prose none", async () => {
    expect(kinds(await open("a.ts", 'const a = 1; // one\nreturn "x";\n'))).toEqual([
      "keyword plain number comment",
      "keyword plain string",
    ]);
    expect(kinds(await open("a.txt", "return for this\n"))).toEqual(["plain"]);
    expect(kinds(await open("a.yaml", "# note\nurl: http://a.b\n"))).toEqual(["comment", "plain"]);
  });

  it("knows deep in a file that a long comment is open there", async () => {
    const text = `const a = 1;\n/*\n${"it is a comment\n".repeat(900)}*/\nconst b = 2;\n`;
    const look = await open("a.ts", text, 800);
    await steps();
    await settled(() => kinds(look).every((kind) => kind === "comment"));
    look.toEnd();
    expect(kinds(look).at(-1)).toContain("keyword");
  });

  it("does not take the end of a text for its beginning", async () => {
    const text = `${"x = 1\n".repeat(300)}"""\n${"some text\n".repeat(70)}"""\n${"y = 2\n".repeat(300)}`;
    const look = await open("a.py", text, 376);
    await steps();
    await settled(() => kinds(look).at(-1) === "plain number");
  });
});

describe("looking for words", () => {
  it("goes along while one types, says which one of how many, and stands on it", async () => {
    const look = await open(
      "a.txt",
      `${numbered(1, 40)}the total\n${numbered(42, 80)}Total again, total\n`,
    );
    look.screen(80, 10);
    look.type("to");
    look.type("tal");
    await settled(() => look.found?.isDone === true);
    expect(look.found).toMatchObject({ number: 1, count: 3 });
    const row = look
      .screen(80, 10)
      .rows.find(({ parts }) => parts.some(({ hit }) => hit === "this"));
    expect(row?.number).toBe("41");
    look.nextHit(1);
    look.nextHit(1);
    const last = look.screen(80, 10).rows.at(-1)!;
    expect(look.found?.number).toBe(3);
    expect(last.parts.map(({ text, hit }) => [text, hit])).toEqual([
      ["Total", "other"],
      [" again, ", undefined],
      ["total", "this"],
    ]);
    look.nextHit(1);
    expect(look.found?.number).toBe(1);
    look.type("x");
    await settled(() => look.found?.isDone === true);
    expect(look.found).toMatchObject({ number: undefined, count: 0 });
  });

  it("does not move a text that already shows it, and stays there when the search ends", async () => {
    const look = await open("a.txt", numbered(1, 60));
    look.scroll(20);
    const before = words(look)[0];
    look.type("line 25");
    await settled(() => look.found?.isDone === true);
    expect(words(look)[0]).toBe(before);
    expect(look.back()).toBe(true);
    expect([words(look)[0], look.isTyping, look.back()]).toEqual([before, false, false]);
  });

  it("does not count what stands only in a hidden key", async () => {
    const look = await open(
      "prod.env",
      `API_KEY=sk-ant-api03-${"needle77".repeat(8)}\nneedle77 here\n`,
    );
    look.screen(80, 10);
    look.type("needle7");
    await settled(() => look.found?.isDone === true && look.found.number === 1);
    look.screen(80, 10);
    expect(look.screen(80, 10).rows[1]?.parts[0]).toMatchObject({ hit: "this" });
    look.setWords("needle77ne");
    await settled(() => look.found?.isDone === true);
    expect(look.found).toMatchObject({ number: undefined, count: 0 });
    expect(look.found!.hidden).toBeGreaterThan(0);
  });

  it("gives the keys their turn while it goes through words that are hidden", async () => {
    const row = (at: number): string =>
      `2026-12-27 10:00:00 INFO call Authorization: Bearer abcdefabcdefabcdef${String(at).padStart(12, "0")}\n`;
    const many = 12_000;
    const look = await open(
      "calls.log",
      `abcdefabc stands here\n${Array.from({ length: many }, (_, at) => row(at)).join("")}`,
    );
    look.screen(100, 10);
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 1);
    const begin = performance.now();
    look.type("abcdefabc");
    await vi.waitFor(() => expect(look.found).toMatchObject({ isDone: true, number: 1 }), 20_000);
    clearInterval(beat);
    expect(look.found).toMatchObject({ count: 1, hidden: many });
    expect(words(look, 100)[0]).toBe("|abcdefabc stands here");
    expect(longest).toBeLessThan((performance.now() - begin) / 3);
  });

  it("goes to a line by its number, and finds digits when asked", async () => {
    const look = await open("a.txt", numbered(1, 90));
    look.screen(80, 10);
    look.type("70");
    expect([look.wantedLine, look.isSearching]).toEqual([70, false]);
    expect(look.goToLine(70)).toBe(true);
    expect(look.screen(80, 10).rows.find(({ isNamed }) => isNamed)?.number).toBe("70");
    expect(look.goToLine(91)).toBe(false);
    look.beginSearch();
    await settled(() => look.found?.isDone === true);
    expect([look.wantedLine, look.found?.count]).toEqual([undefined, 1]);
  });

  it("says that a line is not there also when that is only known later", async () => {
    const look = await open("many.csv", "line\n".repeat(700_000));
    look.screen(80, 10);
    expect(look.goToLine(9_000_000)).toBeUndefined();
    await settled(() => look.lineCount !== undefined);
    await settled(() => look.isLineMissing);
    expect(look.goToLine(600_000)).toBe(true);
    await settled(() => look.screen(80, 10).marked === 600_000);
    expect(look.isLineMissing).toBe(false);
  });
});

describe("a log", () => {
  const row = (at: number, says = "fine"): string =>
    `2026-12-27 14:00:${String(at % 60).padStart(2, "0")} INFO ${says} ${at}\n`;
  const rows = (from: number, to: number): string =>
    Array.from({ length: to - from + 1 }, (_, at) => row(from + at)).join("");

  it("opens at its end, follows it, stands still when one goes up, and says how many came", async () => {
    const look = await open("app.log", rows(1, 200));
    expect(words(look).at(-1)).toMatch(/ 200$/u);
    expect(look.screen(80, 10).numberCells).toBe(0);
    appendFileSync(path.join(shop, "app.log"), rows(201, 203));
    await look.tick();
    expect(words(look).at(-1)).toMatch(/ 203$/u);
    look.scroll(-20);
    const [top] = words(look);
    appendFileSync(path.join(shop, "app.log"), rows(204, 217));
    await look.tick();
    expect([words(look)[0], look.newLines, look.isFollowing]).toEqual([top, 14, false]);
    look.toEnd();
    expect([words(look).at(-1)?.endsWith(" 217"), look.newLines, look.isFollowing]).toEqual([
      true,
      0,
      true,
    ]);
  });

  it("stands still while somebody looks for a word or chooses what to do, and goes on then", async () => {
    const look = await open("app.log", rows(1, 100));
    const before = words(look);
    look.hold(true);
    appendFileSync(path.join(shop, "app.log"), rows(101, 104));
    await look.tick();
    expect([words(look), look.newLines]).toEqual([before, 4]);
    look.hold(false);
    expect(words(look).at(-1)).toMatch(/ 104$/u);
    const now = words(look);
    look.type("fine");
    await settled(() => look.found?.isDone === true);
    appendFileSync(path.join(shop, "app.log"), rows(105, 106));
    await look.tick();
    await settled(() => look.found?.count === 106);
    expect([words(look), look.found?.number]).toEqual([now, 104]);
  });

  it("goes on by itself for somebody who left while they chose what to do", async () => {
    const look = await open("app.log", rows(1, 100));
    words(look);
    look.hold(true);
    look.close();
    appendFileSync(path.join(shop, "app.log"), rows(101, 104));
    look.wake();
    await vi.waitFor(() => expect(words(look).at(-1)).toMatch(/ 104$/u));
    expect([look.isFollowing, look.newLines]).toEqual([true, 0]);
  });

  it("goes on with a new file when the old one was put away", async () => {
    const file = put("app.log", rows(1, 50));
    const look = await open("app.log");
    expect(words(look).at(-1)).toMatch(/ 50$/u);
    renameSync(file, `${file}.1`);
    put("app.log", rows(51, 53));
    await look.tick();
    expect(words(look)).toHaveLength(3);
    expect([look.fate, look.isFollowing]).toEqual([undefined, true]);
  });

  it("lists what went wrong, shows one among its neighbours, and leads back step by step", async () => {
    const bad = (at: number): string => `2026-12-27 14:01:00 ERROR order ${at} was refused\n`;
    const look = await open(
      "app.log",
      `${rows(1, 50)}${bad(1)}${rows(51, 100)}2026-12-27 14:02:00 ERROR no route\n${bad(2)}${rows(101, 150)}`,
    );
    await settled(() => look.areErrorsCounted);
    const [before] = words(look);
    expect(look.errorCount).toBe(3);
    look.openErrors();
    expect(look.allErrors().map(({ text, times }) => [text, times])).toEqual([
      ["order 2 was refused", 2],
      ["no route", 1],
    ]);
    look.moveMark(1);
    look.openError();
    const { rows: shown } = look.screen(80, 10);
    expect(shown.findIndex(({ isNamed }) => isNamed)).toBe(3);
    expect(shown[3]?.parts.map(({ text }) => text).join("")).toContain("no route");
    expect([look.back(), look.showsErrors, look.marked]).toEqual([
      true,
      true,
      look.allErrors()[1]?.key,
    ]);
    expect([look.back(), look.showsErrors, look.isFollowing]).toEqual([true, false, true]);
    expect(words(look)[0]).toBe(before);
    expect(look.back()).toBe(false);
    appendFileSync(path.join(shop, "app.log"), "2026-12-27 14:03:00 ERROR order 3 was ref");
    await look.tick();
    expect(look.errorCount).toBe(3);
    appendFileSync(path.join(shop, "app.log"), "used\n");
    await look.tick();
    expect([look.errorCount, look.allErrors()[0]?.text]).toEqual([4, "order 3 was refused"]);
  });

  it("keeps the rows of the errors in their places while somebody chooses one", async () => {
    const bad = (says: string): string => `2026-12-27 14:01:00 ERROR ${says}\n`;
    const look = await open("app.log", `${bad("no route")}${bad("card refused")}`);
    await settled(() => look.areErrorsCounted);
    look.openErrors();
    const texts = (): string[] => look.allErrors().map(({ text, times }) => `${text} ${times}`);
    expect(texts()).toEqual(["card refused 1", "no route 1"]);
    appendFileSync(path.join(shop, "app.log"), `${bad("no route")}${bad("disk full")}`);
    await look.tick();
    expect(texts()).toEqual(["card refused 1", "no route 2", "disk full 1"]);
    look.closeErrors();
    look.openErrors();
    expect(texts()).toEqual(["disk full 1", "no route 2", "card refused 1"]);
  });

  it("shows the last state of a line that a program wrote over itself, without its colours", async () => {
    const look = await open("build.log", "10%\r50%\r100%\n\u001b[31mred\u001b[0m\n");
    expect(words(look)).toEqual(["|100%", "|red"]);
  });
});

describe("somebody writes to it meanwhile", () => {
  it("keeps the text, says it, and shows it as it is now at the same line", async () => {
    const look = await open("a.txt", numbered(1, 80));
    look.scroll(30);
    const before = words(look);
    put("a.txt", `new\n${numbered(1, 80)}`);
    await look.tick();
    expect([look.fate, words(look)]).toEqual(["changed", before]);
    expect(await look.showNow()).toBe("there");
    expect([look.fate, words(look)[0]]).toEqual([undefined, "31|line 30"]);
    rmSync(path.join(shop, "a.txt"));
    await look.tick();
    expect([look.fate, words(look)[0]]).toEqual(["gone", "31|line 30"]);
  });

  it("says of a long table that it was written anew, also with as many letters", async () => {
    const look = await open("table.csv", "17,249\n".repeat(400_000));
    words(look);
    put("table.csv", "17,999\n".repeat(400_000));
    await look.tick();
    expect(look.fate).toBe("changed");
    expect(await look.showNow()).toBe("there");
    expect([look.fate, words(look)[0]]).toEqual([undefined, "1|17,999"]);
  });

  it("does not follow a name that leads to a protected file now", async () => {
    put(".env", "PASSWORD=nobody\n");
    const look = await open("a.txt", numbered(1, 5));
    rmSync(path.join(shop, "a.txt"));
    symlinkSync(path.join(shop, ".env"), path.join(shop, "a.txt"));
    await look.tick();
    expect(await look.showNow()).toBe("another");
    expect(words(look)[0]).toBe("1|line 1");
  });

  it("is read again at the same place when somebody comes back to a page that was left", async () => {
    for (const [name, text] of [
      ["a.txt", numbered(1, 80)],
      ["app.log", numbered(1, 80)],
    ] as const) {
      const look = await open(name, text, 40);
      const before = words(look);
      look.close();
      // The number of the file belongs to somebody else now.
      const other = await open("other.log", "nobody asked for this\n".repeat(400));
      if (name === "app.log") expect(words(look).join("")).not.toContain("nobody");
      other.close();
      look.wake();
      expect(words(look)).toEqual(before);
      // And it is open again: one can read on.
      await vi.waitFor(() => {
        look.toBeginning();
        expect(words(look)[0]).toMatch(/line 1$/u);
      });
    }
  });
});

describe("a file of the chat", () => {
  const file = (name: string) => ({ name, path: path.join(shop, name), showsItself: false });
  beforeEach(() =>
    lookForFilesIn({ folders: () => [shop], home: path.join(shop, "home"), env: {} }),
  );

  const looked = async (
    one: Parameters<typeof lookAtFile>[0],
    isAsText?: boolean,
  ): Promise<Looking | undefined> => {
    const { look } = await lookAtFile(one, isAsText);
    if (look !== undefined) opened.push(look);
    return look;
  };

  it("opens at the first line that Omega changed", async () => {
    put("a.js", numbered(1, 60));
    const diff =
      "--- a/a.js\n+++ b/a.js\n@@ -28,6 +28,7 @@\n line 28\n line 29\n line 30\n+line 31\n line 32\n";
    const lines = (): FileLines => ({ diff, hasNumbers: true, added: 1, removed: 0 });
    const look = (await looked({ ...file("a.js"), lines }))!;
    look.screen(80, 10);
    expect(look.markedLine).toBe(31);
    // A line that an answer named goes before it.
    const named = (await looked({ ...file("a.js"), line: 50 }))!;
    named.screen(80, 10);
    expect(named.markedLine).toBe(50);
  });

  it.skipIf(process.platform === "win32").each(["app.log", "a.txt"])(
    "shows nothing of what lies in the place of %s later, when it may not be looked at",
    async (name) => {
      const outside = realpathSync(mkdtempSync(path.join(homedir(), "omega-looking-out-")));
      try {
        put("home/.config/bank/note.txt", "nobody asked for this\n");
        put("secrets/note.txt", "nobody asked for this\n");
        put("other.txt", "nobody asked for this\n");
        writeFileSync(path.join(outside, "note.txt"), "nobody asked for this\n");
        for (const there of [
          path.join(shop, "home/.config/bank/note.txt"),
          path.join(shop, "secrets/note.txt"),
          path.join(outside, "note.txt"),
          // Another file of the project is another one, too: the name on the page would not be true.
          path.join(shop, "other.txt"),
        ]) {
          rmSync(path.join(shop, name), { force: true });
          put(name, "10:00:00 INFO plain\n".repeat(5));
          const look = (await looked(file(name)))!;
          const before = words(look);
          rmSync(path.join(shop, name));
          symlinkSync(there, path.join(shop, name));
          await look.tick();
          expect([there, words(look), look.fate]).toEqual([there, before, "changed"]);
          expect(await look.showNow()).toBe("another");
          expect(words(look)).toEqual(before);
          look.close();
          look.wake();
          await steps();
          expect(words(look).join("")).not.toContain("nobody");
        }
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    },
  );

  it("has the address that a click opens, until another file lies there", async () => {
    lookForFilesIn({
      folders: () => [shop],
      home: path.join(shop, "home"),
      env: { TERM: "xterm-kitty" },
    });
    put("notes.txt", "one\n");
    const look = (await looked(file("notes.txt")))!;
    expect(look.address).toMatch(/^[a-z-]+:.*notes\.txt/u);
    rmSync(path.join(shop, "notes.txt"));
    await look.tick();
    expect([look.fate, look.address]).toEqual(["gone", undefined]);
    // Also in a chat that has the mouse: on this page it is the terminal's.
    lookForFilesIn({
      folders: () => [shop],
      home: path.join(shop, "home"),
      env: { TERM: "xterm-kitty" },
      hasMouse: () => true,
    });
    put("more.txt", "one\n");
    expect((await looked(file("more.txt")))!.address).toMatch(/^file:.*more\.txt/u);
  });

  it("has no look at a page, at what is protected, at what is no text or is gone", async () => {
    put("index.html", "<html></html>\n");
    put(".env", "A=1\n");
    put("a.bin", Buffer.from([0, 1, 2]));
    for (const name of ["index.html", ".env", "a.bin", "gone.txt"])
      expect([name, await looked(file(name))]).toEqual([name, undefined]);
    expect(await looked(file("index.html"), true)).toBeDefined();
  });
});
