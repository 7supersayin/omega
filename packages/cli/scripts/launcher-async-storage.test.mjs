// The launcher of the bundle lets the async storages of a chat share one, before the program is loaded.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import { afterAll, expect, it } from "vitest";
import { asyncStorageCode, renderOmegaLauncher } from "./launcher-env-file.mjs";

const folder = mkdtempSync(path.join(tmpdir(), "launcher-async-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it.skipIf(Number.parseInt(process.versions.node, 10) >= 24)(
  "shares them in a chat, and leaves other commands alone",
  async () => {
    const launcher = renderOmegaLauncher({
      minNodeMajor: 22,
      minNodeMinor: 18,
      minNodeVersion: "22.18",
      asyncStorage: await asyncStorageCode(esbuild),
    });
    writeFileSync(path.join(folder, "omega-launch.cjs"), launcher);
    // The shared class is made from the one of Node.
    writeFileSync(
      path.join(folder, "omega.mjs"),
      'import { AsyncLocalStorage } from "node:async_hooks";\nconst storage = new AsyncLocalStorage();\nconsole.log(Object.getPrototypeOf(AsyncLocalStorage) === Function.prototype ? "own" : "shared", storage.run("value", () => storage.getStore()));\n',
    );
    const run = (...words) => {
      const { stdout, stderr } = spawnSync(
        process.execPath,
        [path.join(folder, "omega-launch.cjs"), ...words],
        { encoding: "utf8", cwd: folder, env: { PATH: process.env.PATH, HOME: folder } },
      );
      return (stdout + stderr).trim();
    };
    expect(run()).toBe("shared value");
    expect(run("chat")).toBe("shared value");
    expect(run("serve")).toBe("own value");
  },
);
