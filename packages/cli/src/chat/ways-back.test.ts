/**
 * Hardened `waysThatStay`: read-only `cd subdir && ... && cd ..` stays inside the open folder
 * ONLY when confined and called by `omega-chat`, with zero symlinks, zero pipeline-cd, and zero secrets.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolApprovalRequest } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./shell-confinement-posture.js", async () => ({
  ...(await vi.importActual<object>("./shell-confinement-posture.js")),
}));
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { askingAsLane } from "./lane-approval-origin.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import { waysThatStay } from "./ways-back.js";

let top = "";
let root = "";
beforeAll(() => {
  top = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-ways-")));
  root = path.join(top, "shop");
  vi.stubEnv("OMEGA_HOME", path.join(top, "omega-home"));
  vi.stubEnv("HOME", top);
  vi.stubEnv("CDPATH", "");
  const put = (name: string, text: string): void => {
    mkdirSync(path.dirname(path.join(top, name)), { recursive: true });
    writeFileSync(path.join(top, name), text);
  };
  put("login.txt", "secret\n");
  put(".zshrc", "export A=1\n");
  put("src/a.js", "outside\n");
  put("shop/package.json", JSON.stringify({ name: "shop", scripts: { test: "vitest run" } }));
  put("shop/a.txt", "a\n");
  put("shop/.env", "KEY=x\n");
  put("shop/src/a.js", "a\n");
  put("shop/src/deep/b.js", "b\n");
  put("shop/lib/c.js", "c\n");
  symlinkSync(path.join(root, "src", "deep"), path.join(root, "near"));
  symlinkSync(top, path.join(root, "away"));
  symlinkSync(path.join(top, "login.txt"), path.join(root, "leads.txt"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(top, { recursive: true, force: true });
});

const STAYS: readonly string[] = [
  "cd src && cat a.js && cd ..",
  "cd src && cat ../a.txt",
  "cd src; cat a.js; cd ..",
  "cd src\ncat ../a.txt\ncd ..",
  "cd src/deep && cat ../../a.txt",
  "cd src/deep && cd ../.. && ls",
  "cd src && cd ../lib && cat c.js",
  "cd src && cat ../lib/c.js | head -5 && cd ..",
  "cd src && ls ..",
  "cd ./src && wc -l a.js ../a.txt",
  "cd src && git status && cd ..",
];

const MUST_ASK: readonly string[] = [
  "cd ..",
  "cat ../login.txt",
  "cd src && cat ../../login.txt",
  "cd src && cd .. && cd ..",
  "cd src && cd ../.. && cat login.txt",
  "cd src && cat ../a.txt && cd .. && cat ../a.txt",
  "cd src || cat ../a.txt",
  "false && cd src; cat ../a.txt",
  "(cd src); cat ../a.txt",
  "cd src | cat ../a.txt",
  "echo hi | cd src && cat ../a.txt",
  "cd missing; cat ../a.txt",
  "cd missing && cat ../a.txt",
  "cd near && cat ../../../login.txt",
  "cd near && cd .. && cat ../../login.txt",
  "cd near && cat ../a.js",
  "cd src && cat ../away/login.txt",
  "cd src && cat ../leads.txt",
  "cd src && cat ../.env",
  "cd src && grep -rn KEY ..",
  "cd src && rg KEY ..",
  "cd src && python3 ../a.txt",
  "cd src && node ../a.txt",
  "cd src && touch ../new.txt",
  "cd src && cat ../~/x",
  "cd src && cat {..,../..}/login.txt",
  "cd src && cat --out=../../login.txt ..",
  'cd src && cat "$HOME/../x" ../a.txt',
  "cd src && cat ../*.txt",
  "cd src && git -C .. status ../a.txt",
  "cd src && find .. -execdir cat ../login.txt \\;",
  "cd src && X=.. cat ../a.txt",
  "cd - && cat ../a.txt",
  "pushd src && cat ../a.txt",
  "cd src && echo x > ../../made.txt",
  "cd src && cat ../a.txt && echo x > ../away/new.txt",
  "cd src && cat ../a.txt && cat /etc/hosts",
];

async function said(
  command: string,
  {
    confined = true,
    agentId = "omega-chat",
    isLane = false,
    trusted = true,
    dir = root,
  }: {
    readonly confined?: boolean;
    readonly agentId?: string | null;
    readonly isLane?: boolean;
    readonly trusted?: boolean;
    readonly dir?: string;
  } = {},
): Promise<"runs" | "asks" | "refused"> {
  let cards = 0;
  const sandbox = createReadRootSandbox({
    primaryRoot: dir,
    policyOptions: { confineShell: "off", gitWork: true },
  });
  Object.assign(sandbox, {
    describeConfinement: () => ({
      shell: confined
        ? { writeConfinement: "enforced", mountNamespace: { enforced: true }, profile: "test" }
        : { writeConfinement: "unenforced", mountNamespace: { enforced: false }, profile: "test" },
    }),
  });
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: new SessionToolApprovals(),
      confirm: async () => {
        cards += 1;
        return true;
      },
    } as never,
    true,
    sandbox,
    false,
    () => [],
    undefined,
    true,
    () => "default",
    () => [],
    () => trusted,
  );
  const req = asBuiltInCall({
    id: "r",
    callId: "c",
    toolName: "shell",
    arguments: { command },
    reason: "x",
  } as unknown as ToolApprovalRequest);
  const context =
    agentId === null ? undefined : ({ agent: { id: agentId, name: agentId } } as never);
  const run = () => approve(req, context);
  const { approved } = isLane ? await askingAsLane((ask) => ask, run) : await run();
  return cards > 0 ? "asks" : approved ? "runs" : "refused";
}

describe.skipIf(process.platform === "win32")("a way back inside the folder", () => {
  it.each(STAYS)("%s runs without a question for confined omega-chat", async (line) => {
    expect(await said(line)).toBe("runs");
    expect(await said(line, { trusted: true })).toBe("runs");
    expect(await said(line, { trusted: false })).toBe("asks");
  });

  it.each(MUST_ASK)("%s still asks", async (line) => {
    expect([...waysThatStay(root, line)]).toEqual([]);
    expect(await said(line)).not.toBe("runs");
  });

  it("blocks home-root dotfiles via cd subdir && cat ../.zshrc", async () => {
    expect([...waysThatStay(top, "cd shop && cat ../.zshrc")]).toEqual([]);
    expect(await said("cd shop && cat ../.zshrc", { dir: top, trusted: true })).not.toBe("runs");
    expect(await said("cd ~/shop && cat a.txt && cd ..", { dir: top, trusted: true })).toBe("runs");
    expect(await said("cd ~/shop && cat a.txt && cd ..", { dir: top, trusted: false })).toBe(
      "asks",
    );
  });

  it("never relaxes when unconfined, for /delegate helpers, or for lanes", async () => {
    const line = "cd src && cat a.js && cd ..";
    expect(await said(line, { confined: false })).toBe("asks");
    expect(await said(line, { agentId: "chat-sub-coder" })).toBe("asks");
    expect(await said(line, { isLane: true })).toBe("asks");
    expect(await said(line, { agentId: null })).toBe("asks");
  });
});
