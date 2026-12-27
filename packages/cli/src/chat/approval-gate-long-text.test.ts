/** A command with a very long text: what the chat's checks look up for it, and a text that no program can be started with. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ asked: 0 }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const lstatSync = ((...args: Parameters<typeof fs.lstatSync>) => {
    disk.asked += 1;
    return fs.lstatSync(...args);
  }) as typeof fs.lstatSync;
  return { ...fs, lstatSync, default: { ...fs, lstatSync } };
});

import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { makeChatApproveTool, outsideWorkspacePathForWorkspace } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import type { ChatConfirmRequest } from "./types.js";

let base = "";
let root = "";
beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-long-text-")));
  root = path.join(base, "work");
  mkdirSync(path.join(root, "src", "deep"), { recursive: true });
  mkdirSync(path.join(base, "elsewhere"));
  writeFileSync(path.join(base, "elsewhere", "new"), "x\n");
  symlinkSync(path.join(base, "elsewhere"), path.join(root, "link"), "junction");
  // the home folder leads into the workspace, and from there out of it
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  symlinkSync(path.join(base, "elsewhere"), path.join(root, "out"), "junction");
  symlinkSync(root, path.join(root, "same"), "junction");
  symlinkSync(path.join(root, "round-b"), path.join(root, "round-a"), "junction");
  symlinkSync(path.join(root, "round-a"), path.join(root, "round-b"), "junction");
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});
beforeEach(() => {
  disk.asked = 0;
});

const request = (command: string, cwd?: string): ToolApprovalRequest => ({
  id: "approval-shell",
  toolName: "shell" as ToolApprovalRequest["toolName"],
  callId: "call-shell",
  arguments: { command, ...(cwd === undefined ? {} : { cwd }) },
  reason: "test approval",
});
const outside = (command: string, cwd?: string): string | undefined =>
  outsideWorkspacePathForWorkspace(asBuiltInCall(request(command, cwd)), root);

describe("what is looked up for a long text", () => {
  it("a quoted text with many slashes is not followed name by name", () => {
    expect(outside(`printf '%s' '${"a page and/or a line\n".repeat(5_000)}'`)).toBeUndefined();
    // its beginning is, up to the longest path the system takes
    expect(disk.asked).toBeLessThan(500);
  });

  it("the same words are looked up once", () => {
    expect(outside(`python3 - <<'PY'\n${"x = 'a' + str(1)\n".repeat(2_000)}PY`)).toBeUndefined();
    expect(disk.asked).toBeLessThan(250);
  });

  it.each([
    "cat link/new",
    "cat missing/../link/new",
    "cat missing/a/b/../../../link/new",
    "cat src/missing/../../link/new",
    `cat ${"a/".repeat(3_000)}${"../".repeat(3_000)}link/new`,
  ])("a link that leads out is found all the same, case %#", (command) => {
    expect(outside(command)).toContain(path.join(base, "elsewhere", "new"));
  });

  // The shell opens the folder and the word one after the other, so each may have as many links as the system follows.
  it("a path over many links is followed to its end", () => {
    const folder = "same/".repeat(20);
    expect(outside(`cat ${"same/".repeat(21)}link/new`, folder)).toContain(
      path.join(base, "elsewhere", "new"),
    );
    expect(outside(`cat ${"same/".repeat(21)}src/deep`, folder)).toBeUndefined();
  });

  it("a line with very many words is read to its end", () => {
    const words = "a ".repeat(200_000);
    expect(outside(`echo ${words}`)).toBeUndefined();
    expect(outside(`cat ${words} src/missing/../../link/new`)).toContain(
      path.join(base, "elsewhere", "new"),
    );
  });

  it("so is one behind the home folder and a name that is not there", () => {
    expect(outside("cat ~/missing/../out")).toBe("~/missing/../out");
    expect(outside("cat ~/missing/../src/deep")).toBeUndefined();
  });

  it("a name below one that is not there stays where it is written", () => {
    expect(outside("cat missing/link/new")).toBeUndefined();
    expect(outside("cat src/deep/../new/../../link")).toContain(path.join(base, "elsewhere"));
  });
});

describe("a text that no program can be started with", () => {
  const tooLong = process.platform === "linux" ? 140_000 : 1_100_000;
  const decide = async (command: string, ownTool = true) => {
    const asked: ChatConfirmRequest[] = [];
    const sandbox = new LocalSandbox(chatSandboxPolicy(root, { confineShell: "off" }));
    try {
      const confirm = async (each: ChatConfirmRequest) => (asked.push(each), false);
      const approve = makeChatApproveTool(
        { confirm, workspace: root },
        false,
        sandbox,
        true,
        () => [],
      );
      const call = request(command);
      return { decision: await approve(ownTool ? asBuiltInCall(call) : call), asked: asked.length };
    } finally {
      await sandbox.dispose();
    }
  };

  // 64 KiB memory pages, as some ARM systems have, take a longer one
  it.skipIf(process.platform === "linux" && process.arch !== "x64")(
    "nobody is asked about it, and the model reads what to do",
    async () => {
      const { decision, asked } = await decide(`printf %s ${"x".repeat(tooLong)} > a.txt`);
      expect(asked).toBe(0);
      expect(decision.approved).toBe(false);
      expect(decision.reason).toContain("nothing of it ran");
      expect(decision.reason).toContain("Write the long text to a file first");
      expect(decision.reason!.length).toBeLessThan(500);
      expect(decision.metadata).toEqual({ posture: "system-limit" });
    },
  );

  it("a shorter one is asked about as before", async () => {
    expect((await decide(`printf %s ${"x".repeat(20_000)} > a.txt`)).asked).toBe(1);
  });

  it("a tool that is not Omega's own runs elsewhere, so its text may be longer", async () => {
    const { decision } = await decide(`printf %s ${"x".repeat(tooLong)} > a.txt`, false);
    expect(decision.reason).not.toContain("nothing of it ran");
  });
});
