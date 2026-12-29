import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { type Colour, pictureHead, smallPicture, type Tool } from "./small-picture.js";

type Point = readonly [red: number, green: number, blue: number, solid: number];
let folder: string;
beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), "omega-small-picture-"));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const put = (name: string, bytes: Uint8Array): string => {
  const file = path.join(folder, name);
  writeFileSync(file, bytes);
  return file;
};

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const part = (name: string, data: Uint8Array): Buffer => {
  const body = Buffer.concat([Buffer.from(name, "latin1"), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
};
const headPart = (
  width: number,
  height: number,
  depth: number,
  kind: number,
  laced = 0,
): Buffer => {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([depth, kind, 0, 0, laced], 8);
  return part("IHDR", head);
};
const ROUNDS = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;
const PALETTE: readonly Point[] = Array.from({ length: 256 }, (_, at) => [
  (at * 37) & 255,
  (at * 91) & 255,
  (at * 151) & 255,
  at % 3 === 0 ? 128 : 255,
]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const;

/** A PNG written here, by the words of its standard, with all five ways to write a row. `value` gives the numbers of a point. */
function pngFile(options: {
  readonly width: number;
  readonly height: number;
  readonly kind: keyof typeof CHANNELS;
  readonly depth: number;
  readonly laced?: boolean;
  readonly value: (x: number, y: number) => readonly number[];
  readonly extra?: readonly Buffer[];
  readonly cut?: number;
}): Buffer {
  const { width, height, kind, depth, value } = options;
  const step = Math.max(1, (CHANNELS[kind] * depth) >> 3);
  const rows: Buffer[] = [];
  for (const [left, top, across, down] of options.laced === true ? ROUNDS : [[0, 0, 1, 1]]) {
    let above: Buffer | undefined;
    for (let y = top!; y < height; y += down!) {
      const numbers: number[] = [];
      for (let x = left!; x < width; x += across!) numbers.push(...value(x, y));
      if (numbers.length === 0) continue;
      const row = Buffer.alloc(Math.ceil((numbers.length * depth) / 8));
      numbers.forEach((number, at) => {
        if (depth === 16) row.writeUInt16BE(number, at * 2);
        else if (depth === 8) row[at] = number;
        else row[(at * depth) >> 3]! |= number << (8 - depth - ((at * depth) & 7));
      });
      const how = rows.length % 5;
      const said = Buffer.alloc(row.length);
      for (let at = 0; at < row.length; at += 1) {
        const a = at >= step ? row[at - step]! : 0;
        const b = above?.[at] ?? 0;
        const c = at >= step ? (above?.[at - step] ?? 0) : 0;
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][how]!;
        said[at] = row[at]! - guess;
      }
      rows.push(Buffer.concat([Buffer.from([how]), said]));
      above = row;
    }
  }
  const packed = deflateSync(Buffer.concat(rows));
  const pieces: Buffer[] = [];
  // In odd pieces, as programs write them.
  for (let at = 0; at < packed.length; at += options.cut ?? 97)
    pieces.push(part("IDAT", packed.subarray(at, at + (options.cut ?? 97))));
  return Buffer.concat([
    SIGNATURE,
    headPart(width, height, depth, kind, options.laced === true ? 1 : 0),
    part("tEXt", Buffer.from("Comment\0a word that nobody needs")),
    ...(options.extra ?? []),
    ...pieces,
    part("IEND", Buffer.alloc(0)),
  ]);
}

/** Reads what Omega has written: its points, row by row. */
function pointsOf(png: Buffer): {
  readonly width: number;
  readonly height: number;
  readonly at: (x: number, y: number) => Colour;
} {
  expect(png.subarray(0, 8).equals(SIGNATURE)).toBe(true);
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  expect([...png.subarray(24, 29)]).toEqual([8, 2, 0, 0, 0]);
  const names: string[] = [];
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const body = png.subarray(at + 4, at + 8 + length);
    expect(png.readUInt32BE(at + 8 + length)).toBe(crc32(body));
    names.push(body.toString("latin1", 0, 4));
    if (names.at(-1) === "IDAT") data.push(body.subarray(4));
    at += 12 + length;
  }
  expect(names).toEqual(["IHDR", "IDAT", "IEND"]);
  const raw = inflateSync(Buffer.concat(data));
  const bytes = width * 3;
  const rgb = Buffer.alloc(bytes * height);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < bytes; x += 1) {
      const how = raw[y * (bytes + 1)]!;
      expect([0, 2]).toContain(how);
      rgb[y * bytes + x] =
        raw[y * (bytes + 1) + 1 + x]! + (how === 2 && y > 0 ? rgb[(y - 1) * bytes + x]! : 0);
    }
  return {
    width,
    height,
    at: (x, y) => [...rgb.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)] as never,
  };
}

