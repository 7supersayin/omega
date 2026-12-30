/** Real git repositories in a temporary folder, with real worktrees. No model and no network. */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tellSavedSwarmWork } from "../chat/background-runtime.js";
import { backgroundWorktreesOf } from "../chat/background-worktrees.js";
import type { ChatConfirmRequest } from "../chat/types.js";
import {
  decideSocietyWorktrees,
  saveOrphanedSocietyWorktrees,
  type SettleSocietyWorktreesInput,
  type SocietyWorktreeLane,
  type SocietyWorktreeNews,
  type SocietyWorktreePart,
  type SocietyWorktrees,
  startSocietyWorktrees,
  type StartSocietyWorktreesInput,
  whyNoSocietyWorktrees,
} from "./society-worktrees.js";

// Each test starts some hundred git processes, and a busy machine takes its time for them.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 30_000 });

let home: string;
let repo: string;

const git = (...args: string[]): string => gitIn(repo, ...args);
const gitIn = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const put = (root: string, file: string, text: string | Buffer): void => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (root: string, file: string): string => readFileSync(path.join(root, file), "utf8");
const lines = (...changed: [number, string][]): string =>
  Array.from(
    { length: 30 },
    (_, at) => changed.find(([line]) => line === at)?.[1] ?? `line ${at}`,
  ).join("\n") + "\n";

/** All that is the person's own in the repository, to compare before and after. */
const personsOwn = (): Record<string, string> => ({
  head: git("rev-parse", "HEAD"),
  on: git("symbolic-ref", "HEAD"),
  branches: git(
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    "refs/heads",
    "refs/tags",
    "refs/stash",
  )
    .split("\n")
    .filter((one) => !one.startsWith("refs/heads/omega/chat/"))
    .join("\n"),
  index: git("ls-files", "--stage"),
});
const swarmBranches = (): string[] =>
  git("for-each-ref", "--format=%(refname:short)", "refs/heads/omega/chat/")
    .split("\n")
    .filter(Boolean);
const worktreesInGit = (): string[] =>
  git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((one) => one.startsWith("worktree "))
    .slice(1);
const swarmFolders = (): string[] => {
  const all = backgroundWorktreesOf(git("rev-parse", "--show-toplevel"));
  return existsSync(all) ? readdirSync(all) : [];
};

const writer = (id: string, more: Partial<SocietyWorktreePart> = {}): SocietyWorktreePart => ({
  id,
  writes: true,
  ...more,
});
const yes = async (): Promise<boolean> => true;
const start = async (
  parts: readonly SocietyWorktreePart[],
  more: Partial<StartSocietyWorktreesInput> = {},
): Promise<SocietyWorktrees> =>
  startSocietyWorktrees({
    workspaceRoot: repo,
    parts,
    keepsCommandsOutOf: () => true,
    ...more,
  });
/** A door that opens when `count` have come to it: so many work at the same moment. */
function together(count: number): () => Promise<void> {
  let open = (): void => {};
  const all = new Promise<void>((resolve) => (open = resolve));
  let here = 0;
  return async () => {
    here += 1;
    if (here === count) open();
    await all;
  };
}
const inEach = async (
  swarm: SocietyWorktrees,
  work: Record<string, (lane: SocietyWorktreeLane) => void | Promise<void>>,
): Promise<void> => {
  await Promise.all(
    Object.entries(work).map(([id, one]) =>
      swarm.inWorktree(id, async (lane) => {
        if (lane === undefined) throw new Error(`${id} got no worktree`);
        await one(lane);
      }),
    ),
  );
};

beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-swarm-worktrees-")));
  repo = path.join(home, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Person");
  git("config", "user.email", "person@example.invalid");
  put(repo, "shared.txt", lines());
  put(repo, "src/old.js", "old\n");
  put(repo, ".gitignore", "node_modules\ndist\n");
  git("add", "-A");
  git("commit", "-qm", "first");
});
afterEach(() => {
  rmSync(backgroundWorktreesOf(git("rev-parse", "--show-toplevel")), {
    recursive: true,
    force: true,
  });
  rmSync(home, { recursive: true, force: true });
});

describe("who gets a worktree", () => {
  const reads = { writes: false };
  const writes = { writes: true };
  it.each([
    ["two agents that write", { parts: [writes, writes, reads] }, "per-agent"],
    ["one agent that writes alone", { parts: [writes, reads] }, "shared"],
    ["one beside another swarm that writes", { parts: [writes], otherWriters: 1 }, "per-agent"],
    ["one that asks for it", { parts: [{ writes: true, ownWorktree: true }] }, "per-agent"],
    ["agents that only read", { parts: [reads, reads], otherWriters: 3 }, "none"],
    ["one, when each shall have one", { policy: "per-agent", parts: [writes] }, "per-agent"],
    ["two that shall share", { policy: "shared", parts: [writes, writes] }, "shared"],
    ["two where it is switched off", { policy: "none", parts: [writes, writes] }, "none"],
    ["two without a repository", { parts: [writes, writes], whyNot: "no git" }, "shared"],
  ] as const)("%s", (_name, input, kind) => {
    expect(decideSocietyWorktrees(input).kind).toBe(kind);
  });
});

