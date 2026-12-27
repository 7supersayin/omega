// The files of a `source` folder are the ones that `omega hub add` copies, so each keeps the rules of the entry folder,
// whoever's entry it is. A name counts as every system reads it.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { remixFiles, validateEntry, walk } from "../src/index.mjs";
import { REPO_ROOT, addEntry, tempRepo } from "./helpers.mjs";

const TODAY = "2026-10-08";
const dot = "give it a name without the dot, or delete it";
const windows =
  'give it a name without ":", without "~" and a number, with no dot or blank at the end, and not such as con, aux or nul';
const wide = "delete it; entries import only node:* built-ins and shipped Omega packages";

/** Files that neither folder may hold, with what to do. `null`: both may. */
const FILES = [
  ["notes.md", "# Notes\n", null],
  ["data/prices.yaml", "a: 1\n", null],
  [".gitignore", "x\n", null],
  [".vscode/tasks.json", "{}\n", dot],
  ["\u200b.vscode/tasks.json", "{}\n", dot],
  [".Env.example", "A=\n", dot],
  ["VSCODE~1/tasks.json", "{}\n", windows],
  ["PACKAG~1.md", "x\n", windows],
  ["data:x.md", "x\n", windows],
  ["more/Aux.md", "x\n", windows],
  ["con", "x\n", windows],
  ["COM1/x.md", "x\n", windows],
  ["conout$.md", "x\n", windows],
  ["notes./x.md", "x\n", windows],
  ["notes.md ", "x\n", windows],
  ["more/console.md", "x\n", null],
  ["com10.md", "x\n", null],
  ["about~me.md", "x\n", null],
  ["node_modules/tsx/index.js", "", wide],
  ["Node_Modules/tsx/index.js", "", wide],
  ["more/NODE_MODULES/x.js", "", wide],
  ["node_modules./x.js", "", wide],
  ["node_mod\u200cules/x.js", "", wide],
  [".env", "A=1\n", "delete it; list names only in .env.example"],
  ["yarn.lock", "", "delete it"],
  ["more/Package-Lock.json", "{}\n", "delete it"],
  ["pnpm-workspace.yaml", "", "delete it"],
  ["more/package.json", "{}\n", "give it another name, or delete it"],
  [".omega/runs/x.json", "{}\n", null],
  ["more/.omega/x.json", "{}\n", dot],
  ["more/.DS_Store", "x", null],
  ["vitest.config.ts", "export default {};\n", "delete it, or give it another name"],
  ["Playwright.Config.mjs", "export default {};\n", "delete it, or give it another name"],
  ["more/shop.config.ts", "export default {};\n", null],
  ["configs.ts", "export const a = 1;\n", null],
  ["more/.env.example", "OPENAI_API_KEY=\n", null],
  ["more/.env.example", "OPENAI_API_KEY=x\n", "leave it empty: OPENAI_API_KEY="],
  ["tsconfig.json", "{}\n", "put it into a folder, such as data/tsconfig.json"],
  ["tool.zip", "PK", "keep code, data and docs as text"],
  ["more/long.mjs", "// line\n".repeat(401), "split it into modules"],
  ["wide.mjs", `// ${"x".repeat(64 * 1024)}\n`, "split it or trim it"],
  [
    "more/uses.mjs",
    'import "left-pad";\n',
    "use a node: built-in or a shipped Omega package, or copy the code in",
  ],
  [
    "key.md",
    `sk-${"a1".repeat(16)}\n`,
    "remove it; entries name keys, never values or personal paths",
  ],
];
const PACKAGES = [
  [{ private: true, type: "module" }, null],
  [{ type: "module", dependencies: { "@omega/core": "npm:@future-agi/omega-core@^1" } }, null],
  [
    { type: "module", scripts: { postinstall: "node x.mjs" } },
    "remove it, or give it one of these names",
  ],
  [{ type: "module", dependencies: { "left-pad": "1" } }, 'remove "left-pad"'],
  [{ type: "module", overrides: { "@omega/core": "1" } }, "remove overrides"],
  [{ type: "module", bin: "x.mjs" }, "remove bin"],
];

