import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as esbuild from "esbuild";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compileCacheCode } from "./launcher-env-file.mjs";
import {
  BEHIND_IT,
  FIRST_SCREEN,
  renewStartPack,
  START_PACK,
  startPackProblems,
  startParts,
  writeStartPack,
} from "./start-pack.mjs";

const code = await compileCacheCode(esbuild, "start-pack.ts");
let dir;
const pack = () => path.join(dir, START_PACK);
const part = (name, from) =>
  writeFileSync(path.join(dir, "chunks", name), `export default ${JSON.stringify(from)};\n`);
const launcher = (version) =>
  writeFileSync(path.join(dir, "omega-launch.cjs"), `useStartPack(__dirname, "${version}", args);`);
beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-start-pack-"));
  mkdirSync(path.join(dir, "chunks"));
  for (const name of ["screen.mjs", "a.mjs", "b.mjs", "rare.mjs"]) part(name, "the pack");
  await writeStartPack(dir, ["a.mjs", "b.mjs"], "1.2.3");
  for (const name of ["screen.mjs", "a.mjs", "b.mjs", "rare.mjs"]) part(name, "its file");
  launcher("1.2.3");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Where a start took each part from. With `reads`: how often it had read the pack when that part was there. */
function start({
  args = [],
  giveBack = 60_000,
  version = "1.2.3",
  wait = 0,
  memory = false,
  reads = false,
  after = 0,
  order = ["screen", "a", "rare", "b"],
} = {}) {
  writeFileSync(
    path.join(dir, "launch.cjs"),
    `const fs = require("node:fs"), read = fs.readFileSync;
let packReads = 0;
fs.readFileSync = (file, ...rest) => {
  if (String(file).endsWith("${START_PACK}")) packReads += 1;
  return read(file, ...rest);
};
const module_ = { exports: {} };
((module) => {\n${code}\n})(module_);
module_.exports.useStartPack(__dirname, ${JSON.stringify(version)}, ${JSON.stringify(args)}, ["a.mjs", "other.mjs"], ${giveBack});
(async () => {
  const from = {}, reads = {};
  let memory;
  for (const name of ${JSON.stringify(order)}) {
    if (name === "b") await new Promise((done) => setTimeout(done, ${wait}));
    memory = process.memoryUsage().arrayBuffers;
    from[name] = (await import("./chunks/" + name + ".mjs")).default;
    reads[name] = packReads;
  }
  await new Promise((done) => setTimeout(done, ${after}));
  process.stdout.write(JSON.stringify(${memory} ? [memory, process.memoryUsage().arrayBuffers] : ${reads} ? reads : from));
})();`,
  );
  return JSON.parse(
    execFileSync(process.execPath, [path.join(dir, "launch.cjs")], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }),
  );
}
const FILES = { screen: "its file", a: "its file", rare: "its file", b: "its file" };
const PACKED = { ...FILES, a: "the pack", b: "the pack" };