describe("agents that write at the same time", () => {
  it("each work in a worktree of their own and come together in the folder with every byte", async () => {
    const before = personsOwn();
    const bytes = Buffer.from([0, 255, 254, 13, 10, 0, 195, 40, 10]);
    const swarm = await start([
      writer("renderer"),
      writer("physics"),
      writer("ai"),
      { id: "reviewer", writes: false },
    ]);
    const allHere = together(3);
    const seen: SocietyWorktreeLane[] = [];
    await inEach(swarm, {
      renderer: async (lane) => {
        seen.push(lane);
        put(lane.root, "src/renderer.js", "draw\n");
        put(lane.root, "assets/sprite.bin", bytes);
        await allHere();
        expect(readdirSync(path.join(lane.root, "src")).sort()).toEqual(["old.js", "renderer.js"]);
      },
      physics: async (lane) => {
        seen.push(lane);
        put(lane.root, "src/physics.js", "fall\n");
        put(lane.root, "run.sh", "#!/bin/sh\n");
        chmodSync(path.join(lane.root, "run.sh"), 0o755);
        symlinkSync("src/physics.js", path.join(lane.root, "latest.js"));
        await allHere();
        expect(existsSync(path.join(lane.root, "src/renderer.js"))).toBe(false);
      },
      ai: async (lane) => {
        seen.push(lane);
        rmSync(path.join(lane.root, "src/old.js"));
        put(lane.root, "name with spaces é.txt", "ok\n");
        await allHere();
      },
    });
    expect(new Set(seen.map((lane) => lane.worktreePath)).size).toBe(3);
    expect(new Set(seen.map((lane) => lane.branch)).size).toBe(3);
    // Nothing has come into the folder yet.
    expect(git("status", "--porcelain")).toBe("");
    expect(swarm.onDisk()).toEqual({ now: 0, most: 3 });

    const cards: ChatConfirmRequest[] = [];
    const outcome = await swarm.settle({ confirm: async (card) => cards.push(card) > 0 });

    expect(outcome.merged).toEqual(["renderer", "physics", "ai"]);
    expect(outcome.added).toEqual([
      "assets/sprite.bin",
      "latest.js",
      "name with spaces é.txt",
      "run.sh",
      "src/physics.js",
      "src/renderer.js",
    ]);
    expect(outcome.deleted).toEqual(["src/old.js"]);
    expect(outcome.conflicts).toEqual([]);
    expect(outcome.diffStat).toContain("7 files changed");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.detail).toContain("src/renderer.js");
    expect(readFileSync(path.join(repo, "assets/sprite.bin")).equals(bytes)).toBe(true);
    expect(lstatSync(path.join(repo, "run.sh")).mode & 0o111).not.toBe(0);
    expect(readlinkSync(path.join(repo, "latest.js"))).toBe("src/physics.js");
    expect(existsSync(path.join(repo, "src/old.js"))).toBe(false);
    // The person's own things are as they were, and nothing is left over.
    expect(personsOwn()).toEqual(before);
    expect(swarmBranches()).toEqual([]);
    expect(worktreesInGit()).toEqual([]);
    await expect.poll(swarmFolders).toEqual([]);
  });

  it("joins changes to different places of one file", async () => {
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => put(lane.root, "shared.txt", lines([2, "from a"])),
      b: (lane) => put(lane.root, "shared.txt", lines([25, "from b"])),
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["a", "b"]);
    expect(read(repo, "shared.txt")).toBe(lines([2, "from a"], [25, "from b"]));
  });

  it("begin from what the person has not committed, and leave that as it is", async () => {
    put(repo, "shared.txt", lines([10, "the person's own"]));
    put(repo, "notes.txt", "not committed\n");
    put(repo, "staged.txt", "staged\n");
    git("add", "staged.txt");
    const before = personsOwn();
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => {
        expect(read(lane.root, "notes.txt")).toBe("not committed\n");
        put(lane.root, "shared.txt", lines([10, "the person's own"], [20, "from a"]));
      },
      b: (lane) => put(lane.root, "b.txt", "b\n"),
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.changed).toEqual(["shared.txt"]);
    expect(read(repo, "shared.txt")).toBe(lines([10, "the person's own"], [20, "from a"]));
    expect(read(repo, "notes.txt")).toBe("not committed\n");
    expect(personsOwn()).toEqual(before);
  });

  it("give none to an agent that only reads", async () => {
    const swarm = await start([
      { id: "researcher", writes: false },
      { id: "reviewer", writes: false },
    ]);
    const lanes: unknown[] = [];
    for (const id of ["researcher", "reviewer"])
      await swarm.inWorktree(id, async (lane) => lanes.push(lane));
    expect(lanes).toEqual([undefined, undefined]);
    expect(swarm.onDisk().most).toBe(0);
    expect(worktreesInGit()).toEqual([]);
    expect(swarmBranches()).toEqual([]);
    expect(swarmFolders()).toEqual([]);
    expect((await swarm.settle({ confirm: yes })).members).toEqual([]);
  });

  it("have the installed packages, and never bring the link to them in", async () => {
    put(repo, ".gitignore", "node_modules/\n");
    git("commit", "-qam", "ignore only the folder");
    put(repo, "node_modules/lib/index.js", "lib\n");
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => {
        expect(read(lane.root, "node_modules/lib/index.js")).toBe("lib\n");
        put(lane.root, "a.txt", "a\n");
      },
      b: () => undefined,
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect([outcome.added, outcome.changed, outcome.deleted]).toEqual([["a.txt"], [], []]);
    expect(read(repo, "node_modules/lib/index.js")).toBe("lib\n");
    expect(lstatSync(path.join(repo, "node_modules")).isSymbolicLink()).toBe(false);
  });
});

