/** Which lines start without the stores of Omega, byte for byte, and that each finds the same files of the person as before. The lines run for real. */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBaselineBashTools, type Sandbox } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { laneSandbox } from "../society/member-copies-runtime.js";
import { passingOverOwnStores, withoutOwnStores } from "./own-stores.js";
import { withReplacedParts } from "./plain-command-line.js";
import { ReadRootSandbox } from "./read-root-sandbox.js";

const RUN = `run-00${"1".repeat(13)}-0a1b2c3d.jsonl`;
const STORED = [
  ".tool-output/1-shell-stdout-9b.txt",
  ".omega/chat-sessions.v2/records/one.json",
  ".omega/chat-sessions.v2/tool-output/chat-1/steps-0-a.jsonl",
  ".omega/chat-sessions.json",
  ".omega/chat-memory.json",
  ".omega/chat-memory.json.tombstones.json",
  `.omega/societies/crew/${RUN}`,
  ".omega/society-copies/r1/root/src/a.ts",
  ".omega/background-recovery/one.patch",
];
/** What people keep, also beside those stores. */
const THEIRS = [
  "src/a.ts",
  "src/my notes.txt",
  ".github/b.yml",
  "run-all.jsonl",
  "tool-output/c.txt",
  "chat-sessions/d.json",
  ".omega/agents/e.md",
  ".omega/skills/f/SKILL.md",
  ".omega/rules/g.md",
  ".omega/hooks.json",
  ".omega/society/roster.json",
  // Files of a project with the names of stores.
  "src/chat-sessions.json",
  "src/chat-sessions.json.ts",
  "src/chat-sessions.jsonl",
  "src/fixtures/chat-memory.json",
  "lib/chat-memory.json5",
  "src/society-copies/x.txt",
  "src/background-recovery/y.txt",
];
/** `grep` looks at the last name only, and a project can have a file of these names: so it reads them in `.omega` too. */
const NOT_BY_GREP = [
  ".omega/chat-sessions.json",
  ".omega/chat-memory.json",
  ".omega/chat-memory.json.tombstones.json",
  ".omega/society-copies/r1/root/src/a.ts",
  ".omega/background-recovery/one.patch",
];
let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-own-stores-")));
  for (const name of [...STORED, ...THEIRS]) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), `MARK <${name}>\n`);
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const changed = (line: string): string => withReplacedParts(line, withoutOwnStores(line, root));
const play = (line: string) => {
  const { stdout, stderr, status } = spawnSync("bash", ["-c", line], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    names: [...STORED, ...THEIRS].filter((name) => stdout.includes(`<${name}>`)),
    stderr,
    status,
  };
};
/** The `grep` itself walks through the folders. */
const regExpGrep = /^(?!git)(?!find).*grep -\S*r/u;
const hasRg = spawnSync("rg", ["--version"]).status === 0;

const GREP = `'--exclude-dir=.tool-output' '--exclude-dir=chat-sessions.v2' '--exclude=run-${"[0-9]".repeat(15)}-*.jsonl*'`;

