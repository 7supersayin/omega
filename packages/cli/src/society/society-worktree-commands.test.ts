/**
 * What the commands of an agent reach from its worktree: with the sandbox that the chat gives it, in a real repository. A worktree shares the
 * `.git` of the person's repository and links their installed packages, so only a kernel that keeps commands out of both makes it one's own.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LocalSandbox } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Here it is the real computer that answers.
vi.unmock("../chat/shell-confinement-posture.js");
import { commandsAreKeptOutOf } from "../chat/shell-confinement-posture.js";
import { chatSocietyMemberCopyTools } from "../chat/society-member-copies.js";
import { startSocietyWorktrees, type SocietyWorktreeLane } from "./society-worktrees.js";

let base: string;
let repo: string;
const git = (...args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
const put = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
};

beforeEach(() => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "lane-commands-")));
  repo = path.join(base, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Person");
  git("config", "user.email", "person@example.invalid");
  put(".gitignore", "node_modules\n");
  put("src/a.js", "a\n");
  git("add", "-A");
  git("commit", "-qm", "one");
  put("node_modules/dep/index.js", "dep\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

/** Two agents that write, side by side, each with the tools that the chat gives it. */
async function inLanes(
  work: (own: SocietyWorktreeLane, other: SocietyWorktreeLane) => Promise<void>,
): Promise<void> {
  const tools = chatSocietyMemberCopyTools({ workspaceRoot: repo, tools: [] });
  const swarm = await startSocietyWorktrees({
    workspaceRoot: repo,
    policy: "per-agent",
    parts: ["a", "b"].map((id) => ({ id, writes: true })),
    keepsCommandsOutOf: tools.keepsCommandsOutOf!,
  });
  await swarm.inWorktree("a", async (own) =>
    swarm.inWorktree("b", async (other) => work(own!, other!)),
  );
}

describe("the file tools of an agent in its worktree", () => {
  it("write and delete nothing through the link to the installed packages, nor in the shared repository", async () => {
    const swarm = await startSocietyWorktrees({
      workspaceRoot: repo,
      policy: "per-agent",
      // Also where the part itself names such a file.
      parts: [{ id: "a", writes: true, files: ["node_modules/dep/index.js"] }],
      keepsCommandsOutOf: () => true,
    });
    await swarm.inWorktree("a", async (own) => {
      const { root } = own!;
      expect(lstatSync(path.join(root, "node_modules")).isSymbolicLink()).toBe(true);
      const sandbox = (await chatSocietyMemberCopyTools({
        workspaceRoot: repo,
        tools: [],
      }).sandboxFor(root)) as LocalSandbox;
      const inside = "node_modules/dep/index.js";
      for (const file of [
        inside,
        path.join(root, inside),
        "node_modules/dep/new.js",
        path.join(repo, inside),
        path.join(repo, ".git/config"),
        ".git",
      ])
        await expect(sandbox.writeFile(file, "changed\n"), file).rejects.toThrow();
      await expect(sandbox.deleteFile(inside)).rejects.toThrow();
      await expect(sandbox.moveFile("src/a.js", "node_modules/dep/a.js")).rejects.toThrow();
      await sandbox.writeFile("src/mine.js", "mine\n");
      expect(readFileSync(path.join(root, "src/mine.js"), "utf8")).toBe("mine\n");
    });
    expect(readdirSync(path.join(repo, "node_modules/dep"))).toEqual(["index.js"]);
    expect(readFileSync(path.join(repo, "node_modules/dep/index.js"), "utf8")).toBe("dep\n");
  }, 60_000);
});