describe("a conflict", () => {
  const bothChange = async (
    more: Partial<StartSocietyWorktreesInput> = {},
  ): Promise<SocietyWorktrees> => {
    const swarm = await start([writer("left"), writer("right"), writer("other")], more);
    await inEach(swarm, {
      left: (lane) => put(lane.root, "shared.txt", lines([5, "from left"])),
      right: (lane) => {
        put(lane.root, "shared.txt", lines([5, "from right"]));
        put(lane.root, "right-only.txt", "right\n");
      },
      other: (lane) => put(lane.root, "other.txt", "other\n"),
    });
    return swarm;
  };

  it("keeps both sides whole, brings neither in, and does not hold the others back", async () => {
    const swarm = await bothChange();
    const outcome = await swarm.settle({ confirm: yes });

    expect(outcome.merged).toEqual(["other"]);
    expect(read(repo, "shared.txt")).toBe(lines());
    expect(existsSync(path.join(repo, "right-only.txt"))).toBe(false);
    expect(read(repo, "other.txt")).toBe("other\n");
    expect(outcome.conflicts).toEqual([
      {
        paths: ["shared.txt"],
        parts: ["left", "right"],
        withFolder: false,
        why: "the same lines were changed in two ways",
      },
    ]);
    expect(outcome.kept.map(({ part }) => part)).toEqual(["left", "right"]);
    expect(outcome.status).toContain("In conflict: shared.txt");
    for (const { part, branch, worktreePath, patch } of outcome.kept) {
      const text = lines([5, `from ${part}`]);
      // Three times: in the worktree, on the branch, and as a patch on what the agent began from.
      expect(read(worktreePath!, "shared.txt")).toBe(text);
      expect(`${git("show", `${branch}:shared.txt`)}\n`).toBe(text);
      const again = path.join(home, `again-${part}`);
      execFileSync("git", ["clone", "-q", repo, again]);
      gitIn(again, "apply", patch!);
      expect(read(again, "shared.txt")).toBe(text);
    }
    expect(outcome.members.map(({ partId, worktree }) => [partId, worktree.state])).toEqual([
      ["left", "conflict"],
      ["right", "conflict"],
      ["other", "merged"],
    ]);
    // The worktrees may be cleaned away: the branches have everything.
    for (const { worktreePath } of outcome.kept)
      rmSync(worktreePath!, { recursive: true, force: true });
    git("worktree", "prune");
    expect(git("show", `${outcome.kept[1]!.branch}:right-only.txt`)).toBe("right");
  });

  it("in one place holds back only the parts that are in it, also when there are several", async () => {
    const pairs = ["one", "two", "three"];
    const swarm = await start([
      ...pairs.flatMap((name) => [writer(`${name}-a`), writer(`${name}-b`)]),
      writer("near"),
      writer("alone"),
    ]);
    await inEach(swarm, {
      ...Object.fromEntries(
        pairs.flatMap((name) =>
          ["a", "b"].map((side) => [
            `${name}-${side}`,
            (lane: SocietyWorktreeLane) => put(lane.root, `${name}.txt`, `${side}\n`),
          ]),
        ),
      ),
      near: (lane) => put(lane.root, "shared.txt", lines([4, "near"])),
      alone: (lane) => put(lane.root, "alone.txt", "alone\n"),
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["near", "alone"]);
    expect(outcome.conflicts.map(({ paths, parts }) => [paths, parts])).toEqual(
      pairs.map((name) => [[`${name}.txt`], [`${name}-a`, `${name}-b`]]),
    );
    expect(git("status", "--porcelain").split("\n").sort()).toEqual([
      "?? alone.txt",
      "M shared.txt",
    ]);
  });

  it("is found in the same way whoever was done first", async () => {
    const results: unknown[] = [];
    for (const order of [
      ["left", "right"],
      ["right", "left"],
    ]) {
      const swarm = await start([writer("left"), writer("right")]);
      for (const id of order)
        await swarm.inWorktree(id, async (lane) => put(lane!.root, "shared.txt", lines([5, id])));
      const { conflicts, merged } = await swarm.settle({ confirm: yes });
      results.push({ conflicts, merged });
    }
    expect(results[0]).toEqual(results[1]);
  });

  it("with what the person changed meanwhile keeps the person's version", async () => {
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => put(lane.root, "shared.txt", lines([5, "from a"])),
      b: (lane) => put(lane.root, "b.txt", "b\n"),
    });
    put(repo, "shared.txt", lines([5, "from the person"]));
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["b"]);
    expect(outcome.conflicts).toMatchObject([
      { paths: ["shared.txt"], parts: ["a"], withFolder: true },
    ]);
    expect(read(repo, "shared.txt")).toBe(lines([5, "from the person"]));
    expect(read(outcome.kept[0]!.worktreePath!, "shared.txt")).toBe(lines([5, "from a"]));
  });

  it.each([
    [
      "one deletes what the other changes",
      (root: string) => rmSync(path.join(root, "shared.txt")),
      (root: string) => put(root, "shared.txt", lines([1, "x"])),
    ],
    [
      "both make the same new file",
      (root: string) => put(root, "new.txt", "one\n"),
      (root: string) => put(root, "new.txt", "two\n"),
    ],
    [
      "one makes a folder where the other makes a file",
      (root: string) => put(root, "thing", "file\n"),
      (root: string) => put(root, "thing/in.txt", "in\n"),
    ],
    [
      "both change a file that is no text",
      (root: string) => put(root, "src/old.js", Buffer.from([0, 1])),
      (root: string) => put(root, "src/old.js", Buffer.from([0, 2])),
    ],
  ])("is also: %s", async (_name, one, other) => {
    const swarm = await start([writer("one"), writer("other")]);
    await inEach(swarm, { one: (lane) => one(lane.root), other: (lane) => other(lane.root) });
    const before = git("status", "--porcelain");
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual([]);
    expect(outcome.kept.map(({ part }) => part)).toEqual(["one", "other"]);
    expect(git("status", "--porcelain")).toBe(before);
  });

  it("is told to the agent that puts the parts together, and what it settles comes in", async () => {
    const swarm = await start([
      writer("left"),
      writer("right"),
      writer("join", { dependsOn: ["left", "right"] }),
    ]);
    await inEach(swarm, {
      left: (lane) => put(lane.root, "shared.txt", lines([5, "from left"])),
      right: (lane) => put(lane.root, "shared.txt", lines([5, "from right"])),
    });
    await inEach(swarm, {
      join: (lane) => {
        expect(lane.note).toContain("changed the same lines");
        const branches = [...lane.note.matchAll(/omega\/chat\/\S+/gu)]
          .map(([name]) => name)
          .filter((name) => /\/(?:left|right)-/u.test(name));
        expect(branches).toHaveLength(2);
        const as = ["-c", "user.name=x", "-c", "user.email=x@example.invalid"];
        gitIn(lane.root, ...as, "merge", "-q", "--no-edit", branches[0]!);
        expect(() => gitIn(lane.root, ...as, "merge", "-q", "--no-edit", branches[1]!)).toThrow();
        put(lane.root, "shared.txt", lines([5, "from left and right"]));
        gitIn(lane.root, "add", "-A");
        gitIn(lane.root, ...as, "commit", "-qm", "both");
      },
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.conflicts).toEqual([]);
    expect(outcome.merged).toEqual(["left", "right", "join"]);
    expect(read(repo, "shared.txt")).toBe(lines([5, "from left and right"]));
    expect(swarmBranches()).toEqual([]);
  });
});

