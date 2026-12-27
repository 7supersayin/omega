/** Words are found while they are typed: the nearest one first, all of them counted, also across two steps of a long file. */
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FilePieces, openPieces } from "./file-pieces.js";
import { FindInFile, hitsIn, MOST_HITS } from "./find-in-file.js";

let shop: string;
const opened: FilePieces[] = [];
beforeEach(() => {
  shop = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-find-")));
});
afterEach(() => {
  for (const pieces of opened.splice(0)) pieces.close();
  rmSync(shop, { recursive: true, force: true });
});
const open = async (text: string | Buffer, growsOn = false): Promise<FilePieces> => {
  const file = path.join(shop, "a.txt");
  writeFileSync(file, text);
  const pieces = await openPieces(file, { folders: [shop], growsOn: () => growsOn });
  if ("why" in pieces) throw new Error(pieces.why);
  opened.push(pieces);
  return pieces;
};
/** All of them, from the first to the last. */
const all = (find: FindInFile): number[] => {
  const hits: number[] = [];
  let at = find.nearest(false);
  while (at !== undefined && !hits.includes(at)) {
    hits.push(at);
    at = find.beside(at, 1);
  }
  return hits.sort((a, b) => a - b);
};

describe("hits in bytes", () => {
  it("does not care for capital letters, and counts bytes, not letters", () => {
    expect(hitsIn(Buffer.from("Total total TOTAL"), "total", "utf8")).toEqual([0, 6, 12]);
    expect(hitsIn(Buffer.from("né total"), "total", "utf8")).toEqual([4]);
    expect(hitsIn(Buffer.from("Größe\nGRÖSSE größe"), "größe", "utf8")).toEqual([0, 16]);
    expect(hitsIn(Buffer.from("Gr\xf6\xdfe gr\xf6\xdfe", "latin1"), "größe", "latin1")).toEqual([
      0, 6,
    ]);
    expect(hitsIn(Buffer.from("order 77 and 177"), "77", "utf8")).toEqual([6, 14]);
  });
});

