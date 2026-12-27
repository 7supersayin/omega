import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditWrittenFiles } from "./writing-team-audit.js";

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
      put("physics.js", "export class PhysicsWorld { step(dt) { return dt; } }\n"),
      put("renderer.js", "export default class Renderer { render(scene) { return scene; } }\n"),
      put(
        "main.js",
        'import { PhysicsWorld } from "./physics.js";\n' +
          'import Renderer from "./renderer.js";\n' +
          "new Renderer().render(new PhysicsWorld());\n",
      ),
    ];

    expect(auditWrittenFiles(folder, files)).toEqual([]);
  });

  it("catches missing relative imports (single- and multi-line) and empty files", () => {
    const files = [
      put("empty.js", "   \n"),
      put(
        "vehicles.js",
        'import {\n  drive,\n} from "./missing-drive.js";\n' +
          'import { missing } from "./nonexistent.js";\n' +
          "export const run = () => [drive, missing];\n",
      ),
    ];

    expect(auditWrittenFiles(folder, files)).toEqual([
      expect.objectContaining({ kind: "empty-file", file: "empty.js" }),
      expect.objectContaining({
        kind: "missing-import",
        file: "vehicles.js",
        detail: expect.stringContaining("./missing-drive.js"),
      }),
      expect.objectContaining({
        kind: "missing-import",
        file: "vehicles.js",
        detail: expect.stringContaining("./nonexistent.js"),
      }),
    ]);
  });

  it("flags classic <script src> loading an ES module, missing HTML assets, and unwired written index.html", () => {
    put("game.js", "console.log('legacy 2d game');\n");
    const arrived = [
      put(
        "index.html",
        '<!doctype html><link rel="stylesheet" href="missing.css"><script src="game.js"></script>',
      ),
      put("physics.js", "export const step = (dt) => dt;\n"),
      put(
        "vehicles.js",
        'import { step } from "./physics.js";\nexport const drive = () => step(1);\n',
      ),
    ];

    expect(auditWrittenFiles(folder, arrived)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "missing-asset",
          file: "index.html",
          detail: expect.stringContaining("missing.css"),
        }),
        expect.objectContaining({
          kind: "unwired-entry",
          file: "index.html",
          detail: expect.stringContaining("does not reach the 2 written modules"),
        }),
      ]),
    );

    put("style.css", "body{}\n");
    const html = put(
      "index.html",
      '<!doctype html><link rel="stylesheet" href="style.css"><script src="game.js"></script>',
    );
    const game = put("game.js", 'import { drive } from "./vehicles.js";\ndrive();\n');
    expect(auditWrittenFiles(folder, [html, game, "physics.js", "vehicles.js"])).toEqual([
      expect.objectContaining({
        kind: "html-script-mismatch",
        file: "index.html",
        detail: expect.stringContaining('type="module"'),
      }),
    ]);
  });

  it("finishes malformed syntax like `export const { a ) = x;` in <5ms with zero hang", () => {
    const file = put("malformed.js", "export const { a ) = x;\nexport const [ b } = y;\n");
    // Warm up JIT/fs once on an empty list, then time the malformed-syntax audit.
    auditWrittenFiles(folder, []);
    const started = performance.now();
    const issues = auditWrittenFiles(folder, [file]);
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(5);
    expect(issues).toEqual([]);
  });

  it("produces zero false alarms on JSX apostrophes, @/ aliases, dotted stems like ./user.service, and 60k-line templates", () => {
    put("src/user.service.ts", "export function loadUser() { return 1; }\n");
    const tsx = put(
      "src/App.tsx",
      'import { Button } from "@/components/Button";\n' +
        'import { loadUser } from "./user.service";\n' +
        'import { helper } from "./helper.js";\n' +
        "/*\nimport { commented } from './does-not-exist.js';\n*/\n" +
        "export function App() {\n" +
        "  return <p>Don't stop {loadUser()} {helper()} <Button /></p>;\n" +
        "}\n",
    );
    const helper = put("src/helper.ts", "export const helper = () => 'ok';\n");
    // 60k-line template exceeds the 256 KiB cap (skipped safely in O(1)); 6k-line template stays under cap and scans in O(n).
    const huge60k = put(
      "src/huge60k.js",
      `${"const line = `template text`;\n".repeat(60_000)}export const ok = 1;\n`,
    );
    const medium6k = put(
      "src/medium6k.js",
      `${"const line = `template text`;\n".repeat(6_000)}export const ok = 1;\n`,
    );

    const started = performance.now();
    expect(auditWrittenFiles(folder, [tsx, helper, huge60k, medium6k])).toEqual([]);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it("never reads pre-existing non-written files off disk (only files in arrivedFiles)", () => {
    // Pre-existing index.html has a broken asset ref, but this swarm did not write index.html.
    put("index.html", '<!doctype html><script src="does-not-exist.js"></script>');
    const mod = put("physics.js", "export const step = (dt) => dt;\n");
    expect(auditWrittenFiles(folder, [mod])).toEqual([]);
  });
});
