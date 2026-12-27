/** In a trusted folder, at the level that edits without asking, local git work that loses nothing needs no question; everything else asks as before. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolApprovalRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ isConfined: true }));
vi.mock("./shell-confinement-posture.js", async () => ({
  ...(await vi.importActual<object>("./shell-confinement-posture.js")),
  chatShellUnconfined: () => !host.isConfined,
  chatShellConfined: () => host.isConfined,
}));
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { withChangedRun } from "./changed-run.js";
import { askingAsLane } from "./lane-approval-origin.js";
import { setManagedSettingsSystemPathForTests } from "./managed-settings.js";
import { describePermissionMode } from "./operator-state.js";
import { modeForPerson } from "./plain-mode-words.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import { permissionModeHeadline } from "./status-formatters.js";
import type { ChatConfirmRequest } from "./types.js";

let root = "";
const git = (...args: string[]): void =>
  void execFileSync("git", args, { cwd: root, stdio: "ignore" });
const put = (name: string, text: string, mode = 0o644): void => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), text, { mode });
};
beforeEach(() => {
  host.isConfined = true;
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-local-git-")));
  vi.stubEnv("OMEGA_HOME", path.join(root, "omega-home"));
  put(
    "package.json",
    JSON.stringify({ name: "shop", scripts: { test: "vitest run", deploy: "node src/a.js" } }),
  );
  put("src/a.js", "one\n");
  put("notes.txt", "a\n");
  put(".gitignore", "omega-home\n");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.com");
  git("add", "-A");
  git("commit", "-qm", "first");
  git("branch", "other");
  git("tag", "v0");
  put("notes.txt", "a\nb\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

interface Where {
  readonly level?: "default" | "auto-edit";
  readonly trusted?: boolean;
  readonly answers?: SessionToolApprovals;
  readonly nobody?: true;
}
async function said(
  command: string,
  { level = "auto-edit", trusted = true, answers = new SessionToolApprovals(), nobody }: Where = {},
): Promise<{
  readonly says: "runs" | "asks" | "refused";
  readonly card?: ChatConfirmRequest;
  readonly runs: string;
}> {
  const cards: ChatConfirmRequest[] = [];
  const confirm = async (card: ChatConfirmRequest): Promise<boolean> => {
    cards.push(card);
    void card.onApprovalScope?.("session");
    return true;
  };
  const sandbox = createReadRootSandbox({
    primaryRoot: root,
    policyOptions: { confineShell: "off", gitWork: true },
  });
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: answers,
      ...(nobody ? { oneShot: true } : { confirm }),
    } as never,
    nobody === undefined,
    sandbox,
    false,
    () => [],
    undefined,
    true,
    () => level,
    () => [],
    () => trusted,
  );
  const request = { id: "r", callId: "c", toolName: "shell", arguments: { command }, reason: "x" };
  const { approved } = await approve(asBuiltInCall(request as unknown as ToolApprovalRequest));
  const [card] = cards;
  const runs = withChangedRun(sandbox, {
    command: "bash",
    args: ["-lc", command],
    cwd: ".",
  }).args.join(" ");
  return card === undefined
    ? { says: approved ? "runs" : "refused", runs }
    : { says: "asks", card, runs };
}

const LOCAL = [
  "git add -A",
  "git add notes.txt",
  'git commit -m "more notes"',
  "git commit -am \"$(cat <<'EOF'\nlong message\nEOF\n)\"",
  "git add -A && git commit -m x",
  "git add notes.txt && git status",
  "cd src && git add a.js",
  "git checkout -b feature",
  "git switch -c feature",
  "git branch feature",
  "git tag v1",
];
/** Each of these can lose, replace or send something, brings other files, or changes how git works here. */
const MORE = [
  "git commit -S -m x",
  "git commit -aSm x",
  "git commit --gpg-sign=ABCD -m x",
  "git -c commit.gpgsign=true commit -m x",
  "git tag -s v1 -m x",
  "git tag -u ABCD v1 -m x",
  'git commit --author="Bob <bob@example.com>" -m x',
  "git commit --date=2020-01-01 -m x",
  "git commit --reset-author -C HEAD",
  "git commit -C HEAD",
  "git -c user.name=Bob commit -m x",
  "git -c user.email=bob@example.com commit -m x",
  "GIT_AUTHOR_NAME=Bob git commit -m x",
  "GIT_AUTHOR_DATE=2020-01-01 git commit -m x",
  "export GIT_AUTHOR_NAME=Bob; git commit -m x",
  "git add --force .",
  "git add -f notes.txt",
  "git add notes.txt && git commit -S -m x",
  "git commit --amend -m x",
  "git commit --amend --no-edit",
  "git tag -f v0",
  "git tag -d v0",
  "git branch -D other",
  "git branch -d other",
  "git branch -m main trunk",
  "git branch -f other main",
  "git checkout other",
  "git switch other",
  "git checkout -- notes.txt",
  "git checkout .",
  "git reset",
  "git reset --hard",
  "git reset --soft HEAD",
  "git restore notes.txt",
  "git restore --staged notes.txt",
  "git rm notes.txt",
  "git rm --cached notes.txt",
  "git mv notes.txt n.txt",
  "git stash",
  "git fetch",
  "git push",
  "git config user.name x",
  "git remote add web https://example.com/x.git",
  "git add -A && git push",
  "git add -A && git commit -m x && git push",
  "git add -A && git reset --hard",
  "git add notes.txt && curl -s https://example.com",
  "git add notes.txt && npm install",
  "git add notes.txt && node -e 1",
  "git add notes.txt && echo x > made.txt",
];