const GROUND: Colour = [30, 40, 90];
const over = ([red, green, blue, solid]: Point): Colour =>
  [red, green, blue].map((value, at) =>
    Math.round((value * solid) / 255 + GROUND[at]! * (1 - solid / 255)),
  ) as never;
const isNear = (one: Colour, other: Colour, by = 1): boolean =>
  one.every((value, at) => Math.abs(value - other[at]!) <= by);

describe("reading a PNG", () => {
  const [width, height] = [23, 17];
  const mix = (x: number, y: number, by: number): number => (x * by + y * 57) & 255;
  type Kind = {
    readonly name: string;
    readonly kind: keyof typeof CHANNELS;
    readonly depth: number;
    readonly value: (x: number, y: number) => readonly number[];
    readonly point: (x: number, y: number) => Point;
    readonly extra?: readonly Buffer[];
  };
  const palette = part("PLTE", Buffer.from(PALETTE.flatMap(([r, g, b]) => [r, g, b])));
  const clear = part("tRNS", Buffer.from(PALETTE.map(([, , , solid]) => solid)));
  const kinds: Kind[] = [
    ...[8, 16].flatMap((depth): Kind[] => {
      const wide = (value: number): number => (depth === 16 ? value * 256 + 77 : value);
      const rgba = (x: number, y: number): Point => [
        mix(x, y, 7),
        mix(x, y, 31),
        mix(x, y, 113),
        mix(x, y, 5),
      ];
      return [
        {
          name: "colours",
          kind: 2,
          depth,
          value: (x, y) => rgba(x, y).slice(0, 3).map(wide),
          point: (x, y) => [rgba(x, y)[0], rgba(x, y)[1], rgba(x, y)[2], 255],
        },
        {
          name: "colours, partly see-through",
          kind: 6,
          depth,
          value: (x, y) => rgba(x, y).map(wide),
          point: rgba,
        },
        {
          name: "grey, partly see-through",
          kind: 4,
          depth,
          value: (x, y) => [mix(x, y, 7), mix(x, y, 5)].map(wide),
          point: (x, y) => [mix(x, y, 7), mix(x, y, 7), mix(x, y, 7), mix(x, y, 5)],
        },
      ];
    }),
    ...[1, 2, 4, 8].flatMap((depth): Kind[] => {
      const most = 2 ** depth - 1;
      const of = (x: number, y: number): number => mix(x, y, 7) & most;
      const grey = (x: number, y: number): number => Math.round((of(x, y) * 255) / most);
      const one = Buffer.alloc(2);
      one.writeUInt16BE(1);
      return [
        {
          name: "grey",
          kind: 0,
          depth,
          value: (x, y) => [of(x, y)],
          point: (x, y) => [grey(x, y), grey(x, y), grey(x, y), 255],
        },
        {
          name: "grey with one colour that is see-through",
          kind: 0,
          depth,
          value: (x, y) => [of(x, y)],
          point: (x, y) => [grey(x, y), grey(x, y), grey(x, y), of(x, y) === 1 ? 0 : 255],
          extra: [part("tRNS", one)],
        },
        {
          name: "a list of colours",
          kind: 3,
          depth,
          value: (x, y) => [of(x, y)],
          point: (x, y) => PALETTE[of(x, y)]!,
          extra: [palette, clear],
        },
      ];
    }),
  ];

  it.each(
    kinds.flatMap((kind) =>
      [false, true].map((laced) => [`${kind.name}, ${kind.depth} bit`, laced, kind] as const),
    ),
  )("%s, in rounds: %s", async (_name, laced, { point, ...kind }) => {
    const file = put("one.png", pngFile({ width, height, laced, ...kind }));
    const small = await smallPicture(file, { width: 999, height: 999 }, { ground: GROUND });
    if (typeof small === "string") throw new Error(small);
    const seen = pointsOf(small.png);
    expect([seen.width, seen.height]).toEqual([width, height]); // never larger than it is
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1)
        expect(isNear(seen.at(x, y), over(point(x, y))), `${x}, ${y}: ${seen.at(x, y)}`).toBe(true);
  });

  it("makes it smaller with the mean of the points, in its own proportions", async () => {
    const value = (x: number, y: number): readonly number[] => [x < 40 ? 200 : 0, y * 2, 10];
    const file = put("big.png", pngFile({ width: 80, height: 40, kind: 2, depth: 8, value }));
    const small = await smallPicture(file, { width: 8, height: 100 }, { ground: GROUND });
    if (typeof small === "string") throw new Error(small);
    expect([small.width, small.height]).toEqual([8, 4]);
    const seen = pointsOf(small.png);
    expect(seen.at(0, 0)).toEqual([200, 9, 10]);
    expect(seen.at(7, 3)).toEqual([0, 69, 10]);
  });

  it("a photo that is too much for a slow line gets fewer points, and keeps its proportions", async () => {
    let last = 1;
    const noise = (): number => (last = (last * 48_271) % 2_147_483_647) & 255;
    const value = (): readonly number[] => [noise(), noise(), noise()];
    const file = put(
      "photo.png",
      pngFile({ width: 300, height: 200, kind: 2, depth: 8, value, cut: 65_536 }),
    );
    const most = { width: 300, height: 200 };
    const whole = await smallPicture(file, most, { ground: GROUND });
    const less = await smallPicture(file, most, { ground: GROUND, mostBytes: 40_000 });
    if (typeof whole === "string" || typeof less === "string") throw new Error("not shown");
    expect(whole.png.length).toBeGreaterThan(100_000);
    expect(less.png.length).toBeLessThanOrEqual(40_000);
    expect(less.width / less.height).toBeCloseTo(1.5, 1);
    expect(pointsOf(less.png).width).toBe(less.width);
  });

  it("a colour that is see-through shows what it stands on", async () => {
    const see = Buffer.alloc(6);
    [9, 8, 7].forEach((number, at) => void see.writeUInt16BE(number, at * 2));
    const value = (x: number): readonly number[] => (x === 0 ? [9, 8, 7] : [9, 8, 6]);
    const file = put(
      "see.png",
      pngFile({ width: 2, height: 1, kind: 2, depth: 8, value, extra: [part("tRNS", see)] }),
    );
    const small = await smallPicture(file, { width: 9, height: 9 }, { ground: GROUND });
    if (typeof small === "string") throw new Error(small);
    expect(pointsOf(small.png).at(0, 0)).toEqual(GROUND);
    expect(pointsOf(small.png).at(1, 0)).toEqual([9, 8, 6]);
  });
});

