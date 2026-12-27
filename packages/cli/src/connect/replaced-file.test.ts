/** A file that is shortened while other windows write to it. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeLinesInPlace } from "./masked-lines-in-place.js";
import { appendToFile, shortenFile as shorterFile } from "./replaced-file.js";

let home = "";
let file = "";
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-replaced-"));
  file = path.join(home, "lines");
  writeFileSync(file, "one\ntwo\nthree\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const now = (): string => readFileSync(file, "utf8");
const last = (lines: string): string => lines.split("\n").slice(-2).join("\n");

describe.each([
  ["a new file in its place", false],
  ["the same file, as on Windows", true],
])("a file that is shortened: %s", (_form, isSame) => {
  const shortenFile = (name: string, shorten: (lines: string) => string | undefined): boolean =>
    shorterFile(name, shorten, () => isSame);

  it("keeps what another window adds meanwhile, also a line that is not whole yet", () => {
    appendFileSync(file, "fo");
    const done = shortenFile(file, (lines) => {
      expect(lines).toBe("one\ntwo\nthree\n");
      appendFileSync(file, "ur\nfive\n");
      return last(lines);
    });
    expect(done).toBe(true);
    expect(now()).toBe("three\nfour\nfive\n");
    expect(readdirSync(home)).toEqual(["lines"]);
  });

  it("stays as it is when nothing can be written, or nothing is to be done", () => {
    expect(shortenFile(file, () => undefined)).toBe(false);
    const thrown = (): string => {
      throw new Error("disk full");
    };
    expect(shortenFile(file, thrown)).toBe(false);
    expect(shortenFile(path.join(home, "none"), last)).toBe(false);
    expect(now()).toBe("one\ntwo\nthree\n");
    expect(readdirSync(home)).toEqual(["lines"]);
  });

  it("is left to the window that is at it, and to nobody for long when that one has ended", () => {
    writeFileSync(`${file}.new`, "half");
    expect(shortenFile(file, last)).toBe(false);
    expect(now()).toBe("one\ntwo\nthree\n");
    utimesSync(`${file}.new`, 1, 1);
    expect(shortenFile(file, last)).toBe(true);
    expect(now()).toBe("three\n");
    expect(existsSync(`${file}.new`)).toBe(false);
  });

  it("is left as another window made it that shortened it meanwhile", () => {
    const old = shortenFile(file, (lines) => {
      writeFileSync(file, "two\n"); // as an older version does it
      return last(lines);
    });
    expect([old, now()]).toEqual([false, "two\n"]);
    rmSync(file);
    expect(shortenFile(file, last)).toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "keeps its rights, a link to it and a second name",
    () => {
      chmodSync(file, 0o640);
      const link = path.join(home, "link");
      symlinkSync(file, link);
      expect(shortenFile(link, last)).toBe(true);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect([now(), statSync(file).mode & 0o777]).toEqual(["three\n", 0o640]);
      writeFileSync(file, "one\ntwo\nthree\n");
      const second = path.join(home, "second");
      linkSync(file, second);
      expect(shorterFile(file, last)).toBe(true);
      expect([now(), readFileSync(second, "utf8")]).toEqual(["three\n", "three\n"]);
    },
  );

  it("is not harmed by a window that hides something in the old one", () => {
    changeLinesInPlace(file, (line) => {
      if (line === "three") shortenFile(file, last);
      return line === "two" ? "x" : undefined;
    });
    expect(now()).toBe("three\n");
  });

  it("gets a line again that another window has cut off while it was added", async () => {
    writeFileSync(`${file}.new`, "");
    const code = `process.stdout.write("r"); setTimeout(() => { const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(file)}, "three\\n"); fs.rmSync(${JSON.stringify(`${file}.new`)}); }, 150);`;
    const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    await once(child.stdout, "data");
    appendToFile(file, "four\n", "four\n", 0o600);
    expect(now()).toBe("three\nfour\n");
  });

  describe("whose sign was left behind", () => {
    const sign = (): string => `${file}.new`;
    const later = Date.now() / 1000 + 86_400;
    it.each<[string, () => void]>([
      ["by a window that has ended", () => writeFileSync(sign(), "half")],
      ["a day ago", () => (writeFileSync(sign(), "half"), utimesSync(sign(), 1, 1))],
      [
        "with a time that is still to come",
        () => (writeFileSync(sign(), ""), utimesSync(sign(), later, later)),
      ],
      ["as a folder", () => mkdirSync(sign())],
      [
        "as a folder that is not empty",
        () => (mkdirSync(sign()), writeFileSync(path.join(sign(), "x"), "")),
      ],
    ])("%s: is tidied all the same", (_how, leave) => {
      leave();
      changeLinesInPlace(file, (line) => (line === "two" ? "x" : undefined));
      expect(now()).toBe("one\nx  \nthree\n");
    });

    it("with a time that is still to come, or as a folder: is shortened, and no line waits", () => {
      for (const leave of [() => writeFileSync(sign(), ""), () => mkdirSync(sign())]) {
        leave();
        utimesSync(sign(), later, later);
        const from = performance.now();
        appendToFile(file, "four\n", "four\n", 0o600);
        expect(performance.now() - from).toBeLessThan(500);
        expect(shortenFile(file, last)).toBe(true);
        expect(now()).toBe("four\n");
      }
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "by somebody else, so that it cannot be read: is tidied and shortened",
      () => {
        for (const time of [Date.now() / 1000, 1]) {
          writeFileSync(file, "one\ntwo\nthree\n");
          writeFileSync(sign(), "half");
          chmodSync(sign(), 0);
          utimesSync(sign(), time, time);
          changeLinesInPlace(file, (line) => (line === "two" ? "x" : undefined));
          expect(now()).toBe("one\nx  \nthree\n");
          rmSync(sign(), { force: true });
        }
        writeFileSync(sign(), "half");
        chmodSync(sign(), 0);
        utimesSync(sign(), 1, 1);
        expect(shortenFile(file, last)).toBe(true);
        expect(now()).toBe("three\n");
      },
    );

    it.skipIf(process.platform === "win32")("as a link: goes, and what it points to stays", () => {
      const other = path.join(home, "other");
      for (const text of [undefined, "keep"]) {
        if (text !== undefined) writeFileSync(other, text);
        symlinkSync(other, sign());
        expect(shortenFile(file, (lines) => lines)).toBe(true);
        expect(existsSync(other) ? readFileSync(other, "utf8") : undefined).toBe(text);
      }
      expect(readdirSync(home).sort()).toEqual(["lines", "other"]);
    });
  });

  it("is told apart when a window has ended in the middle of writing over it", () => {
    const sign = `${file}.new`;
    writeFileSync(sign, "writing over the beginning\n");
    utimesSync(sign, 1, 1);
    changeLinesInPlace(file, (line) => (line === "two" ? "x" : undefined));
    expect([now(), existsSync(sign)]).toEqual(["one\nx  \nthree\n", true]);
    const told: boolean[] = [];
    for (let times = 0; times < 2; times += 1)
      shorterFile(
        file,
        (lines, isTwice) => (told.push(isTwice), lines),
        () => isSame,
      );
    expect(told).toEqual([true, false]);
  });

  it("still says that lines stand twice when the next shortening fails", () => {
    const sign = `${file}.new`;
    writeFileSync(sign, "writing over the beginning\n");
    utimesSync(sign, 1, 1);
    const told: boolean[] = [];
    const say = (lines: string, isTwice: boolean): string => {
      told.push(isTwice);
      if (told.length === 1) throw new Error("disk full");
      return lines;
    };
    const done = [1, 2, 3].map(() => shorterFile(file, say, () => isSame));
    expect([done, told]).toEqual([
      [false, true, true],
      [true, true, false],
    ]);
    expect(readdirSync(home)).toEqual(["lines"]);
  });

  it("is left alone when another window took the sign meanwhile", () => {
    const done = shortenFile(file, (lines) => {
      rmSync(`${file}.new`);
      writeFileSync(`${file}.new`, "of another one");
      return last(lines);
    });
    if (!isSame) expect([done, now()]).toEqual([false, "one\ntwo\nthree\n"]);
    expect(readFileSync(`${file}.new`, "utf8")).toBe("of another one");
  });

  it("gets a line again that is added while another window shortens it", async () => {
    writeFileSync(`${file}.new`, "three\n"); // that window has looked at the lines, and changes the names in a moment
    const code = `process.stdout.write("r"); setTimeout(() => require("node:fs").renameSync(${JSON.stringify(`${file}.new`)}, ${JSON.stringify(file)}), 150);`;
    const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    await once(child.stdout, "data");
    appendToFile(file, "four\n", "four\n", 0o600);
    expect(now()).toBe("three\nfour\n");
  });

  it("does not wait for one that was left behind", () => {
    writeFileSync(`${file}.new`, "half");
    utimesSync(`${file}.new`, 1, 1);
    const from = performance.now();
    appendToFile(file, "four\n", "four\n", 0o600);
    expect(performance.now() - from).toBeLessThan(500);
    expect(now()).toBe("one\ntwo\nthree\nfour\n");
  });

  it("gets a line that is added, once", () => {
    appendToFile(file, "four\n", "four\n", 0o600);
    expect(now()).toBe("one\ntwo\nthree\nfour\n");
    const other = path.join(home, "other");
    appendToFile(other, "first\n", "first\n", 0o600);
    if (process.platform !== "win32") expect(statSync(other).mode & 0o777).toBe(0o600);
  });
});