describe("a part that depends on others", () => {
  it("begins from their work", async () => {
    const swarm = await start([writer("a"), writer("b"), writer("c", { dependsOn: ["a", "b"] })]);
    await inEach(swarm, {
      a: (lane) => put(lane.root, "a.txt", "a\n"),
      b: (lane) => put(lane.root, "shared.txt", lines([5, "from b"])),
    });
    await inEach(swarm, {
      c: (lane) => {
        expect(read(lane.root, "a.txt")).toBe("a\n");
        put(lane.root, "shared.txt", lines([5, "from b, and c"]));
      },
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["a", "b", "c"]);
    expect(read(repo, "shared.txt")).toBe(lines([5, "from b, and c"]));
  });

  it("stays out with the part that it was built on", async () => {
    const swarm = await start([writer("a"), writer("rival"), writer("c", { dependsOn: ["a"] })]);
    await inEach(swarm, {
      a: (lane) => put(lane.root, "shared.txt", lines([5, "a"])),
      rival: (lane) => put(lane.root, "shared.txt", lines([5, "rival"])),
    });
    await inEach(swarm, { c: (lane) => put(lane.root, "c.txt", "c\n") });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual([]);
    expect(outcome.kept.map(({ part }) => part)).toEqual(["a", "rival", "c"]);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("show", `${outcome.kept[2]!.branch}:c.txt`)).toBe("c");
  });
});