describe("a picture that nobody can show", () => {
  const small = (file: string, withinMs = 5_000, tools: readonly Tool[] = []) =>
    smallPicture(file, { width: 100, height: 100 }, { ground: GROUND, withinMs, tools });
  const value = (x: number, y: number): readonly number[] => [x & 255, y & 255, 0];
  const good = pngFile({ width: 60, height: 60, kind: 2, depth: 8, value });

  it("is not there, is a folder, is something else, or has nothing in it", async () => {
    expect(await small(path.join(folder, "none.png"))).toBe("gone");
    expect(await small(folder)).toBe("noPicture");
    expect(await small(put("page.png", Buffer.from("<html>".repeat(20))))).toBe("noPicture");
    expect(await small(put("empty.png", Buffer.alloc(0)))).toBe("noPicture");
    expect(await small(put("svg.png", Buffer.from(`<svg xmlns="x">${" ".repeat(50)}`)))).toBe(
      "noPicture",
    );
  });

  it.skipIf(process.platform === "win32")(
    "a pipe with its name does not hold the chat",
    async () => {
      const pipe = path.join(folder, "pipe.png");
      execFileSync("mkfifo", [pipe]);
      const began = performance.now();
      expect(await pictureHead(pipe)).toBe("noPicture");
      expect(await small(pipe)).toBe("noPicture");
      expect(performance.now() - began).toBeLessThan(1_000);
    },
  );

  it("says that it has more points than can be shown, before anything of them is read", async () => {
    const huge = Buffer.concat([SIGNATURE, headPart(100_000, 100_000, 8, 2), Buffer.alloc(64)]);
    expect(await small(put("huge.png", huge))).toBe("tooLarge");
  });

  it("a small file that says it is 64,000,000 points wide or high does not hold the chat", async () => {
    let longest = 0;
    let last = performance.now();
    const clock = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 1);
    try {
      for (const [width, height] of [
        [64_000_000, 1],
        [1, 64_000_000],
        [32_000_000, 2],
        [32_769, 1],
        [1, 32_769],
      ] as const) {
        const zeros = part("IDAT", deflateSync(Buffer.alloc(200)));
        const bomb = Buffer.concat([SIGNATURE, headPart(width, height, 8, 0), zeros]);
        const file = put("wide-bomb.png", bomb);
        expect(bomb.length).toBeLessThan(100);
        expect(await pictureHead(file), `${width} x ${height}`).toBe("tooLarge");
        expect(await small(file), `${width} x ${height}`).toBe("tooLarge");
      }
    } finally {
      clearInterval(clock);
    }
    expect(longest).toBeLessThan(500); // it was 3,800 ms
  });

  it("the longest side that is read is read right, lying and standing", async () => {
    for (const [width, height] of [
      [32_768, 2],
      [2, 32_768],
    ] as const) {
      const file = put("long.png", pngFile({ width, height, kind: 0, depth: 8, value: () => [9] }));
      expect(await small(file), `${width} x ${height}`).toMatchObject(
        width > height ? { width: 100, height: 1 } : { width: 1, height: 100 },
      );
    }
  });

  it("another file than the one that was looked at is not read: it can have another size", async () => {
    const file = put("again.png", good);
    const head = await pictureHead(file);
    if (typeof head === "string") throw new Error(head);
    const options = { ground: GROUND, stamp: head.stamp };
    expect(typeof (await smallPicture(file, { width: 9, height: 9 }, options))).toBe("object");
    put("again.png", Buffer.concat([good, Buffer.alloc(1)]));
    expect(await smallPicture(file, { width: 9, height: 9 }, options)).toBe("changed");
  });

  it("is broken wherever it is cut, and at whatever byte it is changed it ends in time", async () => {
    for (let at = 40; at < good.length - 12; at += 37)
      expect(await small(put("cut.png", good.subarray(0, at)))).toBe("broken");
    for (let at = 8; at < good.length; at += 11) {
      const other = Buffer.from(good);
      other[at]! ^= 0x5a;
      const said = await small(put("other.png", other));
      if (typeof said === "string") expect(["broken", "noPicture", "tooLarge"]).toContain(said);
    }
  });

  it("does not unpack more than its size says", async () => {
    // 300 MB of zeros in 300 kB, behind the size of a picture of 4 x 4 points.
    const bomb = Buffer.concat([
      SIGNATURE,
      headPart(4, 4, 8, 2),
      part("IDAT", deflateSync(Buffer.alloc(300_000_000))),
      part("IEND", Buffer.alloc(0)),
    ]);
    const file = put("bomb.png", bomb);
    const before = process.memoryUsage().rss;
    const said = await small(file);
    expect(typeof said).toBe("object");
    expect(process.memoryUsage().rss - before).toBeLessThan(120_000_000);
  }, 30_000);

  it("is given up after its time", async () => {
    const wide = pngFile({
      width: 3_000,
      height: 2_000,
      kind: 2,
      depth: 8,
      value: (x, y) => [(x * y) & 255, x & 255, y & 255],
      cut: 65_536,
    });
    expect(await small(put("wide.png", wide), 1)).toBe("slow");
  }, 60_000);

  it("leaves no file open", async () => {
    if (process.platform !== "linux") return;
    const open = (): number => readdirSync("/proc/self/fd").length;
    await small(put("good.png", good));
    const before = open();
    for (let one = 0; one < 20; one += 1) {
      await small(put("good.png", good));
      await small(put("cut.png", good.subarray(0, 300)));
      await small(put("wide.png", good), 0);
    }
    // One whose time is over closes its file when it comes back.
    await vi.waitFor(() => expect(open()).toBeLessThanOrEqual(before + 1));
  });
});