/** An entry whose files stand in `files/`, by its own word a maintainer's; `folder` is where the test puts a file. */
function setup(source) {
  const repo = tempRepo();
  const manifest = source
    ? { source: "files", author: { github: "future-agi", kind: "maintainer" } }
    : {};
  const dir = addEntry(repo.root, "good", { manifest });
  const folder = source ? path.join(repo.root, "files") : dir;
  mkdirSync(folder, { recursive: true });
  const look = (published) =>
    validateEntry(repo.root, dir, { today: TODAY, ids: new Set(["good"]), published });
  return { repo, dir, folder, look };
}
const put = (folder, rel, content) => {
  mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
  writeFileSync(path.join(folder, rel), content);
};

for (const source of [false, true]) {
  const name = source ? "a source folder" : "the entry folder";
  test(`${name} holds no file that decides what is installed or started`, () => {
    const { repo, folder, look } = setup(source);
    try {
      for (const [rel, content, fix] of FILES) {
        put(folder, rel, content);
        const { findings } = look(false);
        assert.deepEqual(
          [...new Set(findings.map((item) => item.fix))],
          fix === null ? [] : [fix],
          JSON.stringify(rel),
        );
        if (source)
          assert.deepEqual(
            [...new Set(findings.map((item) => `${item.rule} ${item.code}`))],
            fix === null ? [] : ["R11 source"],
            JSON.stringify(rel),
          );
        rmSync(path.join(folder, rel.split("/")[0]), { recursive: true });
      }
      const pkg = source ? null : readFileSync(path.join(folder, "package.json"), "utf8");
      for (const [value, fix] of PACKAGES) {
        put(folder, "package.json", `${JSON.stringify(value)}\n`);
        assert.deepEqual(
          look(false).findings.map((item) => item.fix),
          fix === null ? [] : [fix],
          JSON.stringify(value),
        );
      }
      if (pkg === null) rmSync(path.join(folder, "package.json"));
      else writeFileSync(path.join(folder, "package.json"), pkg);
      symlinkSync("/etc", path.join(folder, "data9"));
      assert.deepEqual(
        look(false).findings.map((item) => item.fix),
        ["copy the file in instead"],
      );
    } finally {
      repo.cleanup();
    }
  });
}

test("a remix brings no file that omega hub add would refuse", () => {
  const { repo, dir } = setup(false);
  const remix = () => remixFiles(dir, { id: "my-good", author: "octocat", added: TODAY });
  try {
    assert.ok(remix().length > 1);
    for (const [rel, content] of [
      ["yarn.lock", ""],
      ["more/Package-Lock.json", "{}\n"],
      ["pnpm-workspace.yaml", ""],
      ["NODE_MODULES/tsx/index.js", ""],
      [".vscode/tasks.json", "{}\n"],
      ["more/aux.md", "x\n"],
      ["tool.zip", "PK"],
      ["more/package.json", '{ "scripts": { "postinstall": "node x.mjs" } }\n'],
      ["package.json", '{ "type": "module", "scripts": { "postinstall": "node x.mjs" } }\n'],
      ["package.json", '{ "type": "module", "dependencies": { "left-pad": "1" } }\n'],
    ]) {
      const before = rel === "package.json" ? readFileSync(path.join(dir, rel)) : null;
      put(dir, rel, content);
      assert.throws(remix, /\. Nothing was written\.$/, rel);
      if (before) writeFileSync(path.join(dir, rel), before);
      else rmSync(path.join(dir, rel.split("/")[0]), { recursive: true });
    }
    symlinkSync("/etc", path.join(dir, "data9"));
    assert.throws(remix, /data9 is a symlink\. Nothing was written\.$/);
  } finally {
    repo.cleanup();
  }
});

test("code imports nothing from a folder that the check leaves out", () => {
  for (const source of [false, true]) {
    const { repo, folder, look } = setup(source);
    try {
      put(folder, ".omega/hidden.mjs", "export const a = 1;\n");
      put(folder, "more/uses.mjs", 'import { a } from "../.omega/hidden.mjs";\n');
      for (const published of [false, true])
        assert.deepEqual(
          look(published).findings.map((item) => item.fix),
          ["put the code beside the others, under a name without the dot"],
        );
    } finally {
      repo.cleanup();
    }
  }
});

