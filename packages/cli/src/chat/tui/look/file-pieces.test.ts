/** A file is read by pieces: the same ones from above and from below, never one that is protected, and never all of a long one. */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type FilePieces,
  HELD_BYTES,
  isProtected,
  NotHere,
  openPieces,
  PIECE_BYTES,
  protectedPlaces,
} from "./file-pieces.js";

let shop: string;
const opened: FilePieces[] = [];
beforeEach(() => {
  shop = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-look-")));
});
afterEach(() => {
  for (const pieces of opened.splice(0)) pieces.close();
  rmSync(shop, { recursive: true, force: true });
});
const put = (name: string, text: string | Buffer): string => {
  const file = path.join(shop, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const open = async (file: string, growsOn = false): Promise<FilePieces> => {
  const pieces = await openPieces(file, { folders: [shop], growsOn: () => growsOn });
  if ("why" in pieces) throw new Error(`not read: ${pieces.why}`);
  opened.push(pieces);
  return pieces;
};
const why = async (file: string): Promise<string> => {
  const pieces = await openPieces(file, { folders: [shop] });
  if (!("why" in pieces)) opened.push(pieces);
  return "why" in pieces ? pieces.why : "read";
};
const downwards = (pieces: FilePieces): { readonly at: number; readonly text: string }[] => {
  const all = [];
  for (let piece = pieces.pieceAt(0); piece !== undefined; piece = pieces.pieceAt(piece.end))
    all.push({ at: piece.at, text: piece.text });
  return all;
};
const upwards = (pieces: FilePieces): { readonly at: number; readonly text: string }[] => {
  const all = [];
  for (
    let piece = pieces.pieceBefore(pieces.size);
    piece !== undefined;
    piece = pieces.pieceBefore(piece.at)
  )
    all.unshift({ at: piece.at, text: piece.text });
  return all;
};
const countAll = async (pieces: FilePieces): Promise<void> => {
  await pieces.walk(pieces.countedTo, new AbortController().signal, (bytes, at) =>
    pieces.countIn(bytes, at),
  );
};

describe("pieces", () => {
  it.each([
    ["three lines", "one\ntwo\nthree\n", ["one", "two", "three"]],
    ["no line end at the end", "one\ntwo", ["one", "two"]],
    ["empty lines", "\n\none\n\n", ["", "", "one", ""]],
    ["line ends of Windows", "one\r\ntwo\r\n", ["one", "two"]],
    ["nothing", "", []],
  ])("%s", async (_name, text, lines) => {
    for (const growsOn of [false, true]) {
      const pieces = await open(put("a.txt", text), growsOn);
      expect(downwards(pieces).map((piece) => piece.text)).toEqual(lines);
      expect(upwards(pieces)).toEqual(downwards(pieces));
      expect(pieces.isHeld).toBe(!growsOn);
    }
  });

  it("cuts a line that is very long, at the same places from both sides, and tears no letter", async () => {
    const long = "aé漢😀".repeat(PIECE_BYTES);
    const text = `first\n${long}\nlast\n`;
    for (const growsOn of [false, true]) {
      const pieces = await open(put("long.txt", text), growsOn);
      const all = downwards(pieces);
      expect(all.length).toBeGreaterThan(8);
      expect(upwards(pieces)).toEqual(all);
      expect(
        all
          .slice(1, -1)
          .map((piece) => piece.text)
          .join(""),
      ).toBe(long);
      expect(all.some((piece) => piece.text.includes("\ufffd"))).toBe(false);
      for (const { at } of all) expect(pieces.beginOf(at + 1)).toBe(at);
    }
  });

  it("finds the piece of every byte, whatever stands at the round places", async () => {
    // Lines whose ends lie right before, at and right behind such a place.
    for (const by of [-3, -2, -1, 0, 1, 2]) {
      const text = `${"x".repeat(PIECE_BYTES + by)}\n${"y".repeat(3 * PIECE_BYTES)}\nz\n`;
      const pieces = await open(put("edge.txt", text), true);
      expect(
        downwards(pieces)
          .map((piece) => piece.text)
          .join(""),
      ).toBe(text.replaceAll("\n", ""));
      expect(upwards(pieces)).toEqual(downwards(pieces));
    }
  });

  it("reads old one-byte letters and the two-byte letters of Windows", async () => {
    expect(
      downwards(await open(put("old.txt", Buffer.from("Gr\xfc\xdfe, 5 \x80\n", "latin1"))))[0]
        ?.text,
    ).toBe("Gr\u00fc\u00dfe, 5 \u20ac");
    const wide = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("Größe\r\nzwei\r\n", "utf16le"),
    ]);
    expect(downwards(await open(put("wide.txt", wide))).map(({ text }) => text)).toEqual([
      "Größe",
      "zwei",
    ]);
  });
});