describe("the files of a part", () => {
  it("come in, and what its commands left beside them stays on its branch", async () => {
    const swarm = await start([
      writer("a", { files: ["src/a.js", "dist/a.out"] }),
      writer("b", { files: ["src/b"] }),
    ]);
    await inEach(swarm, {
      a: (lane) => {
        put(lane.root, "src/a.js", "a\n");
        put(lane.root, "dist/a.out", "git ignores it, and the part was to write it\n");
        put(lane.root, "package-lock.json", "a\n");
      },
      b: (lane) => {
        put(lane.root, "src/b/one.js", "1\n");
        put(lane.root, "package-lock.json", "b\n");
      },
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["a", "b"]);
    expect(outcome.added).toEqual(["dist/a.out", "src/a.js", "src/b/one.js"]);
    expect(outcome.leftOut.map(({ part, paths }) => [part, paths])).toEqual([
      ["a", ["package-lock.json"]],
      ["b", ["package-lock.json"]],
    ]);
    const [branch] = swarmBranches().filter((name) => name.includes("/a-"));
    expect(git("show", `${branch}:package-lock.json`)).toBe("a");
  });

  it("are refused as a whole when one of them may not come in", async () => {
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => {
        put(lane.root, "ok.js", "ok\n");
        put(lane.root, ".husky/pre-commit", "sh\n");
      },
      b: (lane) => put(lane.root, "b.js", "b\n"),
    });
    const outcome = await swarm.settle({
      confirm: yes,
      refuses: (file) => (file.startsWith(".husky/") ? "it would start by itself" : undefined),
    });
    expect(outcome.merged).toEqual(["b"]);
    expect(outcome.kept).toMatchObject([
      { part: "a", why: "it would start by itself in .husky/pre-commit" },
    ]);
  });
});

describe("nothing is written without a yes", () => {
  const twoDone = async (): Promise<SocietyWorktrees> => {
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => put(lane.root, "a.txt", "a\n"),
      b: (lane) => put(lane.root, "shared.txt", lines([5, "b"])),
    });
    return swarm;
  };
  it.each([
    ["the person says no", { confirm: async () => false }, "it was not approved"],
    [
      "the question fails",
      { confirm: async () => Promise.reject(new Error("closed")) },
      "it was not approved",
    ],
    ["nobody can be asked", {}, "nobody could be asked"],
    ["the swarm was stopped", { confirm: yes, stopped: true }, "the swarm was stopped"],
  ] as [string, SettleSocietyWorktreesInput, string][])("when %s", async (_name, input, why) => {
    const before = personsOwn();
    const outcome = await (await twoDone()).settle(input);
    expect(outcome.approved).toBe(false);
    expect(outcome.merged).toEqual([]);
    expect(outcome.status).toContain(why);
    expect(git("status", "--porcelain")).toBe("");
    expect(personsOwn()).toEqual(before);
    // One branch has all of it.
    expect(swarmBranches()).toEqual([outcome.joinedBranch]);
    expect(git("show", `${outcome.joinedBranch}:a.txt`)).toBe("a");
    expect(git("show", `${outcome.joinedBranch}:shared.txt`)).toContain("\nb\n");
  });

  it("when a file changes while the question is open", async () => {
    const swarm = await twoDone();
    const outcome = await swarm.settle({
      confirm: async () => {
        put(repo, "shared.txt", lines([28, "the person"]));
        return true;
      },
    });
    expect(outcome.approved).toBe(false);
    expect(outcome.status).toContain("changed at these files while the question was open");
    expect(read(repo, "shared.txt")).toBe(lines([28, "the person"]));
    expect(existsSync(path.join(repo, "a.txt"))).toBe(false);
    expect(git("show", `${outcome.joinedBranch}:a.txt`)).toBe("a");
  });

  it("through a link that leads out of the folder", async () => {
    put(repo, "lib/one.js", "1\n");
    git("add", "-A");
    git("commit", "-qm", "lib");
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => put(lane.root, "lib/one.js", "from a\n"),
      b: (lane) => put(lane.root, "b.txt", "b\n"),
    });
    const outside = path.join(home, "outside");
    put(outside, "one.js", "somebody else's\n");
    rmSync(path.join(repo, "lib"), { recursive: true });
    symlinkSync(outside, path.join(repo, "lib"));
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["b"]);
    expect(read(outside, "one.js")).toBe("somebody else's\n");
  });

  it("over a file that git ignores", async () => {
    put(repo, "dist/a.out", "the person's build\n");
    const swarm = await start([writer("a", { files: ["dist/a.out"] }), writer("b")]);
    await inEach(swarm, {
      a: (lane) => put(lane.root, "dist/a.out", "from a\n"),
      b: (lane) => put(lane.root, "b.txt", "b\n"),
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["b"]);
    expect(read(repo, "dist/a.out")).toBe("the person's build\n");
  });
});

