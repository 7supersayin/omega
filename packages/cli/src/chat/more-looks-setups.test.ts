/**
 * Pure-local read-only command expansion: ONLY active when kernel confinement holds (`chatShellConfined`)
 * AND the main chat agent (`omega-chat`) asks. Helpers, `/delegate`, background lanes, unfenced Linux,
 * `OMEGA_SHELL_CONFINEMENT=off`, Windows, and every secret/dot-dir/network/daemon command stay asked.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolApprovalRequest } from "@omega/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./shell-confinement-posture.js", async () => ({
  ...(await vi.importActual<object>("./shell-confinement-posture.js")),
}));
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { askingAsLane } from "./lane-approval-origin.js";
import { openFolder } from "./looking-commands.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";
import { linesThatLook } from "./yes-kinds.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";

const SETUPS = {
  "Linux, Landlock and namespace": [
    { writeConfinement: "enforced", mountNamespace: { enforced: true } },
    true,
  ],
  "Linux, namespace without Landlock": [
    { writeConfinement: "unenforced", mountNamespace: { enforced: true } },
    false,
  ],
  "Linux, Landlock without namespace": [
    { writeConfinement: "enforced", mountNamespace: { enforced: false } },
    false,
  ],
  "Linux, neither": [
    { writeConfinement: "unenforced", mountNamespace: { enforced: false } },
    false,
  ],
  macOS: [{ writeConfinement: "enforced" }, true],
  "protection switched off": [{ writeConfinement: "unenforced" }, false],
  "no report": [undefined, false],
} as const;

const WHO = {
  "the chat": ["omega-chat", false, true],
  "a helper of /delegate": ["chat-sub-coder", false, false],
  "a background agent": ["chat-sub-coder", true, false],
  "chat agent inside a lane": ["omega-chat", true, false],
  "no agent context": [undefined, false, false],
  "background own copy (no sessionToolApprovals)": ["omega-chat", false, false],
} as const;

const SAFE_LOOKS = [
  "cd src && cat a.js && cd ..",
  "curl --version",
  "ssh -V",
  "wget --version",
  "printenv PATH",
] as const;

const MUST_ASK = [
  "cat ~/shop/.env",
  "cat ~/.zshrc",
  "cat ~/.config/rclone/rclone.conf",
  "cat ~/Library/Cookies/x",
  "cat ~/notes/psql.history",
  "ls ~/.ssh",
  "ls ~/.config",
  "cd ~/.config/rclone && ls",
  "cd ~/Library/Cookies && ls",
  "ls link-rclone",
  "grep -rn plain ~",
  "ls ~ | grep -rn plain",
  "rg --hidden plain .",
  "awk '{print > \"x\"}' README.md",
  "awk 'BEGIN{system(\"id\")}' README.md",
  "awk '{print ENVIRON[\"K\"]}' README.md",
  "sed -n '/plain/w x' README.md",
  "jq env data.json",
  "find . -name '*.md' -exec cat {} +",
  "find . -name '*.md' -exec rm {} +",
  "gh pr list",
  "gh pr view 12",
  "docker ps",
  "gcloud projects list",
  "lsof -i :3000",
  "lsof -i :3000 -i",
  "ps aux",
  "env",
] as const;

let home = "";
const shop = (): string => path.join(home, "shop");
beforeAll(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-more-looks-")));
  for (const dir of [
    "shop/src",
    "other",
    ".ssh",
    ".config/rclone",
    "Library/Cookies",
    "notes",
  ]) {
    mkdirSync(path.join(home, dir), { recursive: true });
  }
  for (const [file, text] of [
    ["shop/README.md", "plain\n"],
    ["shop/src/a.js", "plain\n"],
    ["shop/data.json", '{"a":[1]}\n'],
    ["shop/.env", "KEY=made-up\n"],
    [".zshrc", "export KEY=made-up\n"],
    [".ssh/id_ed25519", "made-up\n"],
    [".config/rclone/rclone.conf", "made-up\n"],
    ["Library/Cookies/x", "made-up\n"],
    ["notes/psql.history", "made-up\n"],
    ["other/x.txt", "x\n"],
    ["notes.txt", "ok\n"],
  ] as const) {
    writeFileSync(path.join(home, file), text);
  }
  symlinkSync(path.join(home, ".config/rclone"), path.join(home, "link-rclone"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: shop() });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => {
  vi.stubEnv("OMEGA_HOME", path.join(home, "omega-home"));
  vi.stubEnv("HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function said(
  command: string,
  {
    setup,
    who = "the chat",
    level = "default",
    trusted = false,
    open,
  }: {
    readonly setup: keyof typeof SETUPS;
    readonly who?: keyof typeof WHO;
    readonly level?: "plan" | "default" | "auto-edit";
    readonly trusted?: boolean;
    readonly open?: "home";
  },
): Promise<"runs" | "asks" | "refused"> {
  let cards = 0;
  const root = open === "home" ? home : shop();
  const [shell] = SETUPS[setup];
  const [agentId, isLane] = WHO[who];
  const sandbox = createReadRootSandbox({
    primaryRoot: root,
    policyOptions: { confineShell: "off", gitWork: true },
  });
  Object.assign(sandbox, {
    describeConfinement:
      shell === undefined ? undefined : () => ({ shell: { ...shell, profile: "test" } }),
  });
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      ...(who === "background own copy (no sessionToolApprovals)" ? {} : { sessionToolApprovals: new SessionToolApprovals() }),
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
    () => level,
    () => [],
    () => trusted,
  );
  const req = asBuiltInCall({
    id: "r",
    callId: "c",
    toolName: "shell",
    arguments: { command },
    reason: "test",
  } as unknown as ToolApprovalRequest);
  const context =
    agentId === undefined
      ? undefined
      : ({ agent: { id: agentId, name: agentId } } as never);
  const run = () => approve(req, context);
  const decision = isLane ? await askingAsLane((ask) => ask, run) : await run();
  return cards > 0 ? "asks" : decision.approved ? "runs" : "refused";
}

describe.skipIf(process.platform === "win32")("more-looks confinement and caller matrix", () => {
  it.each(Object.entries(SETUPS))(
    "confinement setup %s (confined=%s)",
    async (setup, [, isConfined]) => {
      for (const line of SAFE_LOOKS) {
        const res = await said(line, { setup: setup as keyof typeof SETUPS, trusted: true });
        expect(res, `${setup}: ${line}`).toBe(isConfined ? "runs" : "asks");
      }
    },
  );

  it.each(Object.entries(WHO))(
    "caller %s (allowed=%s)",
    async (who, [, , isOwnChat]) => {
      for (const line of SAFE_LOOKS) {
        const res = await said(line, {
          setup: "Linux, Landlock and namespace",
          who: who as keyof typeof WHO,
          trusted: true,
        });
        expect(res, `${who}: ${line}`).toBe(isOwnChat ? "runs" : "asks");
      }
    },
  );

  it("allows safe HOME-folder looks while still asking on every private/dot-dir/network/daemon command", async () => {
    for (const line of ["ls ~", "ls $HOME", "cat ~/notes.txt", "cat ~/shop/README.md", "cd ~/shop && git status"]) {
      expect(
        await said(line, { setup: "Linux, Landlock and namespace", open: "home", trusted: true }),
        line,
      ).toBe("runs");
    }
    for (const line of [
      "awk '{print > \"x\"}' notes.txt",
      "awk 'BEGIN{system(\"id\")}' notes.txt",
      "sed -n '/plain/w x' notes.txt",
      "jq env shop/data.json",
      "find . -name '*.txt' -exec rm {} +",
    ]) {
      expect(
        await said(line, { setup: "Linux, Landlock and namespace", open: "home", trusted: true }),
        `trusted home: ${line}`,
      ).not.toBe("runs");
    }
    for (const line of MUST_ASK) {
      expect(
        await said(line, { setup: "Linux, Landlock and namespace", open: "home", trusted: false }),
        `untrusted home: ${line}`,
      ).not.toBe("runs");
    }
    expect(
      await said("cat ~/other/x.txt", { setup: "Linux, Landlock and namespace", trusted: true }),
      "outside project ~/shop",
    ).not.toBe("runs");
  });

  it("never relaxes in an untrusted folder", async () => {
    for (const line of SAFE_LOOKS) {
      expect(
        await said(line, { setup: "Linux, Landlock and namespace", trusted: false }),
        `untrusted: ${line}`,
      ).toBe("asks");
    }
  });

  it("more-looks (linesThatLook) accepts safe local read-only commands and rejects every private/dot-dir/network/daemon command", () => {
    const folder = openFolder(home, { PATH: "/usr/bin:/bin" })!;
    for (const line of [
      "ls ~",
      "ls $HOME",
      "cat ~/notes.txt",
      "cat ~/shop/README.md",
      "awk '{print $1}' notes.txt",
      "sed -n '/ok/p' notes.txt",
      "jq '.a | length' shop/data.json",
      "find shop -name '*.md' -exec wc -l {} +",
      "date -u +%Y-%m-%d",
      "uptime",
      "gh --version",
      "docker --version",
      "gcloud --version",
    ]) {
      expect(linesThatLook(folder, line, undefined, "signs"), `safe: ${line}`).toBeDefined();
    }
    for (const line of MUST_ASK) {
      expect(linesThatLook(folder, line, undefined, "signs"), `must ask: ${line}`).toBeUndefined();
    }
  });
});