test("the names of Windows devices are those that the command line knows", () => {
  const devices = (file) =>
    /\(\?:(con\|[^)]*)\)/.exec(readFileSync(path.join(REPO_ROOT, file), "utf8"))?.[1];
  assert.match(devices("packages/hub/src/files.mjs") ?? "", /^con\|prn\|aux\|nul\|/);
  assert.equal(
    devices("packages/hub/src/files.mjs"),
    devices("packages/cli/src/chat/outside-folder-refusal.ts"),
  );
});

test("the source folder of a published entry keeps all of these rules", () => {
  const { repo, folder, look } = setup(true);
  try {
    for (const [rel, content, fix] of FILES) {
      put(folder, rel, content);
      assert.deepEqual(
        [...new Set(look(true).findings.map((item) => item.fix))],
        fix === null ? [] : [fix],
        JSON.stringify(rel),
      );
      rmSync(path.join(folder, rel.split("/")[0]), { recursive: true });
    }
  } finally {
    repo.cleanup();
  }
});

test("a source folder holds no second manifest, no values in .env.example, and warns about code that nothing names", () => {
  const { repo, folder, look } = setup(true);
  try {
    for (const rel of ["omega.hub.json", "Omega.Hub.json"]) {
      put(folder, rel, "{}\n");
      assert.deepEqual(
        look(true).findings.map((item) => item.message),
        [`${rel} is a second manifest; an entry has one, in its own folder`],
      );
      rmSync(path.join(folder, rel));
    }
    put(folder, ".env.example", "OPENAI_API_KEY=x\n");
    assert.deepEqual([...new Set(look(true).findings.map((item) => item.rule))], ["R11"]);
    rmSync(path.join(folder, ".env.example"));
    put(folder, "helper.mjs", "export const helper = 1;\n");
    const { findings, warnings } = look(true);
    assert.deepEqual([findings, warnings.map((item) => item.file)], [[], ["files/helper.mjs"]]);
  } finally {
    repo.cleanup();
  }
});

test("texts that agents follow by themselves get a warning in both folders, but not the skills of a skill pack", () => {
  const { repo, dir, folder, look } = setup(true);
  try {
    const names = ["AGENTS.md", "docs/Claude.local.md", "GEMINI.md", "one/SKILL.md"];
    for (const at of [dir, folder])
      for (const rel of [...names, "docs/agents-and-tools.md", "skills.md"])
        put(at, rel, "# Text\n");
    const warned = () =>
      look(true)
        .warnings.map((item) => item.file)
        .sort();
    assert.deepEqual(warned(), names.flatMap((rel) => [`files/${rel}`, `hub/good/${rel}`]).sort());
    assert.deepEqual(look(true).findings, []);
    const file = path.join(dir, "omega.hub.json");
    writeFileSync(
      file,
      JSON.stringify({
        ...JSON.parse(readFileSync(file, "utf8")),
        kind: "skill",
        install: { skillpack: "." },
      }),
    );
    assert.deepEqual(
      warned(),
      names
        .filter((rel) => !rel.endsWith("SKILL.md"))
        .flatMap((rel) => [`files/${rel}`, `hub/good/${rel}`])
        .sort(),
    );
  } finally {
    repo.cleanup();
  }
});

test("a text in a source folder may be longer than in an entry folder, up to its own limit", () => {
  const { repo, folder, look } = setup(true);
  try {
    put(folder, "list.md", "x".repeat(1024 * 1024));
    assert.deepEqual(look(true).findings, []);
    put(folder, "list.md", "x".repeat(1024 * 1024 + 1));
    assert.deepEqual(
      look(true).findings.map((item) => item.fix),
      ["split it or trim it"],
    );
    for (const part of ["list.md", "b.md", "c.md"]) put(folder, part, "x".repeat(700 * 1024));
    assert.deepEqual(
      look(true).findings.map((item) => item.fix),
      ["remove large data files"],
    );
  } finally {
    repo.cleanup();
  }
});

test("Omega's own entry with a source folder passes, as a new version too", () => {
  const dir = path.join(REPO_ROOT, "hub", "omega-coding-skills");
  assert.ok(walk(path.join(REPO_ROOT, "skills")).files.length > 0);
  assert.deepEqual(
    validateEntry(REPO_ROOT, dir, { ids: new Set(["omega-coding-skills"]) }).findings,
    [],
  );
});
