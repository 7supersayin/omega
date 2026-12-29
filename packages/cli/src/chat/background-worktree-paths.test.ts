/**
 * Background checkouts are only ever created, inspected and removed inside this repository's worktree
 * area. A path read back from a session record, or a task id with path segments, never reaches a
 * removal or a git command outside it.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  prepareBackgroundWorktree,
  removeBackgroundWorktree,
  summarizeBackgroundWorktree,
  sweepStaleBackgroundWorktrees,
} from "./background-worktrees.js";
import { createWorktreeSweepFsIo } from "./worktree-sweep.js";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

let repo: string;
let victim: string;

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "omega-wt-paths-repo-"));
  victim = mkdtempSync(path.join(tmpdir(), "omega-wt-paths-victim-"));
  writeFileSync(path.join(victim, "keep.txt"), "keep");
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "t@t"]);
  git(repo, ["config", "user.name", "t"]);
  writeFileSync(path.join(repo, "a.txt"), "a\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "init"]);
});

afterEach(async () => {
  await sweepStaleBackgroundWorktrees({ workspaceRoot: repo, maxAgeMs: -1 });
  rmSync(repo, { recursive: true, force: true });
  rmSync(victim, { recursive: true, force: true });
});

describe("background worktree paths stay in the worktree area", () => {
  it("refuses to remove a directory outside this repository's worktree area", async () => {
    for (const target of [
      victim,
      path.relative(process.cwd(), victim),
      path.join(tmpdir(), "omega-chat-worktrees", "..", path.basename(victim)),
    ]) {
      expect(
        await removeBackgroundWorktree({
          workspaceRoot: repo,
          worktree: { path: target, branch: "omega/chat/x", baseRef: "HEAD" },
        }),
      ).toBe(false);
    }
    expect(existsSync(path.join(victim, "keep.txt"))).toBe(true);
  });

  it("refuses a checkout directory in another repository's area", async () => {
    const other = path.join(tmpdir(), "omega-chat-worktrees", "not-this-repo", "s", "t");
    mkdirSync(other, { recursive: true });
    try {
      expect(
        await removeBackgroundWorktree({
          workspaceRoot: repo,
          worktree: { path: other, branch: "omega/chat/x", baseRef: "HEAD" },
        }),
      ).toBe(false);
      expect(existsSync(other)).toBe(true);
    } finally {
      rmSync(path.join(tmpdir(), "omega-chat-worktrees", "not-this-repo"), {
        recursive: true,
        force: true,
      });
    }
  });

  it("still creates and removes its own checkouts", async () => {
    const prepared = await prepareBackgroundWorktree({
      workspaceRoot: repo,
      sessionId: "s-paths",
      taskId: "bg-1",
    });
    if (!prepared.ok) throw new Error(prepared.reason);
    expect(
      await removeBackgroundWorktree({ workspaceRoot: repo, worktree: prepared.worktree }),
    ).toBe(true);
    expect(existsSync(prepared.worktree.path)).toBe(false);
  });

  it("counts a checkout that is already gone as removed, and frees its place", async () => {
    const input = { workspaceRoot: repo, sessionId: "s-gone", taskId: "bg-1" };
    const prepared = await prepareBackgroundWorktree(input);
    if (!prepared.ok) throw new Error(prepared.reason);
    rmSync(prepared.worktree.path, { recursive: true });
    expect(
      await removeBackgroundWorktree({ workspaceRoot: repo, worktree: prepared.worktree }),
    ).toBe(true);
    expect(git(repo, ["branch", "--list", "omega/*"])).toBe("");
    expect((await prepareBackgroundWorktree(input)).ok).toBe(true);
  });

  it.runIf(process.platform !== "win32").each([
    [
      "the removal",
      (checkout: string, branch: string) =>
        removeBackgroundWorktree({
          workspaceRoot: repo,
          worktree: { path: checkout, branch, baseRef: "HEAD" },
        }),
    ],
    [
      "the sweep",
      async (checkout: string) =>
        createWorktreeSweepFsIo({ workspaceRoot: repo }).removeDirectory(checkout),
    ],
  ])(
    "%s works in the folders it has opened",
    async (_, remove) => {
      const FILES = 20_000;
      const fill = (folder: string): void => {
        mkdirSync(folder, { recursive: true });
        for (let at = 0; at < FILES; at += 1) writeFileSync(path.join(folder, `${at}`), "");
      };
      const other = path.join(victim, "other");
      fill(other);
      const program = `const fs = require("node:fs"); const [folder, other, aside] = process.argv.slice(1);
        process.stdout.write("ready");
        try { while (fs.readdirSync(folder).length === ${FILES}); fs.renameSync(folder, aside); fs.symlinkSync(other, folder); }
        catch { process.exitCode = 1; }`;
      let isMoved = false;
      for (let round = 1; round <= 3 && !isMoved; round += 1) {
        const prepared = await prepareBackgroundWorktree({
          workspaceRoot: repo,
          sessionId: "s-moves",
          taskId: `bg-${round}`,
        });
        if (!prepared.ok) throw new Error(prepared.reason);
        const { path: checkout, branch } = prepared.worktree;
        const folder = path.join(checkout, "deep", "folder");
        fill(folder);
        const moving = spawn(process.execPath, [
          "-e",
          program,
          folder,
          other,
          path.join(victim, `aside-${round}`),
        ]);
        const ended = new Promise((resolve) => moving.once("exit", resolve));
        await new Promise((resolve) => moving.stdout.once("data", resolve));
        await remove(checkout, branch).catch(() => undefined);
        isMoved = (await ended) === 0;
        expect(readdirSync(other)).toHaveLength(FILES);
      }
      expect(isMoved).toBe(true);
    },
    60_000,
  );

  it("refuses a task id that is not a single path segment", async () => {
    for (const taskId of ["../escape", "a/b", "..", ""]) {
      const prepared = await prepareBackgroundWorktree({
        workspaceRoot: repo,
        sessionId: "s-paths",
        taskId,
      });
      expect(prepared.ok).toBe(false);
    }
  });

  it("does not run git in a recorded path that is not a background checkout", async () => {
    writeFileSync(path.join(repo, "a.txt"), "changed\n");
    const summary = await summarizeBackgroundWorktree({
      path: repo,
      branch: "omega/chat/s/bg-1",
      baseRef: "abc",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    expect(summary.status).toBeUndefined();
    expect(summary.diffSummary).toBeUndefined();
  });
});