describe("lines that pass over the stores", () => {
  it.each([
    "grep -rnI MARK .",
    "grep -rniE 'MARK|other' --include='*' .",
    "grep -rn MARK",
    "grep -rn -- MARK .",
    "grep -rn -e MARK -- .",
    "egrep -rn MARK .",
    "/usr/bin/grep -rn MARK .",
    "\\grep -rnI MARK .",
    "command grep -rnI MARK .",
    "timeout 20 grep -rn MARK .",
    "time grep -rnI MARK .",
    "LC_ALL=C grep -rnI MARK .",
    "env LC_ALL=C grep -rnI MARK .",
    "cd src && cd .. && grep -rnI MARK . | sort | head -40",
    "echo one; grep -rnI MARK . || echo none",
    'X=MARK; grep -rnI "$X" .',
    "grep -rnI MARK $PWD",
    "find . -type f | xargs grep -n MARK",
    "find . -type f -print0 | xargs -0 grep -Hn MARK",
    "find . -type f -not -path './.git/*' | grep -v node_modules | xargs -I{} grep -Hn MARK {}",
    "find . -maxdepth 9 -type f -exec grep -Hn MARK {} +",
    "find . -type f -exec grep -Hno 'MARK <.*' {} \\;",
    "find . \\( -name '*' -o -name '*.md' \\) -type f -exec grep -H MARK {} \\; | head -90",
    "find -type f | xargs grep MARK",
    "git grep --no-index -n MARK",
    "git grep --no-index -n -e MARK -- .",
    ...(hasRg ? ["rg -uu MARK .", "rg --hidden --no-ignore MARK", "rg -uuu -g '*' MARK ."] : []),
  ])("%s", (line) => {
    const [before, after] = [play(line), play(changed(line))];
    expect(before.names.some((name) => STORED.includes(name))).toBe(true);
    const stays = regExpGrep.test(line) ? NOT_BY_GREP : [];
    expect(after.names).toEqual(
      before.names.filter((name) => !STORED.includes(name) || stays.includes(name)),
    );
    // `xargs` cannot take the blank in a name, before and after.
    expect(after.names.length).toBeGreaterThanOrEqual(THEIRS.length - 1);
    if (!line.startsWith("time")) expect(after.stderr).toBe(before.stderr);
    expect(after.status).toBe(before.status);
  });

  it("start with these bytes", () => {
    expect(changed("find . -not -path '*/.tool-output/*' | xargs grep x")).toContain(
      "find . ! -path '*/.omeg[a]/chat-sessions.v2/*' ",
    );
    // What is searched for can have such a name.
    expect(changed('grep -rnI "chat-sessions.v2" .')).toBe(
      `grep -rnI ${GREP} "chat-sessions.v2" .`,
    );
    expect(changed("grep -rnI MARK . | head -5")).toBe(`grep -rnI ${GREP} MARK . | head -5`);
    expect(changed("grep -rnI a . ; grep -rnI 'b c' src")).toBe(
      `grep -rnI ${GREP} a . ; grep -rnI ${GREP} 'b c' src`,
    );
    expect(changed("rg -uu MARK")).toContain(
      "rg -uu --iglob '!**/.tool-output' --iglob '!**/.omeg[a]/chat-sessions.v2'",
    );
    expect(changed("git grep --no-index MARK | wc -l")).toContain(
      "git grep --no-index MARK ':(exclude,glob)**/.tool-output/**' ",
    );
    expect(changed("find . -maxdepth 3 -name '*.ts' -exec grep x {} +")).toContain(
      "find . -maxdepth 3 ! -path '*/.tool-output/*' ",
    );
  });
});

it("never excludes ordinary project folders like society-copies or background-recovery by basename in grep", () => {
  const line = "grep -rnI MARK .";
  const out = changed(line);
  expect(out).toContain("chat-sessions.v2");
  expect(out).not.toMatch(/society-copies|background-recovery/u);
  expect(play(out).names).toEqual(
    expect.arrayContaining([
      "src/chat-sessions.json",
      "src/fixtures/chat-memory.json",
      "lib/chat-memory.json5",
      "src/society-copies/x.txt",
      "src/background-recovery/y.txt",
    ]),
  );
});

