// A host that is closed while its worker loads the project, against a REAL worker process: the process that the project's `bridge`
// started goes with the worker, and a project that keeps its worker busy does not hold up the end.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { StudioWorkerHost } from "./host.js";

const WORKER = fileURLToPath(new URL("../../dist/worker/worker-main.js", import.meta.url));
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Closes the host as soon as the process that `script` runs in says its number, and gives that number and how long the end took. */
async function closedWhileLoading(manifest: object, script: string) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-close-loading-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const write = (name: string, text: string) => writeFileSync(path.join(root, name), text);
  write("omega.studio.json", JSON.stringify({ entries: [] }));
  const host = await StudioWorkerHost.start({
    target: { kind: "project", path: root },
    root,
    workerEntry: WORKER,
    typescript: { loader: "none", execArgv: [] },
    env: { PATH: path.dirname(process.execPath), HOME: root, TMPDIR: root, LANG: "C", LC_ALL: "C" },
  });
  cleanups.push(() => host.close());
  write("omega.studio.json", JSON.stringify(manifest));
  write(
    "waits.mjs",
    `import { renameSync, writeFileSync } from "node:fs";
const file = new URL("./pid", import.meta.url);
writeFileSync(new URL("./pid.new", import.meta.url), String(process.pid));
renameSync(new URL("./pid.new", import.meta.url), file);
${script}
`,
  );
  const reloaded = host.reload(["omega.studio.json"]);
  const file = path.join(root, "pid");
  await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 30_000, interval: 10 });
  const pid = Number(readFileSync(file, "utf8"));
  cleanups.push(() => {
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  expect(isAlive(pid)).toBe(true);
  const from = Date.now();
  await host.close();
  await reloaded;
  return { pid, took: Date.now() - from };
}

it("ends the process of the project's bridge with the worker that started it", async () => {
  const { pid } = await closedWhileLoading(
    { entries: [], bridge: { command: [process.execPath, "waits.mjs"] } },
    "setInterval(() => {}, 1_000); // it never answers, and nothing tells it that the worker is gone",
  );
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 5_000 });
}, 60_000);

it("does not wait for a project that keeps its worker busy", async () => {
  const { pid, took } = await closedWhileLoading(
    { entries: [{ id: "busy", kind: "workflow", module: "./waits.mjs", export: "busy" }] },
    "for (;;);",
  );
  expect(isAlive(pid)).toBe(false);
  expect(took).toBeLessThan(4_000);
}, 60_000);
