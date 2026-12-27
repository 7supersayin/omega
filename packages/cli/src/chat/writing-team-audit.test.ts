import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  auditWrittenFiles,
  extractExports,
  extractImports,
  scanModuleSource,
} from "./writing-team-audit.js";

let folder = "";

beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-writers-audit-")));
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function put(rel: string, content: string): string {
  const full = path.join(folder, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return rel;
}

describe("writing-team static integration audit", () => {
  it("reports zero issues for a cleanly wired multi-module ES WebGL/browser app", () => {
    const files = [
      put(
        "index.html",
        '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head>' +
          '<body><canvas id="c"></canvas><script type="module" src="main.js"></script></body></html>',
      ),
      put("style.css", "body { margin: 0; background: #000; }\n"),
      put(
        "physics.js",
        "export class PhysicsWorld { step(dt) { return dt; } }\n" +
          "export const GRAVITY = 9.81, AIR_DRAG = 0.02;\n" +
          "export function createBody(x, y) { return { x, y }; }\n",
      ),
      put(
        "renderer.js",
        "export default class Renderer { render(scene) { return scene; } }\n" +
          "export const { width, height } = { width: 1280, height: 720 };\n",
      ),
      put(
        "main.js",
        'import { PhysicsWorld, GRAVITY, createBody } from "./physics.js";\n' +
          'import Renderer, { width } from "./renderer.js";\n' +
          "const world = new PhysicsWorld();\n" +
          "const body = createBody(0, GRAVITY);\n" +
          "new Renderer().render({ world, body, width });\n",
      ),
    ];

    expect(auditWrittenFiles(folder, files)).toEqual([]);
  });

  it("catches missing relative imports, mismatched named exports, and missing default exports", () => {
    const files = [
      put("physics.js", "export function stepPhysics(dt) { return dt; }\nexport class Body {}\n"),
      put(
        "vehicles.js",
        'import { stepBody } from "./physics.js";\n' +
          'import DefaultPhys from "./physics.js";\n' +
          'import { missing } from "./nonexistent.js";\n' +
          "export function update() { return [stepBody, DefaultPhys, missing]; }\n",
      ),
    ];

    const issues = auditWrittenFiles(folder, files);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "missing-export",
          file: "vehicles.js",
          detail: expect.stringContaining("imports 'stepBody' from './physics.js'"),
        }),
        expect.objectContaining({
          kind: "missing-export",
          file: "vehicles.js",
          detail: expect.stringContaining("imports default export from './physics.js'"),
        }),
        expect.objectContaining({
          kind: "missing-import",
          file: "vehicles.js",
          detail: expect.stringContaining("'./nonexistent.js'"),
        }),
      ]),
    );
  });

  it("catches unresolved bare specifiers unless declared by package.json, importmap, or Node builtins", () => {
    const renderer = put(
      "renderer.js",
      'import * as THREE from "three";\n' +
        'import path from "node:path";\n' +
        "export function init() { return [THREE, path]; }\n",
    );

    expect(auditWrittenFiles(folder, [renderer])).toEqual([
      expect.objectContaining({
        kind: "bare-specifier",
        file: "renderer.js",
        detail: expect.stringContaining("'three'"),
      }),
    ]);

    // Adding an HTML importmap resolves the bare specifier cleanly
    const html = put(
      "index.html",
      '<!doctype html><script type="importmap">{"imports":{"three":"./vendor/three.module.js"}}</script>' +
        '<script type="module" src="renderer.js"></script>',
    );
    expect(auditWrittenFiles(folder, [renderer, html])).toEqual([]);

    // Or declaring in package.json resolves it even without an importmap
    rmSync(path.join(folder, "index.html"));
    put("package.json", JSON.stringify({ dependencies: { three: "^0.170.0" } }));
    expect(auditWrittenFiles(folder, [renderer])).toEqual([]);
  });

  it("flags classic <script src> loading an ES module, missing HTML assets, and unwired legacy index.html", () => {
    put(
      "index.html",
      '<!doctype html><link rel="stylesheet" href="missing.css"><script src="game.js"></script>',
    );
    put("game.js", "console.log('legacy 2d game');\n");
    const arrived = [
      put("physics.js", "export const step = (dt) => dt;\n"),
      put(
        "vehicles.js",
        'import { step } from "./physics.js";\nexport const drive = () => step(1);\n',
      ),
    ];

    const issues = auditWrittenFiles(folder, arrived);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "missing-asset",
          file: "index.html",
          detail: expect.stringContaining("missing.css"),
        }),
        expect.objectContaining({
          kind: "unwired-entry",
          file: "index.html",
          detail: expect.stringContaining("does not import any of the 2 newly written modules"),
        }),
      ]),
    );

    // Classic <script src="game.js"> when game.js becomes an ES module triggers html-script-mismatch
    put("style.css", "body{}\n");
    put(
      "index.html",
      '<!doctype html><link rel="stylesheet" href="style.css"><script src="game.js"></script>',
    );
    put("game.js", 'import { drive } from "./vehicles.js";\ndrive();\n');
    expect(auditWrittenFiles(folder, ["game.js", ...arrived])).toEqual([
      expect.objectContaining({
        kind: "html-script-mismatch",
        file: "index.html",
        detail: expect.stringContaining('type="module"'),
      }),
    ]);
  });

  it("catches empty files and delimiter/comment balance errors without false positives on strings, regexes, or templates", () => {
    const empty = put("empty.js", "   \n");
    const broken = put("broken.js", "export function a() {\n  return [1, 2;\n}\n");
    const tricky = put(
      "tricky.js",
      "export const fakeImport = \"import { ghost } from './ghost.js'\";\n" +
        "// import { commented } from './nope.js';\n" +
        "export const pattern = /[{}()\\[\\]]\\/test/gu;\n" +
        "export const tmpl = (x) => `val=$" +
        "{({ a: x.length }).a}`;\n" +
        "export const ratio = 10 / 2 / 5;\n",
    );

    const issues = auditWrittenFiles(folder, [empty, broken, tricky]);
    expect(issues).toEqual([
      expect.objectContaining({ kind: "empty-file", file: "empty.js" }),
      expect.objectContaining({ kind: "syntax-balance", file: "broken.js" }),
    ]);
    expect(issues.some((one) => one.file === "tricky.js")).toBe(false);
  });

  it("handles TypeScript ESM .js->.ts resolution, type-only imports, star re-exports, and CommonJS without false positives", () => {
    const files = [
      put("types.ts", "export interface Vec3 { x: number; y: number; z: number; }\n"),
      put("math.ts", "export function dot(a: number, b: number): number { return a * b; }\n"),
      put("barrel.ts", 'export * from "./math.js";\n'),
      put("legacy.cjs", "module.exports = { run() { return 1; } };\n"),
      put(
        "app.ts",
        'import type { Vec3 } from "./types.js";\n' +
          'import { dot } from "./barrel.js";\n' +
          'import { run } from "./legacy.cjs";\n' +
          "export const v: Vec3 = { x: dot(1, 2), y: run(), z: 0 };\n",
      ),
    ];

    expect(auditWrittenFiles(folder, files)).toEqual([]);
  });

  it("extracts aliased exports and multi-line imports accurately", () => {
    const scanned = scanModuleSource(
      "const internal = 1;\nexport { internal as pub, internal as default };\n",
    );
    const ex = extractExports(scanned.masked);
    expect(ex.hasDefault).toBe(true);
    expect(ex.names.has("pub")).toBe(true);

    const impScan = scanModuleSource(
      'import Def, {\n  foo as bar,\n  type Ignored,\n  baz,\n} from "./mod.js";\n',
    );
    expect(extractImports(impScan.masked, impScan.strings)).toEqual([
      {
        specifier: "./mod.js",
        defaultImport: true,
        namedImports: ["foo", "baz"],
        isTypeOnly: false,
      },
    ]);
  });
});