it.each([
  // It searches no folder, or passes over the stores by itself.
  "grep MARK src/a.ts",
  "ls | grep MARK",
  "grep MARK *",
  "rg MARK",
  "rg MARK src",
  "git grep MARK",
  "git log --grep=x",
  // `find` does something else with its files, or only names them.
  "find . -type f",
  "find . -type f | wc -l; grep a b",
  "find . -name '*.log' -delete; grep a b",
  "find . -type f -exec rm {} + ; grep a b",
  "find . -type f | xargs rm; grep a b",
  "find . -type f -exec cp {} /tmp \\; -exec grep a {} +",
  "find . -name a -o -name b | xargs grep c",
  // Read to its end by the shell only.
  "for f in $(find . -type f); do grep x $f; done",
  "bash -c 'grep -rnI x .'",
  "grep -rnI `echo x` .",
  "grep() { echo no; }; grep -rnI x .",
  "echo 'grep -rnI x .'",
  "./grep -rnI x .",
  "sudo grep -rnI x .",
  // It names such a place itself.
  "grep -rnI x .tool-output",
  "grep -rnI x .omega/chat-sessions.v2/records",
  "find .omega/chat-sessions.v2 -type f | xargs grep x",
  "git grep --no-index x -- .tool-output",
  "cat > a.sh <<'E'\ngrep -rnI x .\nE",
])("%s starts as it was written", (line) => expect(changed(line)).toBe(line));

it.each([
  ["grep -rnI MARK .tool-output", STORED[0]],
  ["grep -rnI --regexp=MARK .tool-output", STORED[0]],
  ["grep -rnIeMARK .tool-output", STORED[0]],
  ["D=.tool-output; grep -rnI MARK $D", STORED[0]],
  ["grep -rnI MARK .tool*", STORED[0]],
  ["grep -rnI MARK .omega/chat*", STORED[1]],
  ["grep -rnI MARK .omega/societies/crew", STORED[6]],
  ["cd .tool-output && find $PWD -type f | xargs grep MARK", STORED[0]],
  ["cd .omega/chat-sessions.v2 && grep -rnI MARK .", STORED[1]],
  ["grep -rnI --include='chat-*' MARK .", STORED[4]],
  ["find -name 'chat-*' -type f | xargs grep MARK", STORED[4]],
  ["find . -name 'chat-*' -type f -exec grep MARK {} +", STORED[3]],
  ["grep -rnI MARK .omega/chat-sessions.v2/records", STORED[1]],
  ["grep -rnI MARK .omega/chat-sessions.v2", STORED[2]],
  ["grep -rnI MARK .omega/chat-memory.json", STORED[4]],
  ["find .tool-output -type f | xargs grep MARK", STORED[0]],
  ["find .omega/chat-sessions.v2 -type f -exec grep MARK {} +", STORED[1]],
  ["git grep --no-index MARK .tool-output", STORED[0]],
  ["grep -rnI MARK --include='chat-memory.json' .", STORED[4]],
  ["grep -rnI MARK $PWD/.tool-output", STORED[0]],
  ["find . -path './.omega/chat-sessions.v2/*' -type f | xargs grep MARK", STORED[1]],
  ...(hasRg
    ? [
        ["rg -uu MARK .omega/chat-sessions.v2/records", STORED[1]],
        ["rg -uu MARK .omega/societies/crew", STORED[6]],
        ["rg -uu MARK .omega/chat*", STORED[1]],
      ]
    : []),
] as [string, string][])("%s reads the place it names", (line, name) =>
  expect(play(changed(line)).names).toContain(name),
);

describe("Mac and Linux find options stay valid", () => {
  it("keeps Mac `find . -depth 1 ...` intact by inserting after the depth number", () => {
    const line = "find . -depth 1 -type f | xargs grep MARK";
    const out = changed(line);
    expect(out).toMatch(/^find \. -depth 1 ! -path /u);
    expect(out).not.toContain("-depth ! -path");
  });

  it("keeps GNU `find . -depth -type f ...` intact without swallowing -type", () => {
    const line = "find . -depth -type f -print0 | xargs -0 grep MARK";
    const out = changed(line);
    expect(out).toMatch(/^find \. -depth ! -path /u);
    const played = play(out);
    expect(played.status).toBe(0);
    expect(played.names).toContain("src/a.ts");
    expect(played.names).not.toContain(STORED[0]);
  });

  it("keeps Linux `find -D rates . ...` intact and runs cleanly", () => {
    const line = "find -D rates . -type f -print0 | xargs -0 grep MARK";
    const out = changed(line);
    expect(out).toMatch(/^find -D rates \. ! -path /u);
    const played = play(out);
    expect(played.status).toBe(0);
    expect(played.names).toContain("src/a.ts");
    expect(played.names).toContain("src/society-copies/x.txt");
    expect(played.names).not.toContain(STORED[0]);
    expect(played.names).not.toContain(STORED[1]);
  });
});