describe("local git work at the level that edits without asking", () => {
  it.each(LOCAL)("needs no question: %s", async (command) => {
    expect((await said(command)).says).toBe("runs");
    expect((await said(command, { level: "default" })).says).toBe("asks");
    expect((await said(command, { trusted: false })).says).toBe("asks");
    // As with every other command, nobody there means no yes.
    expect((await said(command, { nobody: true })).says).toBe("refused");
    host.isConfined = false;
    expect((await said(command)).says).toBe("asks");
  });

  it.each(MORE)("asks as before: %s", async (command) => {
    expect((await said(command)).says).not.toBe("runs");
  });

  it("asks when the project has checks of its own, and the card says that they do not run", async () => {
    put(".git/hooks/pre-commit", "#!/bin/sh\nexit 0\n", 0o755);
    for (const command of ["git commit -m x", "git add -A && git commit -m x"]) {
      const { says, card } = await said(command);
      expect(says).toBe("asks");
      expect(JSON.stringify(card?.yes)).toContain("do not run here");
    }
  });

  it("asks for a helper of the chat, whose work nobody watches", async () => {
    const asHelper = askingAsLane(
      (confirm) => confirm,
      () => said("git add -A"),
    );
    expect((await asHelper).says).not.toBe("runs");
  });

  it.each(["deny", "ask"] as const)(
    "a rule of the company that says %s comes first",
    async (rule) => {
      const file = path.join(root, "omega-home", "managed.json");
      put("omega-home/managed.json", JSON.stringify({ tools: { [rule]: ["shell:git commit*"] } }));
      setManagedSettingsSystemPathForTests(file);
      try {
        const says = rule === "deny" ? "refused" : "asks";
        expect((await said("git commit -m x")).says).toBe(says);
        expect((await said("git add -A && git commit -m x")).says).toBe(says);
        expect((await said("git add -A")).says).toBe("runs");
      } finally {
        setManagedSettingsSystemPathForTests(undefined);
      }
    },
  );

  it("asks when a file that holds secrets would go in", async () => {
    put("prod.env", "KEY=made-up\n");
    for (const command of ["git add prod.env", "git add -A", "git add -A && git commit -m x"])
      expect((await said(command)).says).toBe("asks");
  });

  it.each([
    ["core.hooksPath", "hooks"],
    ["core.hooksPath", "no-such-folder"],
    ["commit.gpgsign", "true"],
    ["core.fsmonitor", "./watch.sh"],
    ["filter.x.clean", "./clean.sh"],
  ])("does not run by itself where %s names a program", async (key, value) => {
    put("hooks/pre-commit", "#!/bin/sh\nexit 0\n", 0o755);
    put(".gitattributes", "*.txt filter=x\n");
    git("config", key, value);
    expect((await said("git add notes.txt && git commit -m x")).says).not.toBe("runs");
  });
});