describe("lines", () => {
  it("knows the number of a line and where a line begins, in a small file at once", async () => {
    const pieces = await open(put("a.txt", "one\ntwo\n\nfour"));
    expect(pieces.lines).toBe(4);
    expect([1, 2, 3, 4, 5].map((line) => pieces.beginOfLine(line))).toEqual([
      0,
      4,
      8,
      9,
      undefined,
    ]);
    expect([0, 4, 8, 9, 12].map((at) => pieces.lineAt(at))).toEqual([1, 2, 3, 4, 4]);
  });

  it("counts a long file beside the drawing and then knows each line", async () => {
    const lines = Array.from({ length: 60_000 }, (_, at) => `${at + 1} ${"x".repeat(at % 90)}`);
    const pieces = await open(put("long.csv", `${lines.join("\n")}\n`));
    expect(pieces.size).toBeGreaterThan(HELD_BYTES);
    const last = pieces.lineAt(pieces.size - 5);
    expect([pieces.isHeld, pieces.lines, last]).toEqual([false, undefined, undefined]);
    await countAll(pieces);
    expect(pieces.lines).toBe(60_000);
    for (const line of [1, 2, 777, 30_000, 59_999, 60_000]) {
      const at = (await pieces.reads(() => pieces.beginOfLine(line)))!;
      expect((await pieces.reads(() => pieces.pieceAt(at)))?.text).toBe(lines[line - 1]);
      expect(await pieces.reads(() => pieces.lineAt(at))).toBe(line);
    }
    expect(pieces.beginOfLine(60_001)).toBeUndefined();
  });

  it("goes on counting when the file grows", async () => {
    const file = put("app.log", "one\ntwo\nthr");
    const pieces = await open(file, true);
    await countAll(pieces);
    expect(pieces.lines).toBe(3);
    appendFileSync(file, "ee\nfour\n");
    expect(await pieces.look()).toBe("grew");
    await countAll(pieces);
    expect(pieces.lines).toBe(4);
    expect(downwards(pieces).map(({ text }) => text)).toEqual(["one", "two", "three", "four"]);
  });
});

describe("what became of it", () => {
  it("says when somebody changed, replaced or deleted it, and keeps the text of a small one", async () => {
    const file = put("a.txt", "one\ntwo\n");
    const pieces = await open(file);
    expect(await pieces.look()).toBe("same");
    writeFileSync(file, "other\n");
    expect(await pieces.look()).toBe("changed");
    expect(downwards(pieces).map(({ text }) => text)).toEqual(["one", "two"]);
    rmSync(file);
    expect(await pieces.look()).toBe("gone");
    expect(downwards(pieces)).toHaveLength(2);
  });

  it("knows a long table that was written anew with as many letters", async () => {
    const file = put("table.csv", "17,249\n".repeat(400_000));
    const pieces = await open(file);
    expect(pieces.isHeld).toBe(false);
    expect(await pieces.look()).toBe("same");
    writeFileSync(file, "17,999\n".repeat(400_000));
    expect(await pieces.look()).toBe("changed");
    expect(await pieces.look()).toBe("changed");
  });

  it("does not take a log for another one when only its time is written down later", async () => {
    const file = put("app.log", "one\ntwo\n");
    const pieces = await open(file, true);
    appendFileSync(file, "three\n");
    expect(await pieces.look()).toBe("grew");
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    expect(await pieces.look()).toBe("same");
    writeFileSync(file, "ONE\ntwo\nthree\n");
    expect(await pieces.look()).toBe("changed");
  });

  it("does not take a log that begins anew for one that grew", async () => {
    const file = put("app.log", "one\ntwo\n");
    const pieces = await open(file, true);
    truncateSync(file, 0);
    appendFileSync(file, "a new day, and more than before\n");
    expect(await pieces.look()).toBe("changed");
    const other = await open(file, true);
    renameSync(file, `${file}.1`);
    put("app.log", "a new day, and more than before\nand more\n");
    expect(await other.look()).toBe("changed");
  });
});