describe("no work is lost", () => {
  it("of an agent that ends with an error or is stopped", async () => {
    const swarm = await start([writer("fails"), writer("stops"), writer("ok")]);
    const stop = new AbortController();
    await expect(
      swarm.inWorktree("fails", async (lane) => {
        put(lane!.root, "half.txt", "half\n");
        throw new Error("the model went away");
      }),
    ).rejects.toThrow("the model went away");
    await expect(
      swarm.inWorktree(
        "stops",
        async (lane) => {
          put(lane!.root, "stopped.txt", "so far\n");
          stop.abort();
          throw new Error("stopped");
        },
        { signal: stop.signal },
      ),
    ).rejects.toThrow("stopped");
    await inEach(swarm, { ok: (lane) => put(lane.root, "ok.txt", "ok\n") });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["ok"]);
    expect(git("status", "--porcelain")).toBe("?? ok.txt");
    expect(outcome.kept.map(({ part, why }) => [part, why])).toEqual([
      ["fails", "its agent ended with an error: the model went away"],
      ["stops", "its agent was stopped"],
    ]);
    expect(git("show", `${outcome.kept[0]!.branch}:half.txt`)).toBe("half");
    expect(git("show", `${outcome.kept[1]!.branch}:stopped.txt`)).toBe("so far");
  });

  it("of an agent that is asked a second time", async () => {
    const swarm = await start([writer("a"), writer("b")]);
    await swarm.inWorktree("a", async (lane) => put(lane!.root, "one.txt", "1\n"));
    await swarm.inWorktree("a", async (lane) => {
      expect(read(lane!.root, "one.txt")).toBe("1\n");
      put(lane!.root, "two.txt", "2\n");
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.added).toEqual(["one.txt", "two.txt"]);
    expect(swarmBranches()).toEqual([]);
  });

  it("that an agent committed itself, also on another branch", async () => {
    const swarm = await start([writer("a"), writer("b")]);
    const as = ["-c", "user.name=x", "-c", "user.email=x@example.invalid"];
    await inEach(swarm, {
      a: (lane) => {
        put(lane.root, "first.txt", "1\n");
        gitIn(lane.root, "add", "-A");
        gitIn(lane.root, ...as, "commit", "-qm", "mine");
        put(lane.root, "second.txt", "2\n");
      },
      b: (lane) => {
        gitIn(lane.root, "checkout", "-q", "--detach");
        put(lane.root, "third.txt", "3\n");
        gitIn(lane.root, "add", "-A");
        gitIn(lane.root, ...as, "commit", "-qm", "on no branch");
      },
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.added).toEqual(["first.txt", "second.txt", "third.txt"]);
  });

  it("of a repository inside the worktree, which no commit can hold", async () => {
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => {
        put(lane.root, "a.txt", "a\n");
        put(lane.root, "inner/x.txt", "x\n");
        gitIn(path.join(lane.root, "inner"), "init", "-q");
        gitIn(path.join(lane.root, "inner"), "add", "-A");
        gitIn(
          path.join(lane.root, "inner"),
          "-c",
          "user.name=x",
          "-c",
          "user.email=x@example.invalid",
          "commit",
          "-qm",
          "inner",
        );
      },
      b: () => undefined,
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.added).toEqual(["a.txt"]);
    expect(outcome.leftOut).toMatchObject([{ part: "a", paths: ["inner"] }]);
    const [kept] = outcome.kept;
    expect(read(kept!.worktreePath!, "inner/x.txt")).toBe("x\n");
  });

  it("when Omega ends in the middle", async () => {
    const swarm = await start([writer("a"), writer("b")]);
    let left: SocietyWorktreeLane | undefined;
    const never = swarm.inWorktree("a", async (lane) => {
      left = lane;
      put(lane!.root, "half.txt", "half\n");
      await new Promise(() => undefined);
    });
    void never;
    await expect
      .poll(() => left !== undefined && existsSync(path.join(left.root, "half.txt")))
      .toBe(true);
    // While its Omega runs, nobody else touches it.
    expect(await saveOrphanedSocietyWorktrees({ workspaceRoot: repo })).toEqual([]);
    expect(existsSync(left!.worktreePath)).toBe(true);
    const ended = execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(String(process.pid))"],
      { encoding: "utf8" },
    );
    put(path.dirname(left!.worktreePath), "owner.json", JSON.stringify({ pid: Number(ended) }));
    const saved = await saveOrphanedSocietyWorktrees({ workspaceRoot: repo });
    expect(saved).toEqual([{ branch: left!.branch, worktreePath: left!.worktreePath }]);
    expect(existsSync(left!.worktreePath)).toBe(false);
    expect(git("show", `${left!.branch}:half.txt`)).toBe("half");
    expect(await saveOrphanedSocietyWorktrees({ workspaceRoot: repo })).toEqual([]);
  });
});

