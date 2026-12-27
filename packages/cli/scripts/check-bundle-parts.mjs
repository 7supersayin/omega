#!/usr/bin/env node
// Every part of the CLI bundle that is loaded later (`import("./x.mjs")`), loaded alone, as the first thing in a process of its own.
//
// Modules that import each other in a circle work only in the order in which the program happens to load them. The bundler decides
// that order (bundle-direct-imports.mjs), so a part can break that no test of the sources sees: "Cannot read properties of undefined",
// or "Cannot access 'x' before initialization", in the one command that begins with it.
//
//   node packages/cli/scripts/check-bundle-parts.mjs [folder of the bundle, packages/cli/dist-bundle]
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The parts of a bundle that some code of it loads later. */
export function laterParts(bundle) {
  const chunks = path.join(bundle, "chunks");
  const files = [
    path.join(bundle, "omega.mjs"),
    ...readdirSync(chunks)
      .filter((name) => name.endsWith(".mjs"))
      .map((name) => path.join(chunks, name)),
  ];
  const parts = new Set();
  for (const file of files) {
    for (const [, name] of readFileSync(file, "utf8").matchAll(
      /\bimport\(\s*["'](\.{1,2}\/[^"']+\.mjs)["']/g,
    )) {
      const part = path.resolve(path.dirname(file), name);
      if (existsSync(part)) parts.add(part);
    }
  }
  return [...parts].sort();
}

function loadAlone(part, home) {
  return new Promise((done) => {
    let said = "";
    const program = `await import(${JSON.stringify(pathToFileURL(part).href)}); process.exit(0);`;
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      OMEGA_HOME: path.join(home, ".omega"),
      OMEGA_TELEMETRY: "0",
      NODE_NO_WARNINGS: "1",
    };
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
      cwd: home,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });
    child.stdout.on("data", (text) => (said += text));
    child.stderr.on("data", (text) => (said += text));
    child.on("error", (error) => done(String(error)));
    child.on("close", (code, signal) =>
      done(code === 0 ? undefined : said.trim() || `ended with ${signal ?? code}`),
    );
  });
}

/** What each part that cannot be loaded alone says, by its name. */
export async function brokenParts(bundle, atOnce = availableParallelism()) {
  const home = mkdtempSync(path.join(tmpdir(), "omega-bundle-parts-"));
  const broken = new Map();
  const todo = laterParts(bundle);
  if (todo.length === 0)
    throw new Error(`no part of ${bundle} is loaded later; the check would pass on nothing`);
  const count = todo.length;
  try {
    await Promise.all(
      Array.from({ length: atOnce }, async () => {
        for (let part = todo.pop(); part !== undefined; part = todo.pop()) {
          const said = await loadAlone(part, home);
          if (said !== undefined) broken.set(path.basename(part), said);
        }
      }),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  return { count, broken };
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const bundle = path.resolve(
    process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist-bundle"),
  );
  const { count, broken } = await brokenParts(bundle);
  for (const [name, said] of broken)
    process.stderr.write(`${name} cannot be loaded alone: ${said.slice(0, 800)}\n`);
  process.stdout.write(
    `${count - broken.size} of ${count} parts of the bundle can be loaded alone\n`,
  );
  if (broken.size > 0) process.exitCode = 1;
}