describe("ordinary project files with store-like names are not hidden", () => {
  it("grep finds src/society-copies and src/background-recovery when searching src or when .omega lacks them", () => {
    expect(play(changed("grep -rnI MARK src")).names).toEqual(
      expect.arrayContaining([
        "src/society-copies/x.txt",
        "src/background-recovery/y.txt",
        "src/chat-sessions.json",
        "src/fixtures/chat-memory.json",
      ]),
    );
    const plain = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-plain-proj-")));
    try {
      for (const name of [
        "src/chat-sessions.json",
        "fixtures/chat-memory.json",
        "lib/chat-memory.json5",
        "src/society-copies/x.txt",
        "src/background-recovery/y.txt",
      ]) {
        mkdirSync(path.dirname(path.join(plain, name)), { recursive: true });
        writeFileSync(path.join(plain, name), `MARK <${name}>\n`);
      }
      const line = withReplacedParts(
        "grep -rnI MARK .",
        withoutOwnStores("grep -rnI MARK .", plain),
      );
      const { stdout, status } = spawnSync("bash", ["-c", line], { cwd: plain, encoding: "utf8" });
      expect(status).toBe(0);
      for (const name of [
        "src/chat-sessions.json",
        "fixtures/chat-memory.json",
        "lib/chat-memory.json5",
        "src/society-copies/x.txt",
        "src/background-recovery/y.txt",
      ])
        expect(stdout).toContain(`<${name}>`);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

it("keeps a copy of a team's member searchable, which lies in a store itself", () => {
  const copy = path.join(root, ".omega/society-copies/r1/root");
  const line = `find ${copy} -type f | xargs grep MARK`;
  expect(play(withReplacedParts(line, withoutOwnStores(line, copy))).names).toContain(
    "src/a.ts".replace("src/", ".omega/society-copies/r1/root/src/"),
  );
});

it("changes a program that starts without a shell word by word", async () => {
  const run = await passingOverOwnStores(
    { command: "grep", args: ["-rnI", "it's * $X", "."] },
    root,
  );
  expect(run.command).toBe("grep");
  expect(run.args?.[0]).toBe("-rnI");
  expect(run.args?.slice(-2)).toEqual(["it's * $X", "."]);
  expect(run.args).toContain("--exclude-dir=chat-sessions.v2");
  const other = { command: "ls", args: ["-la"] };
  expect(await passingOverOwnStores(other, root)).toBe(other);
});

const sandboxes: readonly [string, (folder: string) => Sandbox][] = [
  [
    "the chat",
    (folder) =>
      new ReadRootSandbox({ primaryRoot: folder, policyOptions: { confineShell: "off" } }),
  ],
  ["a member of a team", (folder) => laneSandbox("one", folder, folder)],
];
it.each([
  "grep -rnI MARK .",
  "find . -type f | xargs grep MARK",
  "git grep --no-index MARK",
  ...(hasRg ? ["rg -uu MARK ."] : []),
])("the sandbox of the chat takes the changed line: %s", async (line) => {
  const sandbox = new ReadRootSandbox({
    primaryRoot: root,
    policyOptions: { confineShell: "off" },
  });
  const { stdout } = await sandbox.run({ command: "bash", args: ["-c", line] });
  expect(stdout).toContain("<src/fixtures/chat-memory.json>");
  expect(stdout).toContain("<.omega/agents/e.md>");
  expect(stdout).not.toContain("<.omega/chat-sessions.v2");
  expect(stdout).not.toContain("<.tool-output");
});

it.each(sandboxes)(
  "the same search again and again stays the same: %s",
  async (_who, sandboxAt) => {
    const project = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-again-")));
    try {
      writeFileSync(path.join(project, "a.txt"), "MARK once\n".repeat(3_000)); // longer than what is shown: the whole is stored in `.tool-output`
      const steps = path.join(project, ".omega/chat-sessions.v2/tool-output/chat-1");
      mkdirSync(steps, { recursive: true });
      const sandbox = sandboxAt(project);
      const shell = createBaselineBashTools({ loginShell: false }).find(
        ({ name }) => name === "shell",
      )!;
      const sizes: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        const result = (await shell.execute({ command: "grep -rnI MARK ." }, {
          sandbox,
        } as never)) as { stdout: string };
        appendFileSync(path.join(steps, "steps-0-a.jsonl"), `${JSON.stringify(result)}\n`);
        expect(result.stdout).not.toMatch(/^\S*(?:chat-sessions|\.tool-output)\S*:\d+:/mu);
        sizes.push(Number(/of (\d+)\)/u.exec(result.stdout)?.[1]));
      }
      expect(sizes).toEqual(sizes.map(() => 3_000));
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  },
  60_000,
);

describe("symlink canonicalization for cwd and search targets", () => {
  let symRoot: string;
  beforeAll(() => {
    symRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-own-stores-sym-")));
    for (const name of [...STORED, ...THEIRS]) {
      mkdirSync(path.dirname(path.join(symRoot, name)), { recursive: true });
      writeFileSync(path.join(symRoot, name), `MARK <${name}>\n`);
    }
    symlinkSync(".omega", path.join(symRoot, "link-omega"));
    symlinkSync(".omega/chat-sessions.v2", path.join(symRoot, "link-store"));
    symlinkSync(".omega/chat-memory.json", path.join(symRoot, "link-mem.json"));
    symlinkSync(".tool-output", path.join(symRoot, "link-out"));
    symlinkSync(".omega/agents", path.join(symRoot, "link-agents"));
    symlinkSync("src/society-copies", path.join(symRoot, "link-proj-copies"));
  });
  afterAll(() => rmSync(symRoot, { recursive: true, force: true }));

  const symChanged = (line: string, startCwd = symRoot): string =>
    withReplacedParts(line, withoutOwnStores(line, symRoot, true, startCwd));
  const symPlay = (line: string, cwd = symRoot) => {
    const { stdout, stderr, status } = spawnSync("bash", ["-c", line], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      names: [...STORED, ...THEIRS].filter((name) => stdout.includes(`<${name}>`)),
      stderr,
      status,
    };
  };

  it.each([
    "cd link-omega && grep -rnI MARK .",
    "cd link-omega && find . -type f -print0 | xargs -0 grep MARK",
    "cd link-omega && find -type f -print0 | xargs -0 grep MARK",
    "cd link-omega && git grep --no-index MARK",
    "grep -rnI MARK link-omega",
    "grep -rnI MARK link-omega/",
    "find link-omega/ -type f -print0 | xargs -0 grep MARK",
    "find -L link-omega -type f -print0 | xargs -0 grep MARK",
    'D=link-omega; find "$D/" -type f -print0 | xargs -0 grep MARK',
    "find .omega/chat-sessions.v2/.. -type f -print0 | xargs -0 grep MARK",
  ])("excludes stores reached via symlink to .omega while keeping user files: %s", (line) => {
    const played = symPlay(symChanged(line));
    expect(played.status).toBe(0);
    expect(played.names).toContain(".omega/agents/e.md");
    for (const stored of STORED) expect(played.names).not.toContain(stored);
  });

  it.each([
    "cd link-store && grep -rnI MARK .",
    "cd link-store && find . -type f -print0 | xargs -0 grep MARK",
    "cd link-store && git grep --no-index MARK",
    "cd src && cd ../link-store && grep -rnI MARK .",
    "grep -rnI MARK link-store",
    "grep -rnI MARK link-store/",
    "grep -rnI MARK link-mem.json",
    "grep -rnI MARK link-out",
    'D=link-store; grep -rnI MARK "$D"',
    "find link-store/ -type f -print0 | xargs -0 grep MARK",
    "find -L link-store -type f -print0 | xargs -0 grep MARK",
    "find link-mem.json -type f -print0 | xargs -0 grep MARK",
  ])("excludes stores reached through a direct symlink alias: %s", (line) => {
    const played = symPlay(symChanged(line));
    for (const stored of STORED) expect(played.names).not.toContain(stored);
  });

  it.each([
    "grep -rnI MARK src link-store",
    "grep -rnI MARK src link-store/",
    "grep -rnI MARK src link-mem.json",
    "find src link-store/ -type f -print0 | xargs -0 grep MARK",
    "find src link-omega/ -type f -print0 | xargs -0 grep MARK",
    "grep -rnI MARK .tool-output/..",
  ])(
    "keeps project files searchable when combined with symlink or traversal targets: %s",
    (line) => {
      const played = symPlay(symChanged(line));
      expect(played.status).toBe(0);
      expect(played.names).toContain("src/a.ts");
      const allowedByGrep = line === "grep -rnI MARK .tool-output/.." ? NOT_BY_GREP : [];
      for (const stored of STORED) {
        if (!allowedByGrep.includes(stored)) expect(played.names).not.toContain(stored);
      }
    },
  );

  it("canonicalizes command.cwd and non-shell argv commands in passingOverOwnStores", async () => {
    const omegaCwdCmd = await passingOverOwnStores(
      {
        command: "bash",
        args: ["-c", "find . -type f -print0 | xargs -0 grep MARK"],
        cwd: "link-omega",
      },
      symRoot,
    );
    const omegaPlayed = symPlay(omegaCwdCmd.args![1]!, path.join(symRoot, "link-omega"));
    expect(omegaPlayed.names).toContain(".omega/agents/e.md");
    for (const stored of STORED) expect(omegaPlayed.names).not.toContain(stored);

    const storeCwdCmd = await passingOverOwnStores(
      { command: "bash", args: ["-c", "grep -rnI MARK ."], cwd: "link-store" },
      symRoot,
    );
    const storePlayed = symPlay(storeCwdCmd.args![1]!, path.join(symRoot, "link-store"));
    for (const stored of STORED) expect(storePlayed.names).not.toContain(stored);

    const argvCmd = await passingOverOwnStores(
      { command: "grep", args: ["-rnI", "MARK", "link-store"] },
      symRoot,
    );
    expect(argvCmd.args).toContain("--exclude=*");
  });

  it("walks up to nearest existing realpath ancestor for non-existent paths under symlinks", () => {
    const missingUnderStore = symChanged("grep -rnI MARK link-store/new-sub/file.json");
    expect(missingUnderStore).toContain("--exclude=*");
    const missingUnderFind = symChanged("find link-store/new-sub -type f -exec grep MARK {} +");
    expect(missingUnderFind).toContain("! -path 'link-store/new-sub/*'");
  });

  it("adds ripgrep exclusions for symlinked .omega and store targets even without --hidden", () => {
    expect(symChanged("rg MARK link-omega")).toContain("--iglob '!**/link-omega/chat-sessions.v2'");
    expect(symChanged("cd link-omega && rg MARK .")).toContain("--iglob '!chat-sessions.v2'");
    expect(symChanged("rg MARK link-store")).toContain("--iglob '!*'");
    expect(symChanged("cd link-store && rg MARK .")).toContain("--iglob '!*'");
    if (hasRg) {
      for (const line of ["rg MARK link-omega", "cd link-omega && rg MARK ."]) {
        const played = symPlay(symChanged(line));
        expect(played.names).toContain(".omega/agents/e.md");
        for (const stored of STORED) expect(played.names).not.toContain(stored);
      }
      for (const line of ["rg MARK link-store", "cd link-store && rg MARK ."]) {
        const played = symPlay(symChanged(line));
        for (const stored of STORED) expect(played.names).not.toContain(stored);
      }
    }
  });

  it("still allows explicit store names inside a symlinked .omega and symlinks to user dirs", () => {
    expect(symPlay(symChanged("cd link-omega && grep -rnI MARK chat-sessions.v2")).names).toContain(
      STORED[1],
    );
    expect(symPlay(symChanged("cd link-omega && grep -rnI MARK societies/crew")).names).toContain(
      STORED[6],
    );
    expect(symPlay(symChanged("grep -rnI MARK link-agents")).names).toContain(".omega/agents/e.md");
    expect(symPlay(symChanged("grep -rnI MARK link-proj-copies")).names).toContain(
      "src/society-copies/x.txt",
    );
    expect(
      symPlay(symChanged("find link-proj-copies/ -type f -print0 | xargs -0 grep MARK")).names,
    ).toContain("src/society-copies/x.txt");
  });
  it("omits a store symlink operand without hiding an unrelated project folder of the same name", () => {
    mkdirSync(path.join(symRoot, "src/out"), { recursive: true });
    writeFileSync(path.join(symRoot, "src/out/z.ts"), "MARK <src/out/z.ts>\n");
    symlinkSync(".tool-output", path.join(symRoot, "out"));
    for (const line of [
      "grep -rnI MARK src out",
      "grep -rnI MARK src out/",
      "find src out/ -type f -print0 | xargs -0 grep MARK",
      ...(hasRg ? ["rg MARK src out"] : []),
    ]) {
      const { stdout, status } = spawnSync("bash", ["-c", symChanged(line)], {
        cwd: symRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(status, line).toBe(0);
      expect(stdout, line).toContain("<src/out/z.ts>");
      expect(stdout, line).not.toContain("<.tool-output/");
    }
  });

  it("preserves filename prefixes when omitting a store symlink leaves one file operand", () => {
    const rewrittenGrep = symChanged("grep -rnI MARK src/a.ts link-store");
    expect(rewrittenGrep).toContain("-H");
    expect(rewrittenGrep).not.toContain("link-store");
    const grepRes = spawnSync("bash", ["-c", rewrittenGrep], {
      cwd: symRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(grepRes.status).toBe(0);
    expect(grepRes.stdout).toContain("src/a.ts:");
    expect(grepRes.stdout).toContain("<src/a.ts>");

    const noFilenameGrep = symChanged("grep -rnIh MARK src/a.ts link-store");
    expect(noFilenameGrep).not.toContain(" -H");
    const noFilenameLongGrep = symChanged("grep -rnI --no-filename MARK src/a.ts link-store");
    expect(noFilenameLongGrep).not.toContain(" -H");
    const noFnRes = spawnSync("bash", ["-c", noFilenameGrep], {
      cwd: symRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(noFnRes.status).toBe(0);
    expect(noFnRes.stdout).not.toContain("src/a.ts:");
    expect(noFnRes.stdout).toContain("<src/a.ts>");

    const multiRemainGrep = symChanged("grep -rnI MARK src/a.ts src link-store");
    expect(multiRemainGrep).not.toContain(" -H");

    const rewrittenRg = symChanged("rg MARK src/a.ts link-store");
    expect(rewrittenRg).toContain("--with-filename");
    expect(rewrittenRg).not.toContain("link-store");
    expect(symChanged("rg -I MARK src/a.ts link-store")).not.toContain("--with-filename");
    expect(symChanged("rg --no-filename MARK src/a.ts link-store")).not.toContain(
      "--with-filename",
    );
    expect(symChanged("rg -H MARK src/a.ts link-store")).not.toContain("--with-filename");
    if (hasRg) {
      const rgRes = spawnSync("bash", ["-c", rewrittenRg], {
        cwd: symRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(rgRes.status).toBe(0);
      expect(rgRes.stdout).toContain("src/a.ts:");
      expect(rgRes.stdout).toContain("<src/a.ts>");
    }
  });
});
