/** A chat in the home folder, the repository in a folder below: everyday git work runs as ever, and what changes how git works, signs or names others asks. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitBelow, type ToolApprovalRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./shell-confinement-posture.js", async () => ({
  ...(await vi.importActual<object>("./shell-confinement-posture.js")),
  chatShellUnconfined: () => false,
  chatShellConfined: () => true,
}));
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

let home = "";
let shop = "";
const git = (...args: string[]): void =>
  void execFileSync("git", args, { cwd: shop, stdio: "ignore" });
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-git-below-")));
  shop = path.join(home, "code", "shop");
  vi.stubEnv("HOME", home);
  vi.stubEnv("OMEGA_HOME", path.join(home, ".omega-home"));
  mkdirSync(path.join(shop, "src"), { recursive: true });
  writeFileSync(path.join(shop, "a.txt"), "a\n");
  writeFileSync(path.join(shop, "src", "b.txt"), "b\n");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.com");
  git("add", "-A");
  git("commit", "-qm", "first");
  git("tag", "v0");
  writeFileSync(path.join(shop, "a.txt"), "a\nb\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

interface Where {
  readonly level?: "default" | "auto-edit";
  readonly open?: string;
  readonly nobody?: true;
  readonly answers?: SessionToolApprovals;
}
async function said(
  command: string,
  { level = "default", open = home, nobody, answers = new SessionToolApprovals() }: Where = {},
): Promise<{ readonly says: "runs" | "asks" | "refused"; readonly why?: string | undefined }> {
  const cards: ChatConfirmRequest[] = [];
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: answers,
      ...(nobody
        ? { oneShot: true }
        : {
            confirm: async (card: ChatConfirmRequest) => {
              cards.push(card);
              void card.onApprovalScope?.("session");
              return true;
            },
          }),
    } as never,
    nobody === undefined,
    createReadRootSandbox({
      primaryRoot: open,
      policyOptions: { confineShell: "off", gitWork: true },
    }),
    false,
    () => [],
    undefined,
    true,
    () => level,
    () => [],
    () => true,
  );
  const request = { id: "r", callId: "c", toolName: "shell", arguments: { command }, reason: "x" };
  const { approved } = await approve(asBuiltInCall(request as unknown as ToolApprovalRequest));
  expect(cards.length).toBeLessThan(2);
  return cards.length > 0
    ? { says: "asks", why: cards[0]?.yes?.always }
    : { says: approved ? "runs" : "refused" };
}

const EVERYDAY: readonly string[] = [
  "cd code/shop && git add -A",
  "cd code/shop && git add a.txt && git commit -m x",
  "cd code/shop && git checkout -b feature && git commit -am x",
  "cd code/shop && git switch -c feature",
  "cd code/shop && git branch feature",
  "cd code/shop && git tag v1",
  "cd code/shop && git tag",
  "cd code/shop && git status && git log --oneline -5",
  "cd code/shop && git config user.name",
  "cd code/shop && git config --get user.name",
  "cd code/shop && git config --list",
  "cd code/shop/src && git add b.txt && git commit -m x",
  "cd code && cd shop && git commit -am x",
  "git -C code/shop commit -am x",
  "git -C code/shop status",
  "cd code/shop && git config --show-origin --get user.name",
  'echo "git config core.editor vim"',
];
const MORE: readonly (readonly [line: string, says: string])[] = [
  ["git config core.hooksPath hooks", "changes the settings of git"],
  ["git config alias.st '!sh x.sh'", "changes the settings of git"],
  ["git config --add core.pager less", "changes the settings of git"],
  ["git config --unset user.name", "changes the settings of git"],
  ["git config set user.name Bob", "changes the settings of git"],
  ["git config --local gpg.program ./x", "changes the settings of git"],
  ["git config --unse user.name", "changes the settings of git"],
  ["git config --global user.name Bob", "for all your projects"],
  ["git config --edit", "changes the settings of git"],
  ["git commit -S -am x", "signs with a key"],
  ["git commit -aSm x", "signs with a key"],
  ["git commit --gpg-sign=ABCD -am x", "signs with a key"],
  ["git tag -s v1 -m x", "signs with a key"],
  ["git tag -u ABCD v1 -m x", "signs with a key"],
  ['git commit --author="Bob <bob@example.com>" -am x', "names another person"],
  ["git commit --date=2020-01-01 -am x", "names another person"],
  ["git commit --reset-author -C HEAD", "names another person"],
  ["git -c user.name=Bob commit -am x", "names another person"],
  ["git -c commit.gpgsign=true commit -am x", "more than the usual options"],
  ["git merge -S v0", "signs with a key"],
  ["GIT_AUTHOR_NAME=Bob git commit -am x", "names another person"],
  ["export GIT_COMMITTER_DATE=2020-01-01; git commit -am x", "names another person"],
  ["git commit --amend --no-edit", "last commit anew"],
  ["git commit --amend -m x", "last commit anew"],
  ["env git commit --amend -m x", "last commit anew"],
  ["git add -A && git commit --amend -m x", "last commit anew"],
];

describe("git in a folder below the open one", () => {
  it.each(EVERYDAY)("%s needs no question more", { timeout: 30_000 }, async (line) => {
    expect((await said(line)).says).toBe("runs");
    expect((await said(line, { level: "auto-edit" })).says).toBe("runs");
  });
  it.each(MORE)("%s asks and says why", { timeout: 60_000 }, async (line, why) => {
    for (const where of [
      `cd code/shop && ${line}`,
      `cd code; cd shop; ${line}`,
      `cd ${shop} && ${line}`,
      `(cd code/shop && ${line})`,
      `cd code/shop/src && ${line}`,
    ])
      for (const level of ["default", "auto-edit"] as const) {
        const { says, why: because } = await said(where, { level });
        expect(says, `${level}: ${where}`).toBe("asks");
        if (level === "default" && where.startsWith("cd code/shop &&"))
          expect(because).toContain(why);
      }
  });
  describe("a new file that holds secrets", () => {
    const TAKES = [
      "git add -A",
      "git add .",
      "git add -A && git commit -m x",
      "git add pkg",
      "git add pkg && git commit -m x",
      'git add "$(ls)"',
    ];
    beforeEach(() => {
      mkdirSync(path.join(shop, "pkg"));
      writeFileSync(path.join(shop, "pkg", "prod.env"), "KEY=x\n");
    });
    it.each(TAKES)("%s asks and names it", { timeout: 60_000 }, async (line) => {
      for (const where of [
        `cd code/shop && ${line}`,
        `(cd code/shop && ${line})`,
        `cd code && cd shop; ${line}`,
        `if cd code/shop; then ${line}; fi`,
        `bash -c 'cd code/shop && ${line}'`,
      ])
        for (const level of ["default", "auto-edit"] as const) {
          const { says, why } = await said(where, { level });
          expect(says, `${level}: ${where}`).not.toBe("runs");
          if (
            says === "asks" &&
            level === "default" &&
            where.startsWith("cd code/shop &&") &&
            !line.includes("$")
          )
            expect(why).toContain("this takes pkg/prod.env into git");
        }
    });
    it("asks from the place itself, with -C, and for what lies in the index", {
      timeout: 30_000,
    }, async () => {
      for (const line of [
        "git -C code/shop add -A",
        "git -C code/shop add pkg/prod.env",
        "cd code/shop/pkg && git add .",
        "pushd code/shop && git add -A",
        'for d in code/shop; do git -C "$d" add -A; done',
      ])
        expect((await said(line)).says, line).not.toBe("runs");
      git("add", "-A");
      expect(await said("cd code/shop && git commit -m x")).toEqual({
        says: "asks",
        why: expect.stringContaining("this takes pkg/prod.env into git"),
      });
      git("commit", "-qm", "with it");
      writeFileSync(path.join(shop, "pkg", "prod.env"), "KEY=y\n");
      expect(await said("cd code/shop && git commit -am x")).toEqual({
        says: "asks",
        why: expect.stringContaining("your changes of pkg/prod.env along"),
      });
    });
    it("asks nothing where git does not take it", { timeout: 30_000 }, async () => {
      for (const line of [
        "git add a.txt",
        "git add src",
        "git commit -am x",
        "git add -u",
        "git status",
        "git checkout -b n",
        "git stash list",
      ])
        expect((await said(`cd code/shop && ${line}`)).says, line).toBe("runs");
      writeFileSync(path.join(shop, ".gitignore"), "*.env\n");
      for (const line of ["git add -A", "git add . && git commit -m x", "git add pkg"]) {
        expect((await said(`cd code/shop && ${line}`)).says, line).toBe("runs");
        expect((await said(`(cd code/shop && ${line})`)).says, line).toBe("runs");
      }
    });
  });
  it("asks in every other way to get there", { timeout: 60_000 }, async () => {
    for (const line of [
      "git -C code/shop config core.pager x",
      "git -C code -C shop commit --amend -m x",
      "git --git-dir=code/shop/.git config core.pager x",
      "git --git-dir code/shop/.git --work-tree code/shop commit --amend -m x",
      "GIT_DIR=code/shop/.git git config core.pager x",
      "pushd code/shop && git config core.pager x",
      'for d in code/shop; do git -C "$d" config core.pager x; done',
      "bash -c 'cd code/shop && git config core.pager x'",
      "if cd code/shop; then git config core.pager x; fi",
      "timeout 5 git -C code/shop commit --amend -m x",
      "echo code/shop | xargs -I{} git -C {} config core.pager x",
      "git config --global core.pager x",
      "cd code/shop && git config -f .git/config core.editor x",
      "cd code/shop && GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=Bob git commit -am x",
    ])
      expect((await said(line)).says, line).not.toBe("runs");
  });
  it("has nothing to say about a long message", () => {
    const line = "cd code/shop && git commit -am \"$(cat <<'EOF'\nlong message --amend\nEOF\n)\"";
    expect(gitBelow(["bash", "-lc", line], home, home, () => false)).toEqual([]);
    const log = "cd code/shop && GIT_PAGER=cat git log -S b --author=Dev";
    expect(gitBelow(["bash", "-lc", log], home, home, () => false)).toEqual([]);
  });
  it("asks each time, whatever was answered before", async () => {
    const answers = new SessionToolApprovals();
    const line = "cd code/shop && git commit --amend -m x";
    for (let time = 0; time < 2; time += 1)
      expect((await said(line, { answers })).says).toBe("asks");
  });
  it("asks nothing more where the settings switched signing on", { timeout: 30_000 }, async () => {
    git("config", "commit.gpgsign", "true");
    git("config", "tag.gpgsign", "true");
    for (const line of ["git commit -am x", "git add -A && git commit -m x", "git tag v1"])
      expect((await said(`cd code/shop && ${line}`)).says, line).toBe("runs");
    expect((await said("cd code/shop && git commit -S -am x")).says).toBe("asks");
  });
  it("is as before where nobody can answer", { timeout: 30_000 }, async () => {
    for (const line of ["git commit --amend -m x", "git config user.name Bob"])
      expect((await said(`cd code/shop && ${line}`, { nobody: true })).says).toBe("runs");
  });
});
