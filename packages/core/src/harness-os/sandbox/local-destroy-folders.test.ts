import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalSandboxProvider } from "./local-provider.js";

const FILES = 20_000;
const fill = (folder: string): void => {
  mkdirSync(folder, { recursive: true });
  for (let at = 0; at < FILES; at += 1) writeFileSync(path.join(folder, `${at}`), "");
};
let base: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-local-destroy-")));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe.runIf(process.platform !== "win32")("destroying a local workspace", () => {
  it("works in the folders it has opened", async () => {
    const other = path.join(base, "other");
    fill(other);
    const program = `const fs = require("node:fs"); const [folder, other, aside] = process.argv.slice(1);
      process.stdout.write("ready");
      try { while (fs.readdirSync(folder).length === ${FILES}); fs.renameSync(folder, aside); fs.symlinkSync(other, folder); }
      catch { process.exitCode = 1; }`;
    let isMoved = false;
    for (let round = 1; round <= 3 && !isMoved; round += 1) {
      const provider = new LocalSandboxProvider();
      const workspace = await provider.createWorkspace({});
      const folder = path.join(workspace.rootDir, "deep", "folder");
      fill(folder);
      const moving = spawn(process.execPath, [
        "-e",
        program,
        folder,
        other,
        path.join(base, `aside-${round}`),
      ]);
      const ended = new Promise((resolve) => moving.once("exit", resolve));
      await new Promise((resolve) => moving.stdout.once("data", resolve));
      await provider.destroyWorkspace(workspace).catch(() => undefined);
      isMoved = (await ended) === 0;
      expect(readdirSync(other)).toHaveLength(FILES);
      rmSync(workspace.rootDir, { recursive: true, force: true });
    }
    expect(isMoved).toBe(true);
  }, 60_000);

  it("deletes folders that are closed", async () => {
    const provider = new LocalSandboxProvider();
    const workspace = await provider.createWorkspace({});
    const closed = path.join(workspace.rootDir, "closed");
    mkdirSync(path.join(closed, "inner"), { recursive: true });
    chmodSync(closed, 0o500);
    await provider.destroyWorkspace(workspace);
    expect(existsSync(workspace.rootDir)).toBe(false);
  });
});
