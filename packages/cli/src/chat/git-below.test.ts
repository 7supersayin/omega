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
  "cd ~/code/shop && git add -A && git commit -m x",
  'cd "$HOME/code/shop" && git commit -am x',
  "cd ${HOME}/code/shop && git add .",
  "git -C ~/code/shop commit -am x",
  "D=code/shop; cd $D && git add -A",
  "D=~/code/shop; cd $D && git add -A",
  'D="$HOME/code/shop" && git -C "$D" commit -am x',
  "cd code/shop && git commit -s -am x",
  "cd code/shop && git commit -n -am x",
  "cd code/shop && git commit --signoff --no-verify -am x",
  "cd code/shop && git commit -am x --template=a.txt",
  "cd code/shop && git commit -am x -v",
  'cd code/shop && git commit -a -m "--amend -S"',
  "cd code/shop && git tag -d v0",
  "cd code/shop; cd src; cd -; git add -A",
  "cd code/shop && for f in *.txt; do git add $f; done",
  "cd code/shop && git ls-files -m | xargs git add",
  "[ -d code/shop ] && cd code/shop && git add -A",
  "cd code/shop && git add -p",
  "cd code/shop || exit 1; git add -A",
  "cd code/shop && git config --show-origin --get user.name",
  "cd code/shop && git remote",
  "cd code/shop && git remote -v",
  "cd code/shop && git remote get-url origin",
  "cd code/shop && git submodule status",
  "find code/shop -execdir git status \\;",
  'echo "git config core.editor vim"',
  "git tag -s v1 -m x",
  "git commit --amend -m x",
  "git config user.name Bob",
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
  ["git commit --amen --no-edit", "last commit anew"],
  ["git commit --auth=Bob -am x", "names another person"],
  ["git commit --gpg -am x --template=a.txt", "signs with a key"],
  ["git commit --amend -m x", "last commit anew"],
  ["env git commit --amend -m x", "last commit anew"],
  ["git add -A && git commit --amend -m x", "last commit anew"],
  ["git remote set-url origin https://example.com/repo.git", "changes the remotes of git"],
  ["git remote add upstream https://example.com/repo.git", "changes the remotes of git"],
  ["git remote remove origin", "changes the remotes of git"],
  ["git submodule add https://example.com/lib.git lib", "changes the submodules of git"],
  ["git submodule set-url lib https://example.com/lib2.git", "changes the submodules of git"],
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
        "pushd code/shop && cd src && popd && cd - && git add -A",
        'for d in code/shop; do git -C "$d" add -A; done',
        "cd ~/code/shop && git add -A",
        'cd "$HOME/code/shop" && git add -A && git commit -m x',
        "cd ${HOME}/code/shop && git add .",
        "git -C ~/code/shop add -A",
        "D=code/shop; cd $D && git add -A",
        'D=~/code/shop && git -C "$D" add -A',
        'cd code/shop/src && cd "$(git rev-parse --show-toplevel)" && git add -A',
        "cd code/shop && for f in pkg/*; do git add $f; done",
        "cd code/shop && git ls-files -o | xargs git add",
        "[ -d code/shop ] && cd code/shop && git add -A",
        "cd code/shop && git add -p",
        "cd code/shop || exit 1; git add -A",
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
      "mkdir new && cd new && git init && git config core.pager x",
      "cp -r code/shop copy && cd copy && git commit --amend -m x",
      "cd code/shop && git config -f .git/config core.editor x",
      "git config -f code/shop/.git/config core.editor x",
      "git config --file=code/shop/.git/config core.editor x",
      "env -C code/shop git config core.editor x",
      "env --chdir=code/shop git config user.name Bob",
      "env --chdir code/shop git config core.hooksPath hooks",
      "env -iC code/shop git commit --amend -m x",
      "env -C code/shop bash -c 'git config user.name Bob'",
      "find code/shop -execdir git config user.name Bob \\;",
      "find code/shop -execdir git config core.hooksPath hooks +",
      "find code/shop -exec git -C {} config core.editor ./x \\;",
      "find code/shop -execdir git remote set-url origin https://example.com/r.git \\;",
      "find code/shop -execdir git submodule add https://example.com/lib.git lib \\;",
      "find code/shop -execdir sh -c 'git config user.name Bob' \\;",
      "cd code/shop && GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=Bob git commit -am x",
    ])
      expect((await said(line)).says, line).not.toBe("runs");
    expect(await said("find code/shop -execdir sh -c 'git config user.name Bob' \\;")).toEqual({
      says: "asks",
      why: expect.stringContaining("changes the settings of git"),
    });
    for (const line of [
      "cd code/shop && sh -c 'git config user.name Bob' find -exec true \\;",
      "cd code/shop && git config user.name find -exec x",
    ]) {
      expect(await said(line), line).toEqual({
        says: "asks",
        why: expect.stringContaining("changes the settings of git"),
      });
    }
    expect(
      await said("find code/shop -exec bash -lc 'cd {} && git config user.name Bob' \\;"),
    ).toEqual({
      says: "asks",
      why: expect.stringContaining("settings"),
    });
  });
  it("has nothing to say where the place is known and nothing is there", () => {
    const top = 'cd code/shop/src && cd "$(git rev-parse --show-toplevel)" && git add -A';
    const more = [
      'cd code/shop && git add -A && git commit -m "$(date)"',
      "cd code/shop; cd -; git add -A",
    ];
    for (const line of [top, ...more])
      expect(
        gitBelow(["bash", "-lc", line], home, home, (file) => file.endsWith(".env")),
        line,
      ).toEqual([]);
  });
  describe("a line that may be in very many folders", () => {
    const many = Array.from({ length: 40 }, (_, n) => `r${n}`);
    const few = ["a", "b", "c", "d", "e", "f", "g", "h"];
    let looks = 0;
    const look = (line: string): readonly string[] => {
      looks = 0;
      const holds = (file: string): boolean => file.endsWith(".env");
      return gitBelow(["bash", "-lc", line], home, home, holds, () => (looks += 1));
    };
    const TOO_MANY = "this works in more folders than Omega can look at";
    beforeEach(() => {
      for (const name of [...many, ...few])
        execFileSync("git", ["init", "-q", name], { cwd: home });
    });
    it("looks at each of a few, once for each command", { timeout: 60_000 }, () => {
      expect(look(`for d in ${many.slice(0, 10).join(" ")}; do git -C $d add -A; done`)).toEqual(
        [],
      );
      expect(looks).toBe(10);
      writeFileSync(path.join(home, "r3", "prod.env"), "KEY=x\n");
      expect(look(`for d in ${many.slice(0, 10).join(" ")}; do git -C $d add -A; done`)).toEqual([
        "this takes prod.env into git",
      ]);
    });
    it.each([3, 6, 8, 20])("stops at %i cd in a loop, and asks", { timeout: 60_000 }, (deep) => {
      for (const name of few)
        for (const inner of few) mkdirSync(path.join(home, name, inner), { recursive: true });
      const line = `for d in ${few.join(" ")}; do ${"cd $d; ".repeat(deep)}git add -A; done`;
      const started = performance.now();
      expect(look(line)).toEqual([TOO_MANY]);
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(looks).toBe(0);
    });
    it("asks above the cap, and not where nothing is changed", { timeout: 60_000 }, async () => {
      const loop = (what: string): string =>
        `for d in ${many.join(" ")}; do git -C $d ${what}; done`;
      expect(look(loop("add -A"))).toEqual([TOO_MANY]);
      expect(looks).toBe(0);
      expect(look(loop("status"))).toEqual([]);
      expect(await said(loop("add -A"))).toEqual({
        says: "asks",
        why: expect.stringContaining(TOO_MANY),
      });
    });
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
  describe("a program that the repository's own settings name", () => {
    const COMMIT = "cd code/shop && git commit -am x";
    const says = async (line: string): Promise<string> => {
      const { says: answer, why } = await said(line);
      return answer === "asks" ? (why ?? "") : answer;
    };
    it.each(["gpg.program", "gpg.ssh.program", "gpg.x509.program", "gpg.ssh.defaultKeyCommand"])(
      "%s asks once signing is switched on, in the repository or by the person",
      { timeout: 30_000 },
      async (key) => {
        git("config", key, "./sign.sh");
        expect(await says(COMMIT)).toBe("runs");
        git("config", "commit.gpgsign", "true");
        for (const line of [
          COMMIT,
          "git -C code/shop commit -am x",
          "(cd code/shop && git commit -am x)",
        ])
          expect(await says(line), line).toContain(`starts a program (${key.toLowerCase()})`);
        git("config", "--unset", "commit.gpgsign");
        writeFileSync(
          path.join(home, ".gitconfig"),
          "[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n",
        );
        expect(await says(COMMIT)).toContain("starts a program");
        expect(await says("cd code/shop && git tag v1")).toContain("starts a program");
        expect(await says("cd code/shop && git add -A")).toBe("runs");
      },
    );
    it.each([
      ["core.fsmonitor", "./watch.sh"],
      ["filter.x.clean", "./clean.sh"],
      ["filter.x.process", "./filter.sh"],
      ["trailer.x.command", "./who.sh"],
    ])("%s asks for add and commit", { timeout: 30_000 }, async (key, value) => {
      git("config", key, value);
      for (const line of ["cd code/shop && git add -A", COMMIT])
        expect(await says(line), line).toContain(`starts a program (${key})`);
    });
    it("asks nothing where it is the person's own, or git's", { timeout: 30_000 }, async () => {
      writeFileSync(
        path.join(home, ".gitconfig"),
        "[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = gpg2\n[core]\n\tfsmonitor = ./mine.sh\n",
      );
      git("config", "commit.gpgsign", "true");
      git("config", "core.fsmonitor", "true");
      git("config", "filter.lfs.clean", "git-lfs clean -- %f");
      git("config", "filter.lfs.process", "git-lfs filter-process");
      for (const line of [COMMIT, "cd code/shop && git add -A && git commit -m x"])
        expect(await says(line), line).toBe("runs");
    });
    it("core.editor asks where git would open it", { timeout: 30_000 }, async () => {
      git("config", "core.editor", "./edit.sh");
      expect(await says("cd code/shop && git commit -a")).toContain("(core.editor)");
      expect(await says("cd code/shop && git tag -a v1")).toContain("(core.editor)");
      for (const line of [COMMIT, "cd code/shop && git tag v1", "cd code/shop && git add -A"])
        expect(await says(line), line).toBe("runs");
    });
    it("asks where a branch may bring such settings, without asking on plain git tag list", {
      timeout: 30_000,
    }, async () => {
      git("config", "includeIf.onbranch:n.path", "../sign.conf");
      expect(await says(COMMIT)).toContain("starts a program");
      expect(await says("cd code/shop && git tag v1")).toContain("starts a program");
      expect(await says("cd code/shop && git tag")).toBe("runs");
      expect(await says("cd code/shop && git tag -l")).toBe("runs");
      expect(await says("cd code/shop && git tag --list")).toBe("runs");
      expect(await says("git -C code/shop tag")).toBe("runs");
    });
    it("asks as a far act for git send-email in a repository below", {
      timeout: 30_000,
    }, async () => {
      for (const line of [
        "cd code/shop && git send-email --to=dev@example.com HEAD~1",
        "git -C code/shop send-email --to=dev@example.com 0001.patch",
        "git --no-pager -C code/shop send-email --to=dev@example.com 0001.patch",
      ])
        expect((await said(line)).says, line).toBe("asks");
    });
  });
  it("is as before where nobody can answer", { timeout: 30_000 }, async () => {
    for (const line of ["git commit --amend -m x", "git config user.name Bob"])
      expect((await said(`cd code/shop && ${line}`, { nobody: true })).says).toBe("runs");
  });
});
