/** `! git pull`: what a person reads when their own git line does not run here. The real sandbox refuses. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox } from "@omega/core";
import { expect, it, onTestFinished } from "vitest";
import { handleQuickShell } from "./input-workflow.js";
import { refusedOwnGitLine } from "./own-folder-refusal.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";

async function typed(line: string): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), "omega-own-git-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.invalid", ...args], {
      cwd: root,
      stdio: "ignore",
    });
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(root, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-qm", "one");
  const before = readdirSync(path.join(root, ".git")).join();
  let out = "";
  await handleQuickShell({
    command: line,
    sandbox: new LocalSandbox(chatSandboxPolicy(root, { confineShell: "off" })),
    io: { stdout: { write: (text: string) => ((out += text), true) }, env: process.env } as never,
    json: false,
    escalation: () => undefined,
    confirm: async () => true,
  });
  expect(readdirSync(path.join(root, ".git")).join()).toBe(before);
  return out;
}

it.each([
  "git remote add up ../remote.git",
  "git worktree add ../w",
  "git pull",
  "git rebase main",
  "git stash clear",
])("%s: says why to the person, and where it works", async (line) => {
  const out = await typed(line);
  expect(out).toContain("terminal of your own");
  expect(out).not.toMatch(/say so|the person|a call of|their own|Sandbox command/iu);
});

it("names what works in place of a pull", async () => {
  expect(await typed("git pull")).toContain(
    "What works here: `! git fetch`, then `! git merge --ff-only REMOTE/BRANCH`. Or type `git pull` in a terminal of your own.",
  );
  expect(
    refusedOwnGitLine(
      "Sandbox command is refused: git stash clear deletes everything at once. What works after one yes is `git stash drop`, one at a time. For everything else say so.",
    ),
  ).toBe(
    "Omega did not run it. `git stash clear` deletes everything at once. What works here: `! git stash drop`, one at a time. Or type `git stash clear` in a terminal of your own.",
  );
});

it("leaves every other refusal as it is", () => {
  expect(refusedOwnGitLine("Sandbox command is denied by policy: sudo")).toBeUndefined();
  expect(refusedOwnGitLine("spawn git ENOENT")).toBeUndefined();
});
