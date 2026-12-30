// The parts of the first screen, joined into a few files: the same program runs, in the same order, and nothing asks for a part that is gone.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as esbuild from "esbuild";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MOMENTS,
  doesSomething,
  fromJoined,
  groupsOf,
  joinFirstParts,
  loadsOfOthers,
} from "./bundle-first-parts.mjs";
import { FIRST_SCREEN } from "./start-pack.mjs";

const SOURCES = {
  "index.js": `import { say } from "./base.js"; say("index");
    if (process.argv[2] === "other") await import("./other.js"); else if (process.argv[2] === "third") await import("./third.js"); else { await import("./chat/screen.js"); await import("./chat/app.js"); }`,
  "base.js": `import path from "node:path"; const seen = []; console.log("base runs");
    export let count = 0; export const say = (word) => { count += 1; seen.push(word); console.log(count, word, path.basename("/x/" + word)); };`,
  "words.js": `import { say } from "./base.js"; say("words runs"); const seen = "words"; export const word = (text) => seen + ":" + text;`,
  "ui.js": `import { word } from "./words.js"; import { count } from "./base.js"; console.log("ui runs at", count);
    class Draws { static made = 0; constructor() { Draws.made += 1; } } export { Draws as default }; export const draw = () => word("drawn " + new Draws().constructor.made);`,
  "chat/screen.js": `import { draw } from "../ui.js"; import { say } from "../base.js"; import { hold } from "./hold.js"; import { quiet } from "./quiet.js"; hold(quiet()); say(draw()); export const screen = "screen";`,
  "chat/hold.js": `export const hold = () => {};`,
  "chat/quiet.js": `export const quiet = () => "quiet";`,
  "chat/app.js": `import Draws, { draw } from "../ui.js"; import { word } from "../words.js"; import { say } from "../base.js"; import { hold } from "./hold.js"; hold(); say(draw()); say(word("app " + Draws.made));`,
  "third.js": `import { draw } from "./ui.js"; console.log("third", draw());`,
  "other.js": `import { say } from "./base.js"; import { word } from "./words.js"; import { quiet } from "./chat/quiet.js"; say(word("other" + quiet()));`,
};
const DIST = "packages/cli/dist";
let root;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-first-parts-")));
  mkdirSync(path.join(root, DIST, "chat"), { recursive: true });
  for (const [name, text] of Object.entries(SOURCES))
    writeFileSync(path.join(root, DIST, name), text);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function bundled() {
  const { metafile } = await esbuild.build({
    absWorkingDir: root,
    entryPoints: { omega: `${DIST}/index.js` },
    outdir: "out",
    outExtension: { ".js": ".mjs" },
    chunkNames: "chunks/[name]-[hash]",
    bundle: true,
    splitting: true,
    platform: "node",
    format: "esm",
    target: "node22",
    metafile: true,
    legalComments: "eof",
  });
  return metafile;
}
const run = (...args) => {
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [path.join(root, "out/omega.mjs"), ...args],
    { encoding: "utf8" },
  );
  return stdout + stderr;
};
const parts = () => readdirSync(path.join(root, "out/chunks")).sort();
const moments = [["index"], ["chat/screen"]];
const how = { moments };
/** Joined as far as the cap lets it; `mostExtra` is what another command may load on top. */
const join = (metafile, more = {}) =>
  joinFirstParts({ esbuild, metafile, repoRoot: root, ...how, ...more });
/** Every group in one, whatever it costs the others. */
const everything = { mostExtra: Number.POSITIVE_INFINITY, staysAlone: () => false };