describe("the chat goes on while a picture is read", () => {
  it("a screenshot of 5120 x 2880 points never holds it for long", async () => {
    const [width, height] = [5_120, 2_880];
    const row = Buffer.alloc(1 + width * 4);
    const pieces: Buffer[] = [];
    for (let y = 0; y < height; y += 1) {
      const next = Buffer.from(row);
      next[0] = y === 0 ? 0 : 4;
      if (y % 40 === 0) for (let at = 1; at < next.length; at += 7) next[at] = (at * y) & 255;
      pieces.push(next);
    }
    const file = put(
      "screen.png",
      Buffer.concat([
        SIGNATURE,
        headPart(width, height, 8, 6),
        part("IDAT", deflateSync(Buffer.concat(pieces), { level: 1 })),
        part("IEND", Buffer.alloc(0)),
      ]),
    );
    let longest = 0;
    let last = performance.now();
    const clock = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 1);
    const began = performance.now();
    const cpu = process.cpuUsage();
    const small = await smallPicture(
      file,
      { width: 896, height: 504 },
      { ground: GROUND, withinMs: 60_000 },
    );
    const took = performance.now() - began;
    const used = process.cpuUsage(cpu);
    clearInterval(clock);
    console.log(
      `5120 x 2880: ${Math.round(took)} ms, ${Math.round((used.user + used.system) / 1_000)} ms of a processor, never held for more than ${Math.round(longest)} ms`,
    );
    expect(typeof small).toBe("object");
    expect(longest).toBeLessThan(took / 4);
  }, 90_000);
});

