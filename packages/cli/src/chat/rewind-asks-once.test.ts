import { execFileSync } from "node:child_process";
import type * as NodeFs from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({ looks: 0, places: 0 }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof NodeFs>();
  const realpath = (...given: Parameters<typeof fs.realpathSync>): unknown => {
    asked.places += 1;
    return fs.realpathSync(...given);
  };
  return {
    ...fs,
    lstatSync: (...given: Parameters<typeof fs.lstatSync>): unknown => {
      asked.looks += 1;
      return fs.lstatSync(...given);
    },
    realpathSync: Object.assign(realpath, { native: fs.realpathSync.native }),
  };
});
import { createRewindCheckpointStore } from "./rewind-checkpoints.js";

const FOLDERS = 60;
let root: string;
const git = (...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=p", "-c", "user.email=p@example.invalid", ...args], {
    cwd: root,
    encoding: "utf8",
  });
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-rewind-once-")));
  for (let at = 0; at < FOLDERS; at += 1) {
    mkdirSync(path.join(root, `src/deep/er/m${at}`), { recursive: true });
    writeFileSync(path.join(root, `src/deep/er/m${at}/a.ts`), `${at}\n`);
  }
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "start");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// In a project of 200,000 files the repeated questions took more than a second of each undo point.
it("looks at each folder and each file of the project once for an undo point", async () => {
  const store = createRewindCheckpointStore({ workspaceRoot: root });
  await store.captureCheckpoint();
  Object.assign(asked, { looks: 0, places: 0 });
  const made = await store.captureCheckpoint();
  expect(made.fileCount).toBe(FOLDERS);
  // The files, their folders, and the three folders above.
  expect(asked.looks).toBeLessThanOrEqual(2 * FOLDERS + 20);
  expect(asked.places).toBeLessThan(FOLDERS);
});

it("still leaves out what lies behind a link that took the place of a folder", async () => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-rewind-outside-")));
  mkdirSync(path.join(outside, "m1"));
  writeFileSync(path.join(outside, "m1/a.ts"), "not of this project\n");
  rmSync(path.join(root, "src/deep/er"), { recursive: true });
  symlinkSync(outside, path.join(root, "src/deep/er"));
  writeFileSync(path.join(root, "src/deep/own.ts"), "x\n");
  git("add", "-N", "src/deep/own.ts");
  const made = await createRewindCheckpointStore({ workspaceRoot: root }).captureCheckpoint();
  expect(
    git("ls-tree", "-r", "--name-only", made.treeOid!)
      .trim()
      .split("\n")
      .filter((name) => name.startsWith("src/deep/er/")),
  ).toEqual([]);
  rmSync(outside, { recursive: true, force: true });
});
