import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  it("scans inline <script type=\"module\"> bodies for missing local imports and entry wiring", () => {
    const physics = put("physics.js", "export const step = (dt) => dt;\n");
    const main = put("main.js", 'import { step } from "./physics.js";\nexport const go = () => step(1);\n');
    const htmlGood = put(
      "index.html",
      '<!doctype html><html><body>\n' +
        '  <script type="module">\n' +
        '    import { go } from "./main.js";\n' +
        '    go();\n' +
        '  </script>\n' +
        '</body></html>\n',
    );
    expect(auditWrittenFiles(folder, [htmlGood, main, physics])).toEqual([]);

    const htmlBroken = put(
      "index.html",
      '<!doctype html><html><body>\n' +
        '  <script type="module">\n' +
        '    import { go } from "./main.js";\n' +
        '    import { missing } from "./not-there.js";\n' +
        '    go(missing);\n' +
        '  </script>\n' +
        '</body></html>\n',
    );
    expect(auditWrittenFiles(folder, [htmlBroken, main, physics])).toEqual([
      expect.objectContaining({
        kind: "missing-import",
        file: "index.html",
        detail: expect.stringContaining("./not-there.js"),
      }),
    ]);
  });

  it("catches indented, minified, and re-export statements while surviving regex literals with /* or backticks", () => {
    put("present.js", "export const ok = 1;\n");
    const file = put(
      "bundle.js",
      '  import { ok } from "./present.js";\n' +
        '  export { ok } from "./present.js";\n' +
        "import{a}from'./missing-minified.js';export*from'./missing-star.js';\n" +
        'const r1 = /[/*]/;\n' +
        'const r2 = /`/;\n' +
        '  import { afterRegex } from "./missing-after-regex.js";\n' +
        'export { ok, a, r1, r2, afterRegex };\n',
    );
    const html = put("index.html", '<!doctype html><script src="bundle.js"></script>');

    expect(auditWrittenFiles(folder, [html, file, "present.js"])).toEqual([
      expect.objectContaining({
        kind: "missing-import",
        file: "bundle.js",
        detail: expect.stringContaining("./missing-minified.js"),
      }),
      expect.objectContaining({
        kind: "missing-import",
        file: "bundle.js",
        detail: expect.stringContaining("./missing-star.js"),
      }),
      expect.objectContaining({
        kind: "missing-import",
        file: "bundle.js",
        detail: expect.stringContaining("./missing-after-regex.js"),
      }),
      expect.objectContaining({
        kind: "html-script-mismatch",
        file: "index.html",
        detail: expect.stringContaining('type="module"'),
      }),
    ]);
  });

  it("handles <base href>, URL-encoded filenames, SvelteKit ./$types, and .jsx->.tsx mappings", () => {
    const css = put("sub/style.css", "body{}\n");
    const spaced = put("sub/my app.js", "export const boot = () => 1;\n");
    const html = put(
      "index.html",
      '<!doctype html><head><base href="/sub/"><link rel="stylesheet" href="style.css"></head>' +
        '<body><script type="module" src="my%20app.js"></script></body>',
    );
    const card = put("src/Card.tsx", "export const Card = () => null;\n");
    const page = put(
      "src/page.tsx",
      'import type { PageLoad } from "./$types";\n' +
        'import { Card } from "./Card.jsx";\n' +
        'export const load: PageLoad = () => Card;\n',
    );
    expect(auditWrittenFiles(folder, [html, css, spaced, card, page])).toEqual([]);

    const brokenBase = put(
      "broken.html",
      '<!doctype html><head><base href="/sub/"></head><script type="module" src="missing.js"></script>',
    );
    expect(auditWrittenFiles(folder, [brokenBase])).toEqual([
      expect.objectContaining({
        kind: "missing-asset",
        file: "broken.html",
        detail: expect.stringContaining("missing.js"),
      }),
    ]);
  });

  it("finishes an import line followed by 8,000 spaces in <20ms with zero ReDoS backtracking", () => {
    const file = put(
      "spaces.js",
      `import${" ".repeat(8_000)}x\nexport${" ".repeat(8_000)}y\n`,
    );
    auditWrittenFiles(folder, []);
    const started = performance.now();
    const issues = auditWrittenFiles(folder, [file]);
    expect(performance.now() - started).toBeLessThan(20);
    expect(issues).toEqual([]);
  });

  it("finishes malformed syntax like `export const { a ) = x;` in <5ms with zero hang", () => {
    const file = put("malformed.js", "export const { a ) = x;\nexport const [ b } = y;\n");
    auditWrittenFiles(folder, []);
    const started = performance.now();
    const issues = auditWrittenFiles(folder, [file]);
    expect(performance.now() - started).toBeLessThan(5);
    expect(issues).toEqual([]);
  });

  it("produces zero false alarms on JSX apostrophes, template-string imports, @/ aliases, dotted stems, and 60k-line templates", () => {
    put("src/user.service.ts", "export function loadUser() { return 1; }\n");
    const tsx = put(
      "src/App.tsx",
      'import { Button } from "@/components/Button";\n' +
        'import { loadUser } from "./user.service";\n' +
        'import { helper } from "./helper.js";\n' +
        "/*\nimport { commented } from './does-not-exist.js';\n*/\n" +
        'const sample = `\nimport x from "./template-only-missing.js";\n`;\n' +
        "export function App() {\n" +
        '  return <pre>\n    import y from "./jsx-text-missing.js";\n    Don\'t stop {sample} {loadUser()} {helper()} <Button />\n  </pre>;\n' +
        "}\n",
    );
    const helper = put("src/helper.ts", "export const helper = () => 'ok';\n");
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

  it("handles thousands of unclosed <script> and <script type=\"module\"> tags in linear time without quadratic backtracking", () => {
    const html = put(
      "index.html",
      `${"<script>".repeat(5_000)}${'<script type="module">'.repeat(2_000)}<script src="ok.js">`,
    );
    const ok = put("ok.js", "console.log(1);\n");
    auditWrittenFiles(folder, []);
    const started = performance.now();
    expect(auditWrittenFiles(folder, [html, ok])).toEqual([]);
    expect(performance.now() - started).toBeLessThan(25);
  });

  it("rejects out-of-project symlinks while allowing in-project symlinks and never reading non-written disk files", () => {
    const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-writers-outside-")));
    try {
      const secret = path.join(outside, "secret.js");
      writeFileSync(secret, 'import { x } from "./broken-secret.js";\n', "utf8");
      symlinkSync(secret, path.join(folder, "evil-link.js"));
      const realMod = put("real.js", "export const ok = 1;\n");
      symlinkSync(path.join(folder, realMod), path.join(folder, "local-link.js"));
      // Pre-existing non-written index.html with broken asset must never be read off disk.
      put("index.html", '<!doctype html><script src="does-not-exist.js"></script>');
      // In-project symlink resolves cleanly; out-of-project symlink is rejected as missing.
      const caller = put(
        "caller.js",
        'import { ok } from "./local-link.js";\n' +
          'import { bad } from "./evil-link.js";\n' +
          "export const run = () => [ok, bad];\n",
      );
      expect(auditWrittenFiles(folder, ["evil-link.js", "local-link.js", caller])).toEqual([
        expect.objectContaining({
          kind: "missing-import",
          file: "caller.js",
          detail: expect.stringContaining("./evil-link.js"),
        }),
      ]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
