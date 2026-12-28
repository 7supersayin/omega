import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crc32, deflateSync } from "node:zlib";
import { pictureHead, smallPicture } from "./small-picture.js";

/** A disk that answers nothing: whatever is asked of a file below `/away/` waits for `back`. */
const disk = vi.hoisted(() => ({
  asked: [] as string[],
  opened: [] as { readonly fd: number }[],
  back: [] as (() => void)[],
  hangs: "open" as "open" | "read" | "nothing",
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const waits = (): Promise<void> => new Promise((go) => disk.back.push(go));
  return {
    ...real,
    open: async (file: string, flags: number) => {
      if (!file.includes(`${path.sep}away`)) return real.open(file, flags);
      disk.asked.push(path.basename(file));
      if (disk.hangs === "open") await waits();
      const handle = await real.open(file, flags);
      disk.opened.push(handle);
      if (disk.hangs === "read") {
        const { createReadStream } = handle;
        handle.createReadStream = ((options: object) => {
          const stream = createReadStream.call(handle, options);
          const read = stream._read.bind(stream);
          stream._read = (size: number) => void waits().then(() => read(size));
          return stream;
        }) as never;
      }
      return handle;
    },
  };
});

const part = (name: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(name, "latin1"), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
};
const PICTURE = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
  part("IHDR", Buffer.from([0, 0, 0, 4, 0, 0, 0, 4, 8, 0, 0, 0, 0])),
  part("IDAT", deflateSync(Buffer.alloc(20))),
  part("IEND", Buffer.alloc(0)),
]);

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "omega-hangs-"));
  for (const name of ["away", "away2", "here"]) {
    mkdirSync(path.join(folder, name));
    for (const file of ["a.png", "b.png"]) writeFileSync(path.join(folder, name, file), PICTURE);
  }
  Object.assign(disk, { asked: [], opened: [], back: [], hangs: "open" });
});
const comesBack = async (): Promise<void> => {
  disk.hangs = "nothing";
  for (let turn = 0; turn < 50; turn += 1) {
    for (const go of disk.back.splice(0)) go();
    await new Promise((next) => setTimeout(next, 1));
  }
};
afterEach(async () => {
  await comesBack();
  rmSync(folder, { recursive: true, force: true });
});
const at = (name: string): string => path.join(folder, name);
/** A handle that is closed has no number any more. */
const allClosed = (count: number) =>
  vi.waitFor(() => expect(disk.opened.map(({ fd }) => fd)).toEqual(Array(count).fill(-1)));
/** So long until it is known that one hangs, and has not only taken too long. */
const itHangs = (): Promise<void> => new Promise((go) => setTimeout(go, 300));
const small = (name: string) =>
  smallPicture(at(name), { width: 9, height: 9 }, { ground: [0, 0, 0], withinMs: 30 });

describe("a disk or a network that answers nothing", () => {
  it("holds nobody longer than the limit, and is not asked again until it has come back", async () => {
    const began = performance.now();
    expect(await pictureHead(at("away/a.png"), 30)).toBe("slow");
    expect(performance.now() - began).toBeLessThan(1_000);
    await itHangs();
    // Each look would hold one of the four threads that all files of Omega share.
    expect(await pictureHead(at("away/b.png"), 5_000)).toBe("slow");
    expect(await small("away/b.png")).toBe("slow");
    expect(disk.asked).toEqual(["a.png"]);
    expect(performance.now() - began).toBeLessThan(2_000);
    await comesBack();
    await allClosed(1); // what was opened late is closed as well
    expect(await pictureHead(at("away/b.png"))).toMatchObject({ width: 4, height: 4 });
  });

  it("does not hold up a good picture on another disk, also when only its points hang", async () => {
    disk.hangs = "read";
    const began = performance.now();
    expect(await small("away/a.png")).toBe("slow");
    expect(performance.now() - began).toBeLessThan(1_000);
    expect(await small("here/a.png")).toMatchObject({ width: 4, height: 4 });
    await comesBack();
    await allClosed(2); // one for its head, one for its points
  });

  it("never has more than one look and one picture out: the other threads are for the rest of the chat", async () => {
    const all = Promise.all([
      pictureHead(at("away/a.png"), 100),
      pictureHead(at("away/b.png"), 100),
      pictureHead(at("away2/a.png"), 100),
      small("away/a.png"),
      small("away/b.png"),
      small("away2/a.png"),
    ]);
    await new Promise((go) => setTimeout(go, 20));
    expect(disk.asked).toHaveLength(2);
    expect(await all).toEqual(Array(6).fill("slow"));
    expect(disk.asked.length).toBeLessThanOrEqual(3);
  });

  it("two of them are the most that anybody waits for", async () => {
    expect(await Promise.all([small("away/a.png"), small("away2/a.png")])).toEqual([
      "slow",
      "slow",
    ]);
    await itHangs();
    expect(await small("here/a.png")).toBe("slow");
    await comesBack();
    expect(await small("here/a.png")).toMatchObject({ width: 4, height: 4 });
  });
});