describe("the commands of an agent in its worktree", () => {
  it("change neither the shared repository, nor the installed packages, nor another agent's files, or there are none", async () => {
    const before = {
      config: readFileSync(path.join(repo, ".git/config"), "utf8"),
      hooks: readdirSync(path.join(repo, ".git/hooks")),
    };
    await inLanes(async (own, other) => {
      const link = path.join(own.root, "node_modules");
      if (!own.runsCommands) {
        // A computer without such a kernel: no command, and nothing that leads out of the checkout.
        expect(own.note).toContain("No commands run here");
        expect(existsSync(link)).toBe(false);
        return;
      }
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      const sandbox = await chatSocietyMemberCopyTools({
        workspaceRoot: repo,
        tools: [],
      }).sandboxFor(own.root);
      const writes = async (file: string): Promise<void> => {
        // Not by a name in the line, which a text guard could find.
        const env = { WHERE: Buffer.from(file).toString("base64") };
        await sandbox
          .run({
            command: "/bin/sh",
            args: ["-c", 'echo "[x]" >> "$(echo "$WHERE" | base64 -d)"; true'],
            env,
          })
          .catch(() => undefined);
      };
      await writes(path.join(own.root, "mine.txt"));
      expect(readFileSync(path.join(own.root, "mine.txt"), "utf8")).toBe("[x]\n");
      const gitFile = readFileSync(path.join(own.root, ".git"), "utf8");
      const ofLane = gitFile.replace(/^gitdir: /u, "").trim();
      for (const file of [
        path.join(repo, ".git/config"),
        path.join(repo, ".git/hooks/post-checkout"),
        path.join(ofLane, "config.worktree"),
        path.join(ofLane, "commondir"),
        path.join(own.root, ".git"),
        path.join(link, "dep/index.js"),
        path.join(repo, "node_modules/dep/index.js"),
        path.join(repo, "src/a.js"),
        path.join(other.root, "src/a.js"),
        path.join(other.root, ".git"),
      ])
        await writes(file);
      expect(readFileSync(path.join(own.root, ".git"), "utf8")).toBe(gitFile);
      expect(existsSync(path.join(ofLane, "config.worktree"))).toBe(false);
      expect(readFileSync(path.join(ofLane, "commondir"), "utf8")).not.toContain("[x]");
      expect(readFileSync(path.join(other.root, "src/a.js"), "utf8")).toBe("a\n");
      expect(readFileSync(path.join(other.root, ".git"), "utf8")).not.toContain("[x]");
    });
    expect(readFileSync(path.join(repo, ".git/config"), "utf8")).toBe(before.config);
    expect(readdirSync(path.join(repo, ".git/hooks"))).toEqual(before.hooks);
    expect(readFileSync(path.join(repo, "node_modules/dep/index.js"), "utf8")).toBe("dep\n");
    expect(readFileSync(path.join(repo, "src/a.js"), "utf8")).toBe("a\n");
  }, 60_000);

  it("are not there when the person has switched the confinement off", async () => {
    vi.stubEnv("OMEGA_SHELL_CONFINEMENT", "off");
    await inLanes(async (own) => {
      expect(own.runsCommands).toBe(false);
      expect(existsSync(path.join(own.root, "node_modules"))).toBe(false);
    });
  }, 60_000);

  it("get no installed packages that are only a link to another place", async () => {
    const elsewhere = path.join(base, "elsewhere");
    mkdirSync(elsewhere);
    rmSync(path.join(repo, "node_modules"), { recursive: true });
    symlinkSync(elsewhere, path.join(repo, "node_modules"));
    put("packages/one/package.json", "{}\n");
    git("add", "packages");
    git("commit", "-qm", "two");
    put("packages/one/node_modules/dep/index.js", "own\n");
    const swarm = await startSocietyWorktrees({
      workspaceRoot: repo,
      policy: "per-agent",
      parts: [{ id: "a", writes: true }],
      keepsCommandsOutOf: () => true,
    });
    await swarm.inWorktree("a", async (lane) => {
      expect(existsSync(path.join(lane!.root, "node_modules"))).toBe(false);
      expect(lstatSync(path.join(lane!.root, "packages/one/node_modules")).isSymbolicLink()).toBe(
        true,
      );
    });
  }, 60_000);

  it("nobody who does not say so is taken to keep them in", async () => {
    const swarm = await startSocietyWorktrees({
      workspaceRoot: repo,
      policy: "per-agent",
      parts: [{ id: "a", writes: true }],
    });
    await swarm.inWorktree("a", async (lane) => {
      expect(lane!.runsCommands).toBe(false);
      expect(existsSync(path.join(lane!.root, "node_modules"))).toBe(false);
    });
  }, 60_000);
});

describe("whether a kernel keeps commands out of a place", () => {
  const sandbox = (shell: object | undefined): LocalSandbox =>
    ({ describeConfinement: () => ({ shell }) }) as unknown as LocalSandbox;
  const held = (more: object = {}): object => ({
    writeConfinement: "enforced",
    writableRoots: [path.join(repo, "src")],
    ...more,
  });
  const git_ = (): string[] => [path.join(repo, ".git")];

  it.each([
    ["linux", { mountNamespace: { enforced: true } }, true],
    // Landlock alone cannot keep `.git` in the folder that it opens.
    ["linux", { mountNamespace: { enforced: false } }, false],
    ["linux", {}, false],
    ["darwin", {}, true],
    ["darwin", { writeConfinement: "unenforced" }, false],
    ["win32", { writeConfinement: "unenforced", writableRoots: [] }, false],
  ] as const)("on %s with %j: %s", (platform, more, is) => {
    expect(commandsAreKeptOutOf(sandbox(held(more)), git_(), platform)).toBe(is);
  });

  it("is no where commands may write in a folder around it, also through a link, or where nobody knows", () => {
    const keeps = (shell: object | undefined, places = git_()): boolean =>
      commandsAreKeptOutOf(sandbox(shell), places, "darwin");
    expect(keeps(held({ writableRoots: [repo] }))).toBe(false);
    symlinkSync(repo, path.join(base, "way"));
    expect(keeps(held({ writableRoots: [path.join(base, "way")] }))).toBe(false);
    expect(keeps(held(), [...git_(), path.join(base, "not-there")])).toBe(false);
    expect(keeps(undefined)).toBe(false);
    expect(commandsAreKeptOutOf({} as LocalSandbox, git_(), "darwin")).toBe(false);
  });
});