describe("the first bytes of the other kinds", () => {
  const bytes = (...parts: readonly (string | readonly number[])[]): Buffer =>
    Buffer.concat([
      ...parts.map((one) =>
        typeof one === "string" ? Buffer.from(one, "latin1") : Buffer.from(one),
      ),
      Buffer.alloc(40),
    ]);
  const exif = (turned: number, isLittle: boolean): readonly number[] => {
    const two = (value: number) => (isLittle ? [value, 0] : [0, value]);
    const four = (value: number) => (isLittle ? [value, 0, 0, 0] : [0, 0, 0, value]);
    const tiff = [
      ...(isLittle ? [0x49, 0x49] : [0x4d, 0x4d]),
      ...two(42),
      ...four(8),
      ...two(1),
      ...(isLittle ? [0x12, 0x01] : [0x01, 0x12]),
      ...two(3),
      ...four(1),
      ...two(turned),
      ...[0, 0],
      ...four(0),
    ];
    return [0xff, 0xe1, 0, tiff.length + 8, ...Buffer.from("Exif\0\0"), ...tiff];
  };
  const size = [0xff, 0xc2, 0, 17, 8, 2, 208, 5, 0, 3]; // 1280 x 720, the kind that comes in rounds

  it.each([
    ["gif", bytes("GIF89a", [64, 1, 200, 0]), "gif", 320, 200, 1],
    [
      "bmp",
      bytes("BM", Array(16).fill(0), [64, 1, 0, 0], [0x38, 0xff, 0xff, 0xff]),
      "bmp",
      320,
      200,
      1,
    ],
    [
      "webp",
      bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", Array(8).fill(0), [63, 1, 0, 199, 0, 0]),
      "webp",
      320,
      200,
      1,
    ],
    [
      "webp, one frame",
      bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", Array(10).fill(0), [64, 1, 200, 0]),
      "webp",
      320,
      200,
      1,
    ],
    [
      "webp, without loss",
      bytes("RIFF", [0, 0, 0, 0], "WEBPVP8L", [0, 0, 0, 0, 0x2f, 0x3f, 0xc1, 0x31, 0]),
      "webp",
      320,
      200,
      1,
    ],
    ["jpeg", bytes([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1], size), "jpeg", 1280, 720, 1],
    ["jpeg, turned", bytes([0xff, 0xd8], exif(6, true), size), "jpeg", 720, 1280, 6],
    ["jpeg, upside down", bytes([0xff, 0xd8], exif(3, false), [0xff], size), "jpeg", 1280, 720, 3],
    ["jpeg, no such turn", bytes([0xff, 0xd8], exif(9, false), size), "jpeg", 1280, 720, 1],
  ] as const)("%s", async (name, begin, kind, width, height, turned) => {
    expect(await pictureHead(put(`${name}.x`, begin))).toEqual({
      kind,
      width,
      height,
      turned,
      stamp: expect.any(String),
      size: begin.length,
    });
  });

  it("a JPEG without a size, or one that says nothing true about its parts, is none", async () => {
    expect(await pictureHead(put("a.jpg", bytes([0xff, 0xd8, 0xff, 0xda, 0, 4])))).toBe(
      "noPicture",
    );
    expect(await pictureHead(put("b.jpg", bytes([0xff, 0xd8], Array(40).fill(0xff))))).toBe(
      "noPicture",
    );
    expect(await pictureHead(put("c.jpg", bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0])))).toBe(
      "noPicture",
    );
  });
});