describe("the start of a chat", () => {
  it("takes the parts behind the first screen from the pack, and every other one from its file", () => {
    for (const args of [[], ["chat"], ["chat", "--model", "x"], ["-p", "hello"]])
      expect(start({ args }), args.join(" ")).toEqual(PACKED);
  });

  it("reads it once, and only when a part is asked for that begins what loads behind the first screen", () => {
    expect(start({ reads: true })).toEqual({ screen: 0, a: 1, rare: 1, b: 1 });
    const order = ["rare", "b", "screen", "a"]; // b lies in the pack, but it begins nothing
    expect(start({ reads: true, order })).toEqual({ rare: 0, b: 0, screen: 0, a: 1 });
    expect(start({ order })).toEqual({ ...PACKED, b: "its file" });
    expect(start({ reads: true, args: ["doctor"] })).toEqual({ screen: 0, a: 0, rare: 0, b: 0 });
  });

  it("reads nothing of it for another command, or where the answer is there at once", () => {
    for (const args of [["doctor"], ["--version"], ["-h"], ["chat", "--help"]])
      expect(start({ args }), args.join(" ")).toEqual(FILES);
  });

  it("gives it back after the start, and its memory at once", async () => {
    expect(start({ giveBack: 20, wait: 400 })).toEqual({ ...PACKED, b: "its file" });
    part("b.mjs", "x".repeat(9_000_000));
    await renewStartPack(dir);
    const [meanwhile, afterTheLastPart] = start({ memory: true, after: 100 });
    expect(meanwhile).toBeGreaterThan(8_000_000);
    expect(afterTheLastPart).toBeLessThan(2_000_000);
  });

  const whole = () => readFileSync(pack());
  it.each([
    ["is missing", () => rmSync(pack())],
    ["is empty", () => writeFileSync(pack(), "")],
    ["is cut short", () => writeFileSync(pack(), whole().subarray(0, -1))],
    ["is longer", () => writeFileSync(pack(), Buffer.concat([whole(), Buffer.from("\n")]))],
    [
      "has one letter changed",
      () =>
        writeFileSync(
          pack(),
          whole()
            .toString()
            .replace(/pack";\n$/, 'pick";\n'),
        ),
    ],
    ["is full of zeros", () => writeFileSync(pack(), Buffer.alloc(whole().length))],
    [
      "ends in zeros",
      () => writeFileSync(pack(), Buffer.concat([whole().subarray(0, -9), Buffer.alloc(9)])),
    ],
    ["is a folder", () => (rmSync(pack()), mkdirSync(pack()))],
  ])("goes on from the files, without a word, when the pack %s", (_, damage) => {
    damage();
    expect(start()).toEqual(FILES);
  });

  it("goes on from the files when the pack is of another version", () => {
    expect(start({ version: "1.2.4" })).toEqual(FILES);
  });
});

describe("the pack", () => {
  it("is made again after its parts were changed, and holds them byte for byte", async () => {
    expect(await startPackProblems(dir)).toEqual(
      ["a.mjs", "b.mjs"].map(
        (name) => `${START_PACK}: ${name} is not the part that lies in chunks/`,
      ),
    );
    await renewStartPack(dir);
    expect(await startPackProblems(dir)).toEqual([]);
    expect(start()).toEqual(FILES);
  });

  it("is no good for a release when a start would not take it, or when it holds more than parts", async () => {
    await renewStartPack(dir);
    launcher("1.2.4");
    expect(await startPackProblems(dir)).toEqual([
      `${START_PACK}: the launcher does not take one of version 1.2.3`,
    ]);
    launcher("1.2.3");
    const right = whole();
    writeFileSync(pack(), right.replace(/"sum":\d/, '"sum":'));
    expect(await startPackProblems(dir)).toEqual([`${START_PACK}: its sum is another one`]);
    writeFileSync(pack(), `${right}process.exit(1);`);
    expect(await startPackProblems(dir)).toEqual([
      `${START_PACK}: its sum is another one`,
      `${START_PACK}: it holds more or less than its first line says`,
    ]);
  });
  const whole = () => readFileSync(pack(), "utf8");
});

describe("the parts of a start", () => {
  const output = (entry, ...imports) => ({
    ...(entry === undefined ? {} : { entryPoint: `packages/cli/dist/${entry}.js` }),
    imports: imports.map(([name, kind = "import-statement"]) => ({
      path: `out/chunks/${name}.mjs`,
      kind,
    })),
  });
  const outputs = {
    "out/chunks/screen.mjs": output("screen", ["ink"], ["app", "dynamic-import"]),
    "out/chunks/ink.mjs": output(undefined, ["screen"]),
    "out/chunks/app.mjs": output("app", ["ink"], ["core"], ["rare", "dynamic-import"]),
    "out/chunks/core.mjs": output(undefined),
    "out/chunks/rare.mjs": output("rare"),
  };

  it("are those behind the first screen, without its own and without what is loaded only when it is needed", () => {
    expect(startParts(outputs, ["screen"], ["app"], ["rare"])).toEqual({
      begins: ["app.mjs", "rare.mjs", "core.mjs"],
      pack: ["app.mjs", "core.mjs"],
    });
  });

  it("begin with every part that the chat loads behind its first screen", () => {
    const app = readFileSync(new URL("../src/chat/tui/load-app.ts", import.meta.url), "utf8");
    const parts = [...app.matchAll(/\["(.+?)\.tsx?", /g)].map(([, name]) => name);
    expect(parts.length).toBeGreaterThan(10);
    expect(BEHIND_IT).toEqual(expect.arrayContaining(parts));
  });

  it("are not read before the first line: no part that omega.mjs or the first screen imports has the pack read", () => {
    const shared = {
      ...outputs,
      "out/omega.mjs": output("index", ["small"], ["screen", "dynamic-import"]),
      "out/chunks/small.mjs": output(undefined),
      "out/chunks/app.mjs": output("app", ["ink"], ["small"], ["core"]),
    };
    expect(startParts(shared, ["index", "screen"], ["app"], [])).toEqual({
      begins: ["app.mjs", "core.mjs"],
      pack: ["app.mjs", "core.mjs"],
    });
    expect(FIRST_SCREEN[0]).toBe("index");
  });

  it("stop the build when one of them has another name", () => {
    expect(() => startParts(outputs, ["gone"], ["app"])).toThrow(
      "no part for packages/cli/dist/gone.js",
    );
  });
});
