// packages/cli/scripts/held-name-guard.cjs, the hook both bundle entries import first: a planted
// @omega/* package is refused in both of its modes, and a run without it loads the plant (control).
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "./coordinates.mjs";
import { plantHeldNames } from "./lib/held-name-plants.mjs";
import { run } from "./lib/npm.mjs";

const GUARD = path.join(REPO_ROOT, "packages", "cli", "scripts", "held-name-guard.cjs");

async function withPlants(body) {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-guard-test-"));
  try {
    const marker = path.join(dir, "ran.log");
    await plantHeldNames(path.join(dir, "node_modules"), ["@omega/core", "@omega/bench"], marker);
    // The guard as it ships: beside a CLI manifest that names the published packages.
    await mkdir(path.join(dir, "cli"), { recursive: true });
    await cp(GUARD, path.join(dir, "cli", "held-name-guard.cjs"));
    await writeFile(path.join(dir, "cli", "package.json"), JSON.stringify({ name: "@futureagi/omega", omegaRelease: { schemaVersion: 1, published: { cli: "@futureagi/omega", core: "@futureagi/omega-core" } } }));
    await writeFile(
      path.join(dir, "probe.mjs"),
      [
        'import { createRequire } from "node:module";',
        "const require = createRequire(import.meta.url);",
        'if (process.env.NO_REGISTER_HOOKS) delete require("node:module").registerHooks;',
        'const mode = process.env.GUARD ? require(process.env.GUARD).mode : "none";',
        "const out = { mode, results: [] };",
        'for (const [kind, spec] of [["import", "@omega/core"], ["require", "@omega/core/testing"], ["import", "@omega/bench/x"]]) {',
        '  try { kind === "import" ? await import(spec) : require(spec); out.results.push(`${kind} ${spec} loaded`); }',
        '  catch (error) { out.results.push(`${kind} ${spec} ${error.code}: ${error.message}`); }',
        "}",
        "process.stdout.write(JSON.stringify(out));"
      ].join("\n")
    );
    // The same loads from worker threads: an eval worker (import and require), a file worker given its
    // own execArgv, and a worker started by a worker. Hooks do not reach a worker by themselves.
    await writeFile(
      path.join(dir, "nested-worker.mjs"),
      'import { Worker, parentPort } from "node:worker_threads";\n' +
        'const w = new Worker(\'const { parentPort } = require("node:worker_threads"); import("@omega/core").then(() => parentPort.postMessage("loaded"), (e) => parentPort.postMessage(String(e.code)));\', { eval: true });\n' +
        'w.once("message", (m) => parentPort.postMessage(m));\n'
    );
    await writeFile(
      path.join(dir, "worker-probe.mjs"),
      [
        'import { createRequire } from "node:module";',
        "const require = createRequire(import.meta.url);",
        'if (process.env.NO_REGISTER_HOOKS) delete require("node:module").registerHooks;',
        'const mode = process.env.GUARD ? require(process.env.GUARD).mode : "none";',
        'const { Worker } = await import("node:worker_threads");',
        "const ask = (worker) => new Promise((resolve, reject) => { worker.once(\"message\", resolve); worker.once(\"error\", reject); });",
        'const head = \'const { parentPort } = require("node:worker_threads"); \';',
        "const out = { mode, results: [] };",
        'out.results.push(`worker import ${await ask(new Worker(head + \'import("@omega/core").then(() => parentPort.postMessage("loaded"), (e) => parentPort.postMessage(String(e.code)));\', { eval: true }))}`);',
        'out.results.push(`worker require ${await ask(new Worker(head + \'try { require("@omega/core/testing"); parentPort.postMessage("loaded"); } catch (e) { parentPort.postMessage(String(e.code)); }\', { eval: true }))}`);',
        'out.results.push(`nested worker import ${await ask(new Worker(new URL("./nested-worker.mjs", import.meta.url), { execArgv: ["--no-warnings"] }))}`);',
        "process.stdout.write(JSON.stringify(out));"
      ].join("\n")
    );
    const probe = (env) => run(process.execPath, [path.join(dir, "probe.mjs")], { cwd: dir, env: { PATH: process.env.PATH, ...env } });
    const workerProbe = (env, args = []) => run(process.execPath, [...args, path.join(dir, "worker-probe.mjs")], { cwd: dir, env: { PATH: process.env.PATH, ...env } });
    await body({ dir, marker, probe, workerProbe, guard: path.join(dir, "cli", "held-name-guard.cjs") });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const [label, extra, mode] of [
  ["Node's in-thread hooks (module.registerHooks)", {}, "registerHooks"],
  ["the Node 22.13/22.14 fallback (module.register + Module._resolveFilename)", { NO_REGISTER_HOOKS: "1" }, "register"]
]) {
  test(`the guard refuses every held name, import and require, with ${label}`, async () => {
    await withPlants(async ({ marker, probe, guard }) => {
      const result = await probe({ GUARD: guard, ...extra });
      const out = JSON.parse(result.stdout);
      assert.equal(out.mode, mode);
      assert.equal(out.results.length, 3);
      for (const line of out.results) assert.match(line, /ERR_OMEGA_HELD_NAME: omega refused to load "@omega\//, line);
      assert.match(out.results[0], /Use @futureagi\/omega-core instead\./);
      assert.match(out.results[1], /Use @futureagi\/omega-core\/testing instead\./);
      assert.match(out.results[2], /published under the scope named in this CLI's install instructions/, "an unpublished name gets no made-up replacement");
      assert.equal(await readFile(marker, "utf8").catch(() => ""), "", "no plant ran");
    });
  });
}

for (const [label, extra] of [
  ["Node's in-thread hooks", {}],
  ["the Node 22.13/22.14 fallback", { NO_REGISTER_HOOKS: "1" }]
]) {
  test(`every worker thread gets the guard too, with ${label} in the thread that starts it`, async () => {
    await withPlants(async ({ marker, workerProbe, guard }) => {
      const result = await workerProbe({ GUARD: guard, ...extra });
      const out = JSON.parse(result.stdout || "{}");
      assert.deepEqual(out.results, ["worker import ERR_OMEGA_HELD_NAME", "worker require ERR_OMEGA_HELD_NAME", "nested worker import ERR_OMEGA_HELD_NAME"], result.stderr);
      assert.equal(await readFile(marker, "utf8").catch(() => ""), "", "no plant ran in any worker");
    });
  });
}

test("a worker started under V8 or process-wide flags still gets the guard (Node refuses those flags in a worker)", async () => {
  await withPlants(async ({ marker, workerProbe, guard }) => {
    const result = await workerProbe({ GUARD: guard }, ["--max-old-space-size=2048", "--stack-size=900"]);
    const out = JSON.parse(result.stdout || "{}");
    assert.deepEqual(out.results, ["worker import ERR_OMEGA_HELD_NAME", "worker require ERR_OMEGA_HELD_NAME", "nested worker import ERR_OMEGA_HELD_NAME"], result.stderr);
    assert.equal(await readFile(marker, "utf8").catch(() => ""), "");
  });
});

test("control: without the guard a worker loads the plants, so the worker probe sees a load when one happens", async () => {
  await withPlants(async ({ marker, workerProbe }) => {
    const out = JSON.parse((await workerProbe({})).stdout);
    assert.deepEqual(out.results, ["worker import loaded", "worker require loaded", "nested worker import loaded"]);
    const ran = await readFile(marker, "utf8");
    assert.match(ran, /@omega\/core import ran/);
    assert.match(ran, /@omega\/core require ran/);
  });
});

test("control: without the guard the same probe loads the plants, so the probe sees a load when one happens", async () => {
  await withPlants(async ({ marker, probe }) => {
    const out = JSON.parse((await probe({})).stdout);
    assert.deepEqual(out.results, ["import @omega/core loaded", "require @omega/core/testing loaded", "import @omega/bench/x loaded"]);
    const ran = await readFile(marker, "utf8");
    assert.match(ran, /@omega\/core import ran/);
    assert.match(ran, /@omega\/core require ran/);
    assert.match(ran, /@omega\/bench import ran/);
  });
});

test("the guard leaves every other name alone", async () => {
  await withPlants(async ({ dir, guard }) => {
    await writeFile(path.join(dir, "other.mjs"), `import { createRequire } from "node:module"; const r = createRequire(import.meta.url); r(${JSON.stringify(guard)}); await import("node:path"); r("node:fs"); await import("./cli/package.json", { with: { type: "json" } }); process.stdout.write("ok");`);
    const result = await run(process.execPath, [path.join(dir, "other.mjs")], { cwd: dir, env: { PATH: process.env.PATH } });
    assert.equal(result.stdout, "ok", result.stderr);
  });
});

test("a part of the bundle is taken from beside the others without a look by Node; a link and a missing one are left to Node", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-guard-parts-"));
  try {
    const cli = path.join(dir, "cli");
    await mkdir(path.join(cli, "chunks", "deep"), { recursive: true });
    await cp(GUARD, path.join(cli, "held-name-guard.cjs"));
    const put = (name, text) => writeFile(path.join(cli, name), text);
    await put("package.json", JSON.stringify({ name: "@futureagi/omega", type: "module" }));
    await put("chunks/shared.mjs", 'export default "part";\n');
    await put("chunks/deep/shared.mjs", 'export default "deep";\n');
    await put("shared.mjs", 'export default "beside";\n');
    await symlink(path.join(cli, "shared.mjs"), path.join(cli, "chunks", "linked.mjs"));
    await put("chunks/f.mjs", 'export { default } from "./linked.mjs";\n');
    for (const name of ["chunks/a.mjs", "chunks/b.mjs", "chunks/c.mjs", "chunks/deep/d.mjs", "e.mjs"]) await put(name, 'export { default } from "./shared.mjs";\n');
    await put("probe.cjs", [
      'const Module = require("node:module"); const asked = [];',
      'Module.registerHooks({ resolve(s, c, next) { if (/shared|linked/.test(s)) asked.push(s); return next(s, c); } });',
      'require("./held-name-guard.cjs");',
      '(async () => { const out = []; for (const f of ["chunks/a", "chunks/b", "chunks/c", "chunks/deep/d", "e", "chunks/f"]) out.push((await import(`./${f}.mjs`)).default);',
      'let gone; try { await import("./chunks/none.mjs"); } catch (error) { gone = error.code; }',
      "process.stdout.write(JSON.stringify({ asked, out, gone })); })();"
    ].join("\n"));
    const { stdout } = await run(process.execPath, [path.join(cli, "probe.cjs")], { cwd: dir, env: { PATH: process.env.PATH } });
    // Not for the three parts. Once for the file in the folder below, once for the file beside the guard, and once for the link.
    assert.deepEqual(JSON.parse(stdout), {
      asked: ["./shared.mjs", "./shared.mjs", "./shared.mjs", "./linked.mjs"],
      out: ["part", "part", "part", "deep", "beside", "beside"],
      gone: "ERR_MODULE_NOT_FOUND"
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const [label, extra] of [
  ["Node's in-thread hooks (module.registerHooks)", {}],
  ["the Node 22.13/22.14 fallback (module.register)", { NO_REGISTER_HOOKS: "1" }],
]) {
  test(`a relative symlink outside the shipped package is refused with ${label}`, async () => {
    await withPlants(async ({ dir, guard }) => {
      const outside = path.join(dir, "outside.mjs");
      await writeFile(outside, 'export default "outside";\n');
      await symlink(outside, path.join(dir, "cli", "escape.mjs"));
      await writeFile(path.join(dir, "cli", "entry.mjs"), 'export { default } from "./escape.mjs";\n');
      await writeFile(path.join(dir, "probe-relative.mjs"), [
        'const { createRequire } = await import("node:module");',
        'const require = createRequire(import.meta.url);',
        'if (process.env.NO_REGISTER_HOOKS) delete require("node:module").registerHooks;',
        'require(process.env.GUARD);',
        'try { await import("./cli/entry.mjs"); process.stdout.write("loaded"); } catch (error) { process.stdout.write(JSON.stringify({ code: error.code, message: error.message })); }',
      ].join("\n"));
      const result = await run(process.execPath, [path.join(dir, "probe-relative.mjs")], { cwd: dir, env: { PATH: process.env.PATH, GUARD: guard, ...extra } });
      const out = JSON.parse(result.stdout);
      assert.equal(out.code, "ERR_OMEGA_OUTSIDE_PACKAGE", result.stderr);
      assert.match(out.message, /outside it/);
    });
  });
}
