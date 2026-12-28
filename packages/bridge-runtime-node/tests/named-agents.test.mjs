// The agents that package.json names (`omega.agents`): each adapter's, one module and one export for each, and nothing else of the project runs. A
// mistake in the list is said with what to write.
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { loadFailure } from "../src/load-failure.mjs";
import { project, requireRegistry } from "./helpers.mjs";

const native = "@bridge-fixture/native";
const source = (name, more = "") =>
  `import { writeFileSync } from "node:fs";\nimport { NativeAgent } from "${native}";\nwriteFileSync(new URL("./${name}.ran", import.meta.url), "");\nexport const agent = new NativeAgent(), other = new NativeAgent(), number = 7;\n${more}`;
const row = (more = {}) => ({
  framework: "synthetic-native",
  module: "./src/clerk.mjs",
  export: "agent",
  ...more,
});
async function open(t, agents, files = {}) {
  const { discover } = await requireRegistry();
  const root = realpathSync(
    await project(t, { "src/clerk.mjs": source("clerk"), "bot.mjs": source("bot"), ...files }),
  );
  const { writeFile } = await import("node:fs/promises");
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ type: "module", omega: { agents } }),
  );
  const adapter = {
    ...(await import("../fixtures/registry-contract/adapter.mjs")),
    ANY_PROVIDER: true,
  };
  return { root, opened: discover(root, [adapter]) };
}
async function refused(t, agents) {
  const { root, opened } = await open(t, agents);
  const error = await opened.then(
    () => assert.fail("the list must be refused"),
    (reason) => reason,
  );
  assert.equal(error.message, "Invalid adapter contract");
  const { code, message, hint } = loadFailure(error, root).loadError;
  assert.equal(code, "discovery_failed");
  return [message, hint];
}

test("an adapter without a selection of its own opens the export that is named, and no other file runs", async (t) => {
  const { root, opened } = await open(t, [row(), row({ export: "other" })]);
  const catalog = await opened;
  assert.deepEqual([...catalog.keys()], ["src.clerk.agent", "src.clerk.other"]);
  assert.equal(catalog.get("src.clerk.agent").entry.anyProvider, true);
  assert.deepEqual(
    ["src/clerk.ran", "bot.ran"].map((file) => existsSync(path.join(root, file))),
    [true, false],
  );
});

test("an export of a CommonJS module", async (t) => {
  const { opened } = await open(t, [row({ module: "./common.cjs", export: "desk" })], {
    "common.cjs": `const made = {};\nmodule.exports = made;\nmade["de" + "sk"] = new (require("./made.cjs").NativeAgent)();\n`,
    "made.cjs": `module.exports = require("node:module").createRequire(__filename)("${native}");\n`,
  });
  assert.deepEqual([...(await opened).keys()], ["common.desk"]);
});

test("a mistake in the list is named, with what to write", async (t) => {
  const each =
    'Each agent there has "framework", "module" and "export", for example { "framework": "vercel-ai", "module": "./src/agent.js", "export": "agent" }.';
  const file =
    "Write the path from the folder of package.json, for example ./src/agent.ts, to a .js, .mjs, .cjs, .ts, .mts or .cts file.";
  const list = '"omega.agents" in package.json';
  assert.deepEqual(await refused(t, "agent"), [`${list} is not a list.`, each]);
  for (const wrong of ["agent", {}, { ...row(), id: "x" }, row({ export: "" }), row({ module: 7 })])
    assert.deepEqual(await refused(t, [wrong]), [`${list} has an entry that is no agent.`, each]);
  assert.deepEqual(await refused(t, [row({ framework: "ai" })]), [
    `${list} names a framework that Omega does not run from JavaScript: ai.`,
    "Write one of these: synthetic-native.",
  ]);
  assert.deepEqual(await refused(t, [row({ framework: "hunter 2" })]), [
    `${list} names a framework that Omega does not run from JavaScript.`,
    "Write one of these: synthetic-native.",
  ]);
  for (const module of [
    "./src/gone.mjs",
    "src/clerk.mjs",
    "../clerk.mjs",
    "./src/../src/clerk.mjs",
    "./src",
    "./package.json",
  ])
    assert.deepEqual(await refused(t, [row({ module })]), [
      `${list} names ${module}, which is no file of this project.`,
      file,
    ]);
  assert.deepEqual(await refused(t, [row({ export: "clerk" })]), [
    "`clerk` in src/clerk.mjs, which " + list + " names, does not exist.",
    "Write the name of an export of that file.",
  ]);
  assert.deepEqual(await refused(t, [row({ export: "number" })]), [
    "`number` in src/clerk.mjs, which " + list + ` names, is not an agent of ${native}.`,
    "Write the name of an export that is one.",
  ]);
});

test("an empty list says that there is none", async (t) => {
  const { root, opened } = await open(t, []);
  assert.equal((await opened).size, 0);
  assert.equal(existsSync(path.join(root, "bot.ran")), false);
});