describe("the next start of Omega", () => {
  it("saves what a swarm left that did not end, and tells the person on which branch", async () => {
    const swarm = await start([writer("a"), writer("b")]);
    let left: SocietyWorktreeLane | undefined;
    void swarm.inWorktree("a", async (lane) => {
      left = lane;
      put(lane!.root, "half.txt", "half\n");
      await new Promise(() => undefined);
    });
    await expect.poll(() => left !== undefined).toBe(true);
    const ended = execFileSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" });
    put(path.dirname(left!.worktreePath), "owner.json", JSON.stringify({ pid: Number(ended) }));
    const said: string[] = [];
    await tellSavedSwarmWork(repo, (text) => said.push(text), false);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(`is saved on ${left!.branch}.`);
    expect(git("show", `${left!.branch}:half.txt`)).toBe("half");
    // Nothing is said twice.
    await tellSavedSwarmWork(repo, (text) => said.push(text), true);
    expect(said).toHaveLength(1);
  });
});

describe("two swarms at the same time", () => {
  it("have worktrees of their own, and both come in", async () => {
    const [one, two] = await Promise.all([
      start([writer("a"), writer("b")]),
      start([writer("a"), writer("b")]),
    ]);
    expect(one.runId).not.toBe(two.runId);
    const allHere = together(4);
    const places = new Set<string>();
    const work = (name: string, line: number) => ({
      a: async (lane: SocietyWorktreeLane) => {
        places.add(lane.worktreePath);
        put(lane.root, `${name}.txt`, `${name}\n`);
        await allHere();
      },
      b: async (lane: SocietyWorktreeLane) => {
        places.add(lane.worktreePath);
        put(lane.root, "shared.txt", lines([line, name]));
        await allHere();
      },
    });
    await Promise.all([inEach(one, work("one", 3)), inEach(two, work("two", 23))]);
    expect(places.size).toBe(4);
    const outcomes = await Promise.all([
      one.settle({ confirm: yes }),
      two.settle({ confirm: yes }),
    ]);
    expect(outcomes.map(({ merged }) => merged)).toEqual([
      ["a", "b"],
      ["a", "b"],
    ]);
    expect(read(repo, "one.txt") + read(repo, "two.txt")).toBe("one\ntwo\n");
    expect(read(repo, "shared.txt")).toBe(lines([3, "one"], [23, "two"]));
    expect(swarmBranches()).toEqual([]);
  });

  it("isolate one writer as soon as the other swarm writes too", async () => {
    const one = await start([writer("only")]);
    expect(one.decision().kind).toBe("shared");
    const two = await start([writer("alone")]);
    expect(two.decision()).toMatchObject({
      kind: "per-agent",
      why: "another swarm writes in this repository",
    });
    await two.inWorktree("alone", async (lane) => expect(lane).toBeDefined());
    await two.settle({ confirm: yes });
    await one.settle({ confirm: yes });
    expect((await start([writer("later")])).decision().kind).toBe("shared");
  });
});

describe("a big swarm", () => {
  it("gives parts that join while it runs their worktrees, and never has more of them than agents that work", async () => {
    const atOnce = 6;
    const swarm = await start([writer("part-0"), writer("part-1")], { atOnce });
    const ids = Array.from({ length: 24 }, (_, at) => `part-${at}`);
    swarm.addParts(ids.slice(2, 12).map((id) => writer(id)));
    expect(() => swarm.addParts([writer("part-5")])).toThrow("has a part");
    const waiting = [...ids];
    let isAdded = false;
    await Promise.all(
      Array.from({ length: atOnce }, async () => {
        for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
          if (!isAdded && Number(id.slice(5)) >= 8) {
            isAdded = true;
            swarm.addParts(ids.slice(12).map((one) => writer(one)));
          }
          const own = id;
          await swarm.inWorktree(own, async (lane) =>
            put(lane!.root, `out/${own}.txt`, `${own}\n`),
          );
        }
      }),
    );
    expect(swarm.onDisk().now).toBe(0);
    expect(swarm.onDisk().most).toBeLessThanOrEqual(atOnce);
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(ids);
    expect(readdirSync(path.join(repo, "out"))).toHaveLength(24);
    for (const id of ids) expect(read(repo, `out/${id}.txt`)).toBe(`${id}\n`);
    expect(swarmBranches()).toEqual([]);
    expect(() => swarm.addParts([writer("late")])).toThrow("is over");
  });

  it("waits for a checkout to go when the disk has room for one only", async () => {
    let used = 0;
    const news: SocietyWorktreeNews[] = [];
    const swarm: SocietyWorktrees = await start([writer("a"), writer("b"), writer("c")], {
      // What always stays free, and three files of one block each and a half.
      space: async () => ({ bytes: used > 0 ? 0 : 512 * 1024 ** 2 + 20_000, files: undefined }),
      onChange: (one) => news.push(one),
    });
    used = swarm.onDisk().now;
    const work = async (id: string): Promise<void> => {
      await swarm.inWorktree(id, async (lane) => {
        used = 1;
        put(lane!.root, `${id}.txt`, id);
        await new Promise((done) => setTimeout(done, 30));
        used = 0;
      });
    };
    await Promise.all(["a", "b", "c"].map(work));
    expect(swarm.onDisk().most).toBe(1);
    expect((await swarm.settle({ confirm: yes })).merged).toEqual(["a", "b", "c"]);
    expect(
      news
        .filter(({ worktree }) => worktree.state === "working")
        .map(({ partId }) => partId)
        .sort(),
    ).toEqual(["a", "b", "c"]);
  });
});