describe("a part that is not read yet", () => {
  it("is read beside, however many of them something needs, and nothing is torn meanwhile", async () => {
    const lines = Array.from({ length: 20_000 }, (_, at) => `${at} ${"x".repeat(300)}`);
    const pieces = await open(put("long.csv", `${lines.join("\n")}\n`));
    const far = 3 * 1024 * 1024;
    expect(() => pieces.pieceAt(pieces.beginOf(far))).toThrow(NotHere);
    // More parts than are kept, twice at the same time.
    const all = (): number => {
      let many = 0;
      for (let piece = pieces.pieceAt(0); piece !== undefined; piece = pieces.pieceAt(piece.end))
        many += piece.text.length;
      return many;
    };
    const wanted = lines.reduce((sum, line) => sum + line.length, 0);
    expect(await Promise.all([pieces.reads(all), pieces.reads(all)])).toEqual([wanted, wanted]);
    pieces.close();
    expect(await pieces.reads(all)).toBeUndefined();
  });
});

describe("what is not read", () => {
  it("keeps protected files closed, also behind a link and in other letters", async () => {
    put(".env", "PASSWORD=x\n");
    put("secrets/a.txt", "x\n");
    put(".git/config", "x\n");
    put("keys/.ssh/id", "x\n");
    symlinkSync(path.join(shop, ".env"), path.join(shop, "notes.txt"));
    symlinkSync(path.join(shop, "secrets"), path.join(shop, "docs"));
    for (const name of [
      ".env",
      "secrets/a.txt",
      ".git/config",
      "keys/.ssh/id",
      "notes.txt",
      "docs/a.txt",
    ])
      expect([name, await why(path.join(shop, name))]).toEqual([name, "closed"]);
    const places = await protectedPlaces([shop]);
    expect(isProtected(path.join(shop, "SECRETS", "a.txt"), places)).toBe(true);
    // Letters that some disks take for the same ones.
    for (const name of [
      "\u017fecrets/a.txt",
      ".\u00dfh/id",
      "a/.S\u017fH/id",
      "SECRET\u017f/a.txt",
    ])
      expect([name, isProtected(path.join(shop, name), places)]).toEqual([name, true]);
    // The same list as that of Omega's own tools: these are read in everyday work.
    put("config/.env", "NAME=shop\n");
    put("src/secrets/a.ts", "x\n");
    expect([
      await why(path.join(shop, "config/.env")),
      await why(path.join(shop, "src/secrets/a.ts")),
    ]).toEqual(["read", "read"]);
  });

  it("keeps the keys in the home closed for a file outside every folder of the chat", async () => {
    const home = path.join(process.env["HOME"] ?? "", ".aws", "credentials");
    const places = await protectedPlaces([]);
    expect(isProtected(home, places)).toBe(true);
    expect(isProtected(path.join(shop, "a.txt"), places)).toBe(false);
  });

  it("says what is no text, what is gone and what is no file", async () => {
    expect(await why(put("a.bin", Buffer.from([1, 0, 2, 3])))).toBe("other");
    expect(await why(put("a.pdf", "%PDF-1.4\nabc\n"))).toBe("other");
    expect(
      await why(put("b.bin", Buffer.from(Array.from({ length: 400 }, (_, at) => (at % 7) + 1)))),
    ).toBe("other");
    expect(await why(path.join(shop, "nothing.txt"))).toBe("gone");
    expect(await why(shop)).toBe("other");
  });

  it("opens no link where a real path was found before", async () => {
    put("a.txt", "one\n");
    symlinkSync(path.join(shop, "a.txt"), path.join(shop, "b.txt"));
    const read = async (name: string): Promise<string> => {
      const pieces = await openPieces(path.join(shop, name), { folders: [shop], isReal: true });
      if ("why" in pieces) return pieces.why;
      opened.push(pieces);
      return "read";
    };
    expect([await read("a.txt"), await read("b.txt")]).toEqual(["read", "closed"]);
  });

  it.skipIf(process.platform === "win32")("does not wait at a pipe", async () => {
    const pipe = path.join(shop, "pipe.log");
    execFileSync("mkfifo", [pipe]);
    expect(await why(pipe)).toBe("other");
  });
});