describe("the parts of the first screen", () => {
  it("are the ones that the start pack names", () => {
    expect(MOMENTS.flat().sort()).toEqual([...FIRST_SCREEN].sort());
  });

  it("run as before when they are joined, also for another command", async () => {
    const metafile = await bundled();
    const before = { chat: run(), other: run("other"), third: run("third") };
    expect(before.chat).toContain("words:app 2");
    expect(before.other).toContain("words:otherquiet");
    expect(before.other).not.toContain("ui runs");
    const [count, files] = await join(metafile, { mostExtra: 100 });
    expect(count).toBeGreaterThan(files);
    expect(parts().filter((name) => name.startsWith("first-"))).toHaveLength(files);
    expect(run()).toBe(before.chat);
    expect(run("other")).toBe(before.other);
    expect(run("third")).toBe(before.third);
  });

  it("control: without a cap another command runs what only the chat had", async () => {
    const metafile = await bundled();
    const before = { chat: run(), other: run("other") };
    await join(metafile, everything);
    expect(run()).toBe(before.chat);
    expect(run("other")).toContain("ui runs");
  });

  it("cost no other start point more than the cap, the chat behind the screen among them", async () => {
    const names = [`${DIST}/other.js`, `${DIST}/third.js`, `${DIST}/chat/app.js`];
    const metafile = await bundled();
    const before = loadsOfOthers(metafile.outputs, moments);
    expect([...before.keys()]).toEqual(expect.arrayContaining(names));
    expect([...before.keys()]).not.toContain(`${DIST}/chat/screen.js`);
    // `ui` weighs a few hundred bytes. With a cap below that it stays out of the way of `other`, which needs `words` and `base` alone.
    await join(metafile, { mostExtra: 100, staysAlone: () => false });
    const after = loadsOfOthers(metafile.outputs, moments);
    for (const name of names) expect(after.get(name) - before.get(name)).toBeLessThanOrEqual(100);

    rmSync(path.join(root, "out"), { recursive: true });
    const wide = await bundled();
    await join(wide, everything);
    expect(
      loadsOfOthers(wide.outputs, moments).get(names[0]) - before.get(names[0]),
    ).toBeGreaterThan(100);
  });

  it("stop the bundle when another start point got more than the cap after all", async () => {
    const metafile = await bundled();
    const groups = groupsOf(metafile.outputs, { moments, ...everything });
    await expect(
      joinFirstParts({ esbuild, metafile, repoRoot: root, groups, moments, mostExtra: 100 }),
    ).rejects.toThrow(/would load \d+ bytes more for the first screen/);
  });

  it("stay alone when they do something as they load and others need them", () => {
    const does = (text) => doesSomething(text, ts);
    expect(
      does(
        'import { a } from "./a.mjs"; var b = a(); class C {} function d() {} export { b, C, d };',
      ),
    ).toBe(false);
    expect(does('import { a } from "./a.mjs"; a(); export {};')).toBe(true);
    expect(does("if (process.stdin.isTTY) hold();")).toBe(true);
  });

  it("leave a record that names every file and what it needs", async () => {
    const metafile = await bundled();
    const held = Object.values(metafile.outputs)
      .flatMap(({ inputs }) => Object.keys(inputs))
      .sort();
    await join(metafile);
    const { outputs } = metafile;
    expect(
      Object.values(outputs)
        .flatMap(({ inputs }) => Object.keys(inputs))
        .sort(),
    ).toEqual(held);
    expect(
      Object.keys(outputs)
        .filter((file) => file.includes("/chunks/"))
        .map((file) => path.basename(file))
        .sort(),
    ).toEqual(parts());
    for (const { imports } of Object.values(outputs))
      for (const made of imports)
        if (made.external !== true) expect(outputs).toHaveProperty([made.path]);
    // What is loaded later keeps its name, and is found by the module it stands for.
    expect(Object.values(outputs).map(({ entryPoint }) => entryPoint)).toContain(
      `${DIST}/chat/screen.js`,
    );
  });

  it("keep the line that names a module above its code, for the checks of a release", async () => {
    const metafile = await bundled();
    await join(metafile);
    const text = parts()
      .map((name) => readFileSync(path.join(root, "out/chunks", name), "utf8"))
      .join("\n");
    for (const name of ["ui.js", "words.js", "chat/screen.js"])
      expect(
        text.split(`\n// ${DIST}/${name}\n`).length +
          Number(text.startsWith(`// ${DIST}/${name}\n`)),
      ).toBe(2);
    expect(text).not.toContain("omega-part-of");
    expect(text).not.toContain("out/chunks/");
  });

  it("are the same bytes each time", async () => {
    await join(await bundled());
    const first = parts();
    rmSync(path.join(root, "out"), { recursive: true });
    await join(await bundled());
    expect(parts()).toEqual(first);
  });

  it("are not joined when a file would then wait for itself", async () => {
    const metafile = await bundled();
    const of = (name) =>
      Object.entries(metafile.outputs).find(([, { inputs }]) =>
        Object.hasOwn(inputs, `${DIST}/${name}`),
      )[0];
    // `screen` needs `ui`, and that needs `base`: the first and the last cannot be one file.
    await expect(
      joinFirstParts({
        esbuild,
        metafile,
        repoRoot: root,
        groups: [[of("base.js"), of("chat/screen.js")]],
      }),
    ).rejects.toThrow(/needs a file that needs it/);
  });

  it("say which start point the bundle does not have", async () => {
    const { outputs } = await bundled();
    expect(() => groupsOf(outputs, { moments: [["index"], ["gone"]] })).toThrow(
      /no part for packages\/cli\/dist\/gone\.js/,
    );
  });
});

it("an import is taken from the new file, by the name it has there", () => {
  const joined = new Map([["chunk-A.mjs", { to: "first-1.mjs", before: "p3_" }]]);
  const written =
    'import {\n  a,\n  b as c\n} from "./chunk-A.mjs";\nimport "./chunk-A.mjs";\nimport {\n  d\n} from "./chunk-B.mjs";\n';
  expect(fromJoined(written, joined)).toBe(
    'import {\n  p3_a as a,\n  p3_b as c\n} from "./first-1.mjs";\nimport "./first-1.mjs";\nimport {\n  d\n} from "./chunk-B.mjs";\n',
  );
  expect(fromJoined('import {\n  a\n} from "./chunks/chunk-A.mjs";', joined)).toBe(
    'import {\n  p3_a as a\n} from "./chunks/first-1.mjs";',
  );
});
