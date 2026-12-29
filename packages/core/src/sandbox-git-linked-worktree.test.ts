import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { storeOf } from "./git-store.js";
import { LocalSandbox, type LocalSandboxPolicy } from "./sandbox.js";
import { GIT_CHANGES, linkedRepository, policyForGitWork } from "./sandbox-git-work.js";
import { probeLinuxLandlock } from "./sandbox-linux-landlock.js";

// The kernel holds every command inside the open folder here: only the repository of a linked worktree is open beside it, and only
// for the git commands that a person was asked about.
const isHeldOnLinux = process.platform === "linux" && probeLinuxLandlock().ok;

let base: string;
let home: string;
let first: string;
let tree: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-git-linked-")));
  home = path.join(base, "home");
  first = path.join(base, "first");
  tree = path.join(base, "tree");
  mkdirSync(home);
  mkdirSync(first);
  writeFileSync(
    path.join(home, ".gitconfig"),
    '[user]\nname = Ada\nemail = ada@example.com\n[init]\ndefaultBranch = main\n[protocol "file"]\nallow = always\n',
  );
  git(first, "init", "-q");
  write(first, "a.txt", "one\n");
  git(first, "add", "-A");
  git(first, "commit", "-qm", "one");
  git(first, "branch", "other");
  git(first, "worktree", "add", "-q", "-b", "mine", tree);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function git(dir: string, ...args: string[]): string {
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  const { status, stdout, stderr } = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env,
  });
  if (status !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
  return stdout.trim();
}
function write(dir: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
}
const policy = (root: string): LocalSandboxPolicy => ({
  mode: "local",
  root,
  confineShell: "auto",
  env: { HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
  antiLeak: {
    forbiddenPaths: [".git", ".env"],
    ...{
      [Symbol.for("omega.sandbox.git-work")]: true,
      [Symbol.for("omega.sandbox.git-reads")]: () => () => undefined,
    },
  },
});
const shell = (line: string) => ({ command: "bash", args: ["-c", line] });
/** What the person is asked, and then what comes of the yes. */
async function afterYes(line: string, root = tree): Promise<string> {
  const box = new LocalSandbox(policy(root));
  try {
    const { refusal, unresolved } = await box.inspectCommand(shell(line));
    expect(refusal, line).toBeUndefined();
    expect(
      unresolved.some(({ detail }) => detail.startsWith(GIT_CHANGES)),
      line,
    ).toBe(true);
    const { exitCode, stdout, stderr } = await box.run(shell(line));
    expect(exitCode, `${line}: ${stderr}`).toBe(0);
    return stdout;
  } finally {
    await box.dispose();
  }
}

describe.runIf(process.platform === "darwin" || isHeldOnLinux)(
  "git in a linked worktree, where commands are held in the open folder",
  { timeout: 60_000 },
  () => {
    it("git add stages a file", async () => {
      write(tree, "a.txt", "two\n");
      await afterYes("git add a.txt");
      expect(git(tree, "diff", "--cached", "--name-only")).toBe("a.txt");
      expect(git(first, "diff", "--cached", "--name-only")).toBe("");
    });

    it("git commit makes a commit on the branch of the worktree", async () => {
      write(tree, "a.txt", "two\n");
      await afterYes("git add a.txt && git commit -qm second");
      write(tree, "a.txt", "three\n");
      await afterYes("git commit -qam third");
      expect(git(first, "log", "--format=%s", "mine")).toBe("third\nsecond\none");
      expect(git(first, "log", "--format=%s", "main")).toBe("one");
    });

    it("git stash puts changes aside, and pop brings them back", async () => {
      write(tree, "a.txt", "two\n");
      await afterYes("git stash");
      expect(readFileSync(path.join(tree, "a.txt"), "utf8")).toBe("one\n");
      expect(git(first, "stash", "list")).toContain("WIP on mine");
      await afterYes("git stash pop");
      expect(readFileSync(path.join(tree, "a.txt"), "utf8")).toBe("two\n");
      expect(git(first, "stash", "list")).toBe("");
    });

    it("git switch goes to another branch and to a new one", async () => {
      await afterYes("git switch other");
      expect(git(tree, "branch", "--show-current")).toBe("other");
      await afterYes("git switch -c fresh");
      expect(git(tree, "branch", "--show-current")).toBe("fresh");
      expect(git(first, "branch", "--show-current")).toBe("main");
    });

    it("opens the repository for git alone: any other command is held in the folder as before", async () => {
      const { own, common } = {
        own: path.join(first, ".git/worktrees/tree"),
        common: path.join(first, ".git"),
      };
      const box = new LocalSandbox(policy(tree));
      try {
        for (const place of [`${common}/x`, `${own}/x`, `${first}/x`, `${base}/x`]) {
          await box.run({ command: "touch", args: [place] }).catch(() => undefined);
          expect(existsSync(place), place).toBe(false);
        }
        // Beside git in one line, before it and after it.
        write(tree, "a.txt", "two\n");
        write(tree, "put.sh", `touch ${common}/x ${own}/x ${first}/x\n`);
        const { exitCode } = await box.run(shell("sh put.sh; git add a.txt && sh put.sh"));
        expect(exitCode).not.toBe(0);
        expect(git(tree, "diff", "--cached", "--name-only")).toBe("a.txt");
        for (const place of [`${common}/x`, `${own}/x`, `${first}/x`])
          expect(existsSync(place), place).toBe(false);
        expect(box.describeConfinement().shell.writableRoots).not.toContain(common);
      } finally {
        await box.dispose();
      }
    });

    it("starts no hook of the repository, and lets git write no file of the other checkout", async () => {
      write(first, ".git/hooks/pre-commit", `#!/bin/sh\ntouch ${first}/hooked\n`);
      chmodSync(path.join(first, ".git/hooks/pre-commit"), 0o755);
      write(tree, "a.txt", "two\n");
      await afterYes("git commit -qam second");
      expect(existsSync(path.join(first, "hooked"))).toBe(false);
      const { antiLeak, ...rest } = policyForGitWork(
        policy(tree),
        tree,
        false,
        linkedRepository(policy(tree), tree),
      );
      const box = new LocalSandbox({ ...rest, antiLeak: antiLeak! });
      try {
        await box.run({ command: "touch", args: [path.join(first, "x")] }).catch(() => undefined);
        expect(existsSync(path.join(first, "x"))).toBe(false);
      } finally {
        await box.dispose();
      }
    });

    it("stays closed for a submodule and for a worktree that the repository does not name", async () => {
      const whole = path.join(base, "whole");
      git(base, "init", "-q", whole);
      git(whole, "submodule", "add", "-q", first, "lib");
      const copy = path.join(base, "copy");
      write(copy, ".git", readFileSync(path.join(tree, ".git"), "utf8"));
      for (const root of [path.join(whole, "lib"), copy]) {
        write(root, "a.txt", "two\n");
        const box = new LocalSandbox(policy(root));
        for (const line of [
          "git add a.txt",
          "git commit -qam x",
          "git stash",
          "git switch -c new",
        ]) {
          const { refusal } = await box.inspectCommand(shell(line));
          expect(refusal, `${root}: ${line}`).toContain("Sandbox command is refused: ");
          await expect(box.run(shell(line)), line).rejects.toThrow("Sandbox command is refused: ");
        }
        await box.dispose();
      }
    });
  },
);

describe("the repository that git commands may write from a linked worktree", () => {
  const opened = (root: string, more: Partial<LocalSandboxPolicy> = {}) =>
    linkedRepository({ ...policy(root), ...more }, root);

  it("is the one that names the worktree, by its real path, and is added for git only", () => {
    const common = path.join(first, ".git");
    expect(opened(tree)).toBe(common);
    symlinkSync(tree, path.join(base, "link"));
    expect(opened(path.join(base, "link"))).toBe(common);
    const usual = { ...policy(tree), extraWritablePaths: ["/cache"] };
    expect(policyForGitWork(usual, tree, false, common).extraWritablePaths).toEqual([
      "/cache",
      common,
    ]);
    expect(policyForGitWork(usual, tree).extraWritablePaths).toEqual(["/cache"]);
    expect(usual.extraWritablePaths).toEqual(["/cache"]);
  });

  it("is none for an ordinary folder, for a store of its own and for a way that leads elsewhere", () => {
    expect(opened(first)).toBeUndefined();
    const apart = path.join(base, "apart");
    git(base, "init", "-q", `--separate-git-dir=${base}/store`, apart);
    expect(opened(apart)).toBeUndefined();
    // Moved by hand: the repository names the old place.
    const moved = path.join(base, "moved");
    renameSync(tree, moved);
    expect(opened(moved)).toBeUndefined();
  });

  it("is none when the open folder says itself that it is the place of a worktree", () => {
    const outer = path.join(base, "outer");
    const root = path.join(outer, "worktrees", "w");
    write(root, ".git", "gitdir: .\n");
    write(root, "gitdir", ".git\n");
    write(root, "commondir", "../..\n");
    write(root, "HEAD", "ref: refs/heads/main\n");
    expect(storeOf(root)).toMatchObject({ common: outer, isOurs: true });
    expect(opened(root)).toBeUndefined();
  });

  it("is none where the policy protects the repository, something in it or a folder around it", () => {
    for (const place of [first, path.join(first, ".git"), path.join(first, ".git/config")]) {
      expect(opened(tree, { antiLeak: { forbiddenPaths: [".git", place] } }), place).toBe(
        undefined,
      );
      expect(opened(tree, { antiLeak: { readOnlyPaths: [place] } }), place).toBe(undefined);
    }
    expect(opened(tree, { antiLeak: { readOnlyPaths: ["../first/a.txt"] } })).toBeDefined();
  });
});