describe("what is no PNG is read by a program of this computer", () => {
  const jpeg = (turned = 1): Buffer => {
    const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, turned, 0, 0];
    return Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, tiff.length + 12]),
      Buffer.from("Exif\0\0"),
      Buffer.from([...tiff, 0, 0, 0, 0]),
      Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 2, 0, 3, 3]), // 3 x 2 points
      Buffer.alloc(40),
    ]);
  };
  // As they lie in the file:  1 2 3
  //                           4 5 6
  const value = (x: number, y: number): readonly number[] => [(y * 3 + x + 1) * 10, 0, 0];
  const node = (script: string, writesFile = false, reads: Tool["reads"] = ["jpeg"]): Tool => ({
    program: process.execPath,
    reads,
    writesFile,
    args: ({ to, most, kind, file }) => [
      "-e",
      script,
      "--",
      to,
      JSON.stringify({ most, kind, file }),
    ],
  });
  const png = () =>
    JSON.stringify(pngFile({ width: 3, height: 2, kind: 2, depth: 8, value }).toString("base64"));
  const numbers = async (turned: number, tools: readonly Tool[]): Promise<number[][] | string> => {
    const small = await smallPicture(
      put("photo.jpg", jpeg(turned)),
      { width: 100, height: 100 },
      { ground: GROUND, withinMs: 20_000, tools },
    );
    if (typeof small === "string") return small;
    const seen = pointsOf(small.png);
    return Array.from({ length: seen.height }, (_, y) =>
      Array.from({ length: seen.width }, (_, x) => seen.at(x, y)[0] / 10),
    );
  };

  it("stands as the camera was held", async () => {
    const tool = node(`process.stdout.write(Buffer.from(${png()}, "base64"))`);
    const as = {
      1: [
        [1, 2, 3],
        [4, 5, 6],
      ],
      2: [
        [3, 2, 1],
        [6, 5, 4],
      ],
      3: [
        [6, 5, 4],
        [3, 2, 1],
      ],
      4: [
        [4, 5, 6],
        [1, 2, 3],
      ],
      5: [
        [1, 4],
        [2, 5],
        [3, 6],
      ],
      6: [
        [4, 1],
        [5, 2],
        [6, 3],
      ],
      7: [
        [6, 3],
        [5, 2],
        [4, 1],
      ],
      8: [
        [3, 6],
        [2, 5],
        [1, 4],
      ],
    };
    for (const [turned, rows] of Object.entries(as))
      expect(await numbers(Number(turned), [tool]), `turned ${turned}`).toEqual(rows);
  }, 60_000);

  it("a program that writes a file writes it into a folder only for its owner, and nothing stays there", async () => {
    const seen = path.join(folder, "seen.json");
    const tool = node(
      `const fs = require("node:fs"), path = require("node:path"), to = process.argv[1];
       fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ to, mode: fs.statSync(path.dirname(to)).mode & 0o777 }));
       fs.writeFileSync(to, Buffer.from(${png()}, "base64"));`,
      true,
    );
    expect(await numbers(1, [tool])).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    const { to, mode } = JSON.parse(execFileSync("cat", [seen], { encoding: "utf8" }));
    if (process.platform !== "win32") expect(mode).toBe(0o700);
    expect(statSync(path.dirname(to), { throwIfNoEntry: false })).toBeUndefined();
  }, 30_000);

  it("takes the next program when one is not there, and says so when none is", async () => {
    const none: Tool = { program: "omega-no-such-reader", reads: ["jpeg"], args: () => [] };
    const tool = node(`process.stdout.write(Buffer.from(${png()}, "base64"))`);
    expect(await numbers(1, [none, tool])).toHaveLength(2);
    expect(await numbers(1, [none])).toBe("noReader");
    expect(await numbers(1, [node("", false, ["gif"])])).toBe("noReader");
  }, 30_000);

  it("ends one that hangs, that says nothing true or that fails", async () => {
    const small = (tool: Tool, withinMs = 20_000) =>
      smallPicture(
        put("photo.jpg", jpeg()),
        { width: 9, height: 9 },
        { ground: GROUND, withinMs, tools: [tool] },
      );
    const began = performance.now();
    expect(await small(node("setInterval(() => {}, 1000)"), 700)).toBe("slow");
    expect(performance.now() - began).toBeLessThan(5_000);
    expect(await small(node("process.exit(3)"))).toBe("broken");
    expect(await small(node("process.stdout.write('no picture')"))).toBe("broken");
  }, 60_000);

  // The real ones, where they are.
  const has = (program: string): boolean => spawnSync(program, ["-version"]).error === undefined;
  const isHere = process.platform === "linux" && (has("convert") || has("magick") || has("ffmpeg"));
  it.skipIf(!isHere)(
    "the programs of this computer read a true JPEG",
    async () => {
      const file = path.join(folder, "true.jpg");
      const from = put(
        "true.png",
        pngFile({ width: 64, height: 32, kind: 2, depth: 8, value: () => [200, 40, 20] }),
      );
      if (has("convert")) execFileSync("convert", [from, file]);
      else execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", from, file]);
      const small = await smallPicture(
        file,
        { width: 16, height: 16 },
        { ground: GROUND, withinMs: 20_000 },
      );
      if (typeof small === "string") throw new Error(small);
      expect([small.width, small.height]).toEqual([16, 8]);
      expect(isNear(pointsOf(small.png).at(8, 4), [200, 40, 20], 12)).toBe(true);
    },
    30_000,
  );
});
