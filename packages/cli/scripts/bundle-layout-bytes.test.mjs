import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { layoutBytesFromText } from "./bundle-layout-bytes.mjs";

const fromInk = createRequire(createRequire(import.meta.url).resolve("ink"));
const file = path.join(
  path.dirname(fromInk.resolve("yoga-layout")),
  "..",
  "binaries",
  "yoga-wasm-base64-esm.js",
);
/** Loads the engine and lays out one box. Prints how often it asked `fetch`, and the width. */
const PROBE = `
const own = globalThis.fetch;
let asks = 0;
globalThis.fetch = (...what) => { asks += 1; return own(...what); };
const engine = await (await import("./engine.mjs")).default();
const node = engine.Node.createDefault();
node.setWidth(120);
node.calculateLayout(undefined, undefined, 1);
process.stdout.write(JSON.stringify({ asks, width: node.getComputedWidth() }));
`;
let folder;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "omega-layout-bytes-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function layout(source) {
  writeFileSync(path.join(folder, "engine.mjs"), source);
  writeFileSync(path.join(folder, "probe.mjs"), PROBE);
  const run = spawnSync(process.execPath, [path.join(folder, "probe.mjs")], { encoding: "utf8" });
  return JSON.parse(run.stdout || JSON.stringify({ failed: run.stderr }));
}

describe("the bytes of the layout engine", () => {
  it("come out of its own text, without the network code of Node", () => {
    expect(layout(layoutBytesFromText(readFileSync(file, "utf8")))).toEqual({
      asks: 0,
      width: 120,
    });
  });
  it("control: as published it asks fetch", () => {
    expect(layout(readFileSync(file, "utf8"))).toEqual({ asks: 1, width: 120 });
  });
  it("fails when the engine loads them in another way", () => {
    expect(() => layoutBytesFromText("export default 1;")).toThrow(/review bundle-layout-bytes/);
  });
});