describe("a file", () => {
  it("finds the nearest one below first, then those above, and knows their numbers", async () => {
    const text = "one x\ntwo\nthree x\nfour x\n";
    const find = new FindInFile(await open(text), "x", text.indexOf("two"), () => undefined);
    await find.start();
    expect(find.nearest(false)).toBe(text.indexOf("x\nfour"));
    expect([find.count, find.isDone, find.share]).toEqual([3, true, 1]);
    const second = find.nearest(false)!;
    expect(find.numberOf(second)).toBe(2);
    expect(find.numberOf(find.beside(second, 1)!)).toBe(3);
    // It goes round at both ends.
    expect(find.numberOf(find.beside(find.beside(second, 1)!, 1)!)).toBe(1);
    expect(find.numberOf(find.beside(find.beside(second, -1)!, -1)!)).toBe(3);
  });

  it("begins with the newest one at the end of a log", async () => {
    const text = `${"error a\n".repeat(5)}fine\n`;
    const find = new FindInFile(
      await open(text, true),
      "error",
      text.indexOf("fine"),
      () => undefined,
    );
    expect(find.nearest(true)).toBeUndefined();
    await find.start();
    expect(find.nearest(true)).toBe(32);
    expect(find.numberOf(32)).toBe(5);
  });

  it("finds every one in a long file, also where two steps meet", async () => {
    const step = 1024 * 1024;
    const places = [3, step - 3, step + 6, 2 * step - 1, 2 * step + 5, 3 * step - 6];
    const bytes = Buffer.alloc(3 * step + 100, "a");
    for (let at = 70; at < bytes.length; at += 71) bytes[at] = 0x0a;
    for (const at of places) bytes.write("Needle", at, "latin1");
    for (const from of [0, 5, step + 1, 2 * step + 6, bytes.length]) {
      const pieces = await open(bytes);
      const find = new FindInFile(pieces, "needle", from, () => undefined);
      await find.start();
      expect([from, all(find)]).toEqual([from, places]);
    }
  });

  it("finds letters of other languages where two steps meet", async () => {
    const text = `${"ж".repeat(1024 * 512 - 2)}слово${"ж".repeat(1024 * 700)}\nслово\n`;
    const find = new FindInFile(await open(Buffer.from(text)), "СЛОВО", 0, () => undefined);
    await find.start();
    expect(all(find)).toEqual([
      Buffer.byteLength(text.slice(0, text.indexOf("слово"))),
      Buffer.byteLength(text.slice(0, text.lastIndexOf("слово"))),
    ]);
  });

  it("says the first one at once, and how many there are not after every step", async () => {
    const bytes = Buffer.alloc(40 * 1024 * 1024, "a needle\n");
    let said = 0;
    const find: FindInFile = new FindInFile(await open(bytes), "needle", bytes.length, () => {
      said += 1;
      if (said === 1) expect([find.count > 0, find.share < 0.1]).toEqual([true, true]);
    });
    const begin = performance.now();
    await find.start();
    expect(said).toBeLessThanOrEqual(3 + (performance.now() - begin) / 200);
  });

  it("finds what is written while it looks further up", async () => {
    const pieces = await open(`${"a line\n".repeat(400_000)}`, true);
    const find = new FindInFile(pieces, "needle", pieces.size, () => undefined);
    const looking = find.start();
    appendFileSync(path.join(shop, "a.txt"), "a needle\n");
    const before = pieces.size;
    expect(await pieces.look()).toBe("grew");
    await find.grewFrom(before);
    await looking;
    expect(find.count).toBe(1);
  });

  it("goes before everything else that reads the file, and lets it go on afterwards", async () => {
    const pieces = await open(Buffer.alloc(30 * 1024 * 1024, "a needle\n"));
    const signal = new AbortController().signal;
    let counted = 0;
    const counting = pieces.walk(0, signal, (bytes) => {
      counted += bytes.length;
    });
    const stopped = new FindInFile(pieces, "needl", 0, () => undefined);
    void stopped.start();
    const find = new FindInFile(pieces, "needle", 0, () => undefined);
    stopped.stop();
    await find.start();
    expect(counted).toBeLessThan(3 * 1024 * 1024);
    await counting;
    expect(counted).toBe(pieces.size);
  });

  it("keeps so many at the most, and says so", async () => {
    const find = new FindInFile(await open("e".repeat(MOST_HITS + 500)), "e", 0, () => undefined);
    await find.start();
    expect([find.isCut, find.count]).toEqual([true, MOST_HITS]);
  });

  it("finds a sign that stands nearly everywhere, from the end of a long log", async () => {
    const line = `${'""""""""'.repeat(12)}\n`;
    const pieces = await open(line.repeat(32_000), true);
    const find = new FindInFile(pieces, '"', pieces.size, () => undefined);
    await find.start();
    expect([find.hasFailed, find.isCut, find.count]).toEqual([false, true, MOST_HITS]);
    expect(find.nearest(true)).toBe(pieces.size - 2);
  });

  it("says when it could not come to its end, and leaves nobody alone with an error", async () => {
    const pieces = await open("x\n".repeat(2_000), true);
    pieces.walk = () => Promise.reject(new Error("no"));
    let said = 0;
    const find = new FindInFile(pieces, "x", pieces.size, () => {
      said += 1;
    });
    await find.start();
    expect([find.hasFailed, find.isDone, said]).toEqual([true, true, 1]);
  });

  it("goes past the ones that are left out, and does not count them", async () => {
    const find = new FindInFile(await open("x x x x x\n"), "x", 4, () => undefined);
    await find.start();
    for (const hidden of [4, 6]) find.leaveOut(hidden);
    expect([find.count, find.nearest(false)]).toEqual([3, 8]);
    expect([find.beside(2, 1), find.beside(8, -1), find.beside(8, 1)]).toEqual([8, 2, 0]);
    expect([0, 2, 8].map((at) => find.numberOf(at))).toEqual([1, 2, 3]);
    for (const hidden of [0, 2, 8]) find.leaveOut(hidden);
    expect([find.count, find.nearest(false), find.nearest(true)]).toEqual([
      0,
      undefined,
      undefined,
    ]);
  });

  it("goes on with what is written meanwhile, and stops when it is told to", async () => {
    const pieces = await open("x\n", true);
    const find = new FindInFile(pieces, "x", 0, () => undefined);
    await find.start();
    appendFileSync(path.join(shop, "a.txt"), "y\nx\n");
    const before = pieces.size;
    expect(await pieces.look()).toBe("grew");
    await find.grewFrom(before);
    expect(all(find)).toEqual([0, 4]);
    const other = new FindInFile(pieces, "y", 0, () => undefined);
    other.stop();
    await other.start();
    expect([other.count, other.isDone]).toEqual([0, false]);
  });
});