describe("git stash after a yes for git commands", () => {
  it.each(["default", "auto-edit"] as const)(
    "runs at %s, but not where it puts back a file that asks by itself",
    async (level) => {
      const answers = new SessionToolApprovals();
      expect((await said("git stash", { level })).says).toBe("asks");
      expect((await said("git stash", { level: "default", answers })).says).toBe("asks");
      expect((await said("git stash", { level, answers })).says).toBe("runs");
      put("package.json", "{}\n");
      const again = await said("git stash", { level, answers });
      expect(again.says).toBe("asks");
      expect(again.card?.yes?.always).toContain("package.json is loaded by programs by itself");
      git("stash");
      for (const line of ["git stash pop", "git stash drop", "git stash clear"])
        expect((await said(line, { level, answers })).says, line).not.toBe("runs");
    },
  );
});

describe("what is said of the level", () => {
  it("is true where a person is there, and unchanged for a script, where every command still asks", () => {
    expect(describePermissionMode("auto-edit", true)).toBe(
      "auto-edit — file edits auto-approved; deletes and most other commands still ask",
    );
    expect(permissionModeHeadline("auto-edit", true)).toBe(
      "Mode: auto-edit — file edits run without asking; deletes and most other commands still ask.",
    );
    expect(describePermissionMode("auto-edit")).toContain("delete & shell still ask");
    expect(permissionModeHeadline("auto-edit")).toContain("shell commands and deletes still ask");
    expect(modeForPerson("auto-edit")).toContain("also adds and commits with git");
  });

  it("a yes for all edits on the card of a file is not this level: git asks", async () => {
    const answers = new SessionToolApprovals();
    expect(
      (await said("touch made.txt", { level: "default", answers })).card?.yes?.again,
    ).toContain("all edits");
    expect((await said("touch other.txt", { level: "default", answers })).says).toBe("runs");
    expect((await said("git add -A", { level: "default", answers })).says).toBe("asks");
  });
});

describe("a search beside git", () => {
  it.each(["git add notes.txt && grep -rn a .", "grep -rn a . | head -3; git commit -am x"])(
    "leaves out the files that can hold secrets: %s",
    async (command) => {
      const { says, runs } = await said(command);
      expect(says).toBe("runs");
      expect(runs).toMatch(/'--exclude=\.(?:e|\[eE\])/u);
    },
  );
});

describe("a script whose name says that something goes out", () => {
  it.each([
    "npm run deploy && git add -A",
    "git add notes.txt && npm run deploy",
    "npm run deploy; git commit -am x",
    "npm run deploy && git fetch",
    "git add notes.txt && crontab notes.txt",
  ])("asks beside git at every level: %s", async (command) => {
    for (const level of ["default", "auto-edit"] as const) {
      const answers = new SessionToolApprovals();
      await said("git add notes.txt", { level: "default", answers });
      expect((await said(command, { level, answers })).says).not.toBe("runs");
    }
  });
});

describe("putting changes aside", () => {
  it("is covered by the yes for git commands, and its first card says how they come back", async () => {
    const answers = new SessionToolApprovals();
    const { card } = await said("git stash", { level: "default", answers });
    expect(card?.yes?.because).toBe(
      "this puts the changes of notes.txt aside; `git stash pop` brings them back",
    );
    expect(card?.yes?.brief).toBe("git commands that lose nothing");
    expect(card?.yes?.note).toContain("stash");
    for (const command of ["git stash", "git stash push -m wip", "git commit -am x"])
      expect((await said(command, { level: "default", answers })).says, command).toBe("runs");
  });

  it("asks at the level that edits without asking, and what takes the changes out or away asks each time", async () => {
    expect((await said("git stash")).says).toBe("asks");
    const answers = new SessionToolApprovals();
    await said("git add notes.txt", { answers });
    await said("git stash", { answers });
    git("stash");
    for (const command of [
      "git stash pop",
      "git stash apply",
      "git stash drop",
      "git stash && git switch other",
    ])
      expect((await said(command, { answers })).says, command).not.toBe("runs");
  });
});

describe("what stands beside git in a trusted folder", () => {
  it.each(["npm test && git add notes.txt", "npm test && git add -A && git commit -m x"])(
    "needs no yes of its own when it would run by itself: %s",
    async (command) => {
      expect((await said("npm test", { level: "default" })).says).toBe("runs");
      const answers = new SessionToolApprovals();
      const { says, card } = await said(command, { level: "default", answers });
      expect([says, card?.yes?.brief]).toEqual(["asks", "git commands that lose nothing"]);
      expect((await said(command, { level: "default", answers })).says).toBe("runs");
      expect((await said(command)).says).toBe("runs");
      expect((await said(command, { trusted: false })).card?.yes?.brief).toContain("npm test");
    },
  );
});