describe("where no worktree can be made", () => {
  it.each([
    [
      "the folder is in no repository",
      (root: string) => rmSync(path.join(root, ".git"), { recursive: true }),
      "not in a git repository",
    ],
    [
      "the repository has no commit",
      (root: string) => {
        rmSync(path.join(root, ".git"), { recursive: true });
        gitIn(root, "init", "-q");
      },
      "no commit yet",
    ],
  ])("%s: the agents work as before", async (_name, change, why) => {
    const bare = path.join(home, "bare");
    execFileSync("git", ["clone", "-q", repo, bare]);
    change(bare);
    const swarm = await start([writer("a"), writer("b")], { workspaceRoot: bare });
    expect(swarm.decision()).toMatchObject({ kind: "shared", why: expect.stringContaining(why) });
    expect(await whyNoSocietyWorktrees(bare)).toContain(why);
    expect(await whyNoSocietyWorktrees(repo)).toBeUndefined();
    expect(await swarm.inWorktree("a", async (lane) => lane)).toBeUndefined();
    expect((await swarm.settle({ confirm: yes })).status).toBe(
      "No agent worked in a worktree of its own.",
    );
  });

  it("the disk is full: the agents work as before", async () => {
    const swarm = await start([writer("a"), writer("b")], {
      space: async () => ({ bytes: 1, files: undefined }),
    });
    expect(swarm.decision()).toMatchObject({
      kind: "shared",
      why: expect.stringContaining("not enough room"),
    });
    expect(worktreesInGit()).toEqual([]);
  });
});

describe("a folder inside of a repository", () => {
  it("is where the agents work, and nothing outside of it is written", async () => {
    put(repo, "app/index.js", "1\n");
    git("add", "-A");
    git("commit", "-qm", "app");
    const app = path.join(repo, "app");
    const swarm = await start([writer("a"), writer("b")], { workspaceRoot: app });
    await inEach(swarm, {
      a: (lane) => {
        expect(read(lane.root, "index.js")).toBe("1\n");
        put(lane.root, "a.js", "a\n");
      },
      b: (lane) => {
        put(lane.root, "b.js", "b\n");
        put(lane.root, "../outside.js", "out\n");
      },
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["a"]);
    expect(outcome.added).toEqual(["a.js"]);
    expect(outcome.kept).toMatchObject([
      { part: "b", why: expect.stringContaining("outside the open folder") },
    ]);
    expect(existsSync(path.join(repo, "outside.js"))).toBe(false);
  });
});

describe("a copy of the folder as the target", () => {
  it("gets the work, and the branches go only when the copy has arrived", async () => {
    for (const arrived of [true, false]) {
      const copy = path.join(home, `copy-${arrived}`);
      put(copy, "shared.txt", lines([28, "somebody in the copy"]));
      put(copy, "src/old.js", "old\n");
      const swarm = await start([writer("a"), writer("b")]);
      await inEach(swarm, {
        a: (lane) => put(lane.root, "shared.txt", lines([3, "a"])),
        b: (lane) => put(lane.root, "b.txt", "b\n"),
      });
      const outcome = await swarm.settle({ into: copy, confirm: yes });
      expect(outcome.merged).toEqual(["a", "b"]);
      expect(read(copy, "shared.txt")).toBe(lines([3, "a"], [28, "somebody in the copy"]));
      expect(git("status", "--porcelain")).toBe("");
      expect(swarmBranches()).toHaveLength(2);
      const branch = await swarm.landed(arrived);
      expect(swarmBranches()).toEqual(arrived ? [] : [branch]);
      if (!arrived) expect(git("show", `${branch}:b.txt`)).toBe("b");
    }
  });
});

describe("files that git stores in another form", () => {
  it("keep the line ends that they had", async () => {
    git("config", "core.autocrlf", "input");
    const returns = "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\n";
    put(repo, "windows.txt", returns);
    git("add", "-A");
    git("commit", "-qm", "windows");
    const swarm = await start([writer("a"), writer("b")]);
    await inEach(swarm, {
      a: (lane) => {
        put(lane.root, "new.txt", "x\r\ny\r\n");
        put(lane.root, "windows.txt", read(lane.root, "windows.txt").replace("one", "ONE"));
      },
      b: (lane) =>
        put(lane.root, "windows.txt", read(lane.root, "windows.txt").replace("seven", "SEVEN")),
    });
    const outcome = await swarm.settle({ confirm: yes });
    expect(outcome.merged).toEqual(["a", "b"]);
    expect(read(repo, "new.txt")).toBe("x\r\ny\r\n");
    expect(read(repo, "windows.txt")).toBe(returns.replace("one", "ONE").replace("seven", "SEVEN"));
  });
});
