/** A line with git commands in it keeps every place that it writes to: after a yes for edits and one for git, a file that asks alone asks there too. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolApprovalRequest } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./shell-confinement-posture.js", async () => ({
  ...(await vi.importActual<object>("./shell-confinement-posture.js")),
  chatShellUnconfined: () => false,
  chatShellConfined: () => true,
}));
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";

let top = "";
let root = "";
const put = (name: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), text);
};
beforeAll(() => {
  top = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-git-line-")));
  root = path.join(top, "shop");
  vi.stubEnv("OMEGA_HOME", path.join(top, "omega-home"));
  put("package.json", JSON.stringify({ name: "shop" }));
  put("AGENTS.md", "rules\n");
  put("notes.txt", "a\n");
  put("src/a.txt", "x\n");
  put("src/b.txt", "x\n");
  put("plain/one.txt", "x\n");
  put("tool/package.json", "{}\n");
  put("Makefile", "all:\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Dev");
  git("config", "user.email", "dev@example.com");
  git("add", "-A");
  git("commit", "-qm", "first");
  put("notes.txt", "a\nb\n");
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(top, { recursive: true, force: true });
});

/** What is said of a line in a chat where all edits here and git commands that lose nothing were allowed. */
async function said(command: string): Promise<"runs" | "asks" | "refused"> {
  const answers = new SessionToolApprovals();
  let cards = 0;
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: answers,
      confirm: async (card) => {
        cards += 1;
        void card.onApprovalScope?.("session");
        return true;
      },
    },
    true,
    createReadRootSandbox({
      primaryRoot: root,
      policyOptions: { confineShell: "off", gitWork: true },
    }),
    false,
    () => [],
    undefined,
    true,
    () => "default",
    () => [],
    () => true,
  );
  const ask = async (line: string): Promise<boolean> => {
    const request = {
      id: "r",
      callId: "c",
      toolName: "shell",
      arguments: { command: line },
      reason: "x",
    };
    return (await approve(asBuiltInCall(request as unknown as ToolApprovalRequest))).approved;
  };
  for (const first of ["touch first.txt", "git add notes.txt"]) await ask(first);
  expect(cards).toBe(2);
  const approved = await ask(command);
  return cards > 2 ? "asks" : approved ? "runs" : "refused";
}

const ASKS_ALONE = [
  "package.json",
  "AGENTS.md",
  ".npmrc",
  ".git/hooks/pre-commit",
  ".omega/settings.json",
  "../login.txt",
];
const WRITERS: readonly (readonly [string, (file: string) => string])[] = [
  ["echo >", (file) => `echo x > ${file}`],
  ["echo >>", (file) => `echo x >> ${file}`],
  ["echo, the file first", (file) => `echo > ${file} x`],
  ["echo without a blank", (file) => `echo x >${file}`],
  ["echo, the file in quotes", (file) => `echo x > "${file}"`],
  ["printf >", (file) => `printf x > ${file}`],
  ["pwd >", (file) => `pwd > ${file}`],
  ["true >", (file) => `true > ${file}`],
  [": >", (file) => `: > ${file}`],
  ["cat >", (file) => `cat notes.txt > ${file}`],
  ["tee", (file) => `echo x | tee ${file}`],
  ["tee -a", (file) => `echo x | tee -a ${file}`],
  ["cp", (file) => `cp notes.txt ${file}`],
  ["mv", (file) => `mv first.txt ${file}`],
  ["sed -i", (file) => `sed -i 's/a/b/' ${file}`],
  ["a here-document", (file) => `cat > ${file} <<'EOF'\nx\nEOF`],
  ["in an if", (file) => `if true; then echo x > ${file}; fi`],
];
const JOINTS = [" && ", "; ", " || ", "\n"];

describe("a line with git commands in it", () => {
  describe.each(WRITERS)("%s", (_name, write) => {
    it.each(ASKS_ALONE)(
      "asks about %s as it does without git",
      { timeout: 60_000 },
      async (file) => {
        const alone = write(file);
        expect(await said(alone)).not.toBe("runs");
        for (const joint of JOINTS)
          for (const line of [
            `${alone}${joint}touch made.txt && git add made.txt`,
            `touch made.txt${joint}${alone}; git add made.txt`,
            `git add notes.txt && touch made.txt${joint}${alone}`,
          ])
            expect(await said(line), line).not.toBe("runs");
      },
    );
  });

  it.each([
    "git mv src/a.txt .npmrc",
    "git mv src/a.txt AGENTS.md",
    "git mv -f src/a.txt package.json",
    "git mv src/a.txt GNUmakefile",
    "git mv src/a.txt .envrc",
    "git mv src/a.txt .env",
    "git mv src/a.txt .vscode/tasks.json",
    "git mv src/a.txt .github/workflows/a.yml",
    "git mv src/a.txt src/run.sh",
    "git mv src .husky",
    "git mv plain node_modules",
    "git mv tool other",
    "git mv Makefile old.txt",
    "git mv package.json src",
    "git mv src/a.txt src/b.txt .husky",
    "git add notes.txt && git mv src/a.txt .npmrc",
    "cd src && git mv a.txt .npmrc",
    "git -C src mv a.txt ../.npmrc",
    "git mv src/a.txt src/c.txt && git mv src/c.txt .npmrc",
    "mkdir -p .husky && git mv src/a.txt .husky/",
    "mkdir -p docs/.github && git mv src/a.txt docs/.github",
    "mkdir -p docs && git mv src/a.txt docs/package.json",
    "mkdir -p node_modules/x && git mv src/a.txt node_modules/x",
    "false && mkdir GNUmakefile; git mv src/a.txt GNUmakefile",
    "git mv src/a.txt GNUmakefile && mkdir GNUmakefile",
    "true || mkdir run2.sh; git mv src/a.txt run2.sh",
    "mkdir -p docs && git mv tool docs/",
  ])("asks about %s after a yes for git commands", { timeout: 60_000 }, async (line) => {
    expect(await said(line)).not.toBe("runs");
  });
  it("runs git mv where a plain mv needs no more than its yes", { timeout: 60_000 }, async () => {
    for (const line of [
      "git mv src/a.txt src/c.txt",
      "git mv src/a.txt plain",
      "git mv src/a.txt src/b.txt plain",
      "git mv plain simple",
      "cd src && git mv a.txt c.txt",
      "mkdir -p docs && git mv src/a.txt docs/",
      "mkdir -p docs && git mv src/a.txt docs",
      "mkdir docs; git mv src/a.txt docs && git commit -m x",
      "mkdir -p src/x && git mv src/a.txt src/b.txt src/x/",
      "mkdir -p docs/old && git mv src/a.txt docs",
      "mkdir -p docs && git mv plain docs/",
      "cd src && mkdir -p x && git mv a.txt x",
      "git mv src/a.txt src/c.txt && git commit -m x",
    ])
      expect(await said(line), line).toBe("runs");
  });

  it("runs on the two answers where it writes only what they cover", async () => {
    for (const line of [
      "touch made.txt && git add made.txt",
      "echo x > made.txt && git add made.txt",
      'echo "a > package.json" && touch made.txt && git add made.txt',
      "echo x > made.txt; git add made.txt; git commit -m x",
    ])
      expect(await said(line), line).toBe("runs");
  });
});
