import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type SandboxRunCommand } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leavingSecretsOut } from "./helper-searches.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";

let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-helper-")));
  for (const file of ["config/.env.production", "id_rsa", "src/a.ts", ".env.example"]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "MARK\n");
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const shell = (line: string): SandboxRunCommand => ({
  command: "bash",
  args: ["-lc", line],
  cwd: ".",
});
async function run(command: SandboxRunCommand, isAsWritten?: () => boolean) {
  const plain = new LocalSandbox(chatSandboxPolicy(root, { confineShell: "off" }));
  const sandbox = leavingSecretsOut(plain, root, isAsWritten);
  const chunks: string[] = [];
  const result = await sandbox.run({
    ...command,
    onStderrChunk: (chunk) => void chunks.push(chunk),
  });
  await sandbox.dispose();
  return { ...result, chunks: chunks.join("") };
}

describe("a search that a helper runs", () => {
  it.each([
    ["in a shell", shell("grep -rn MARK .")],
    ["behind another command", shell("ls src && grep -rn MARK . | sort")],
    ["as a program with its words", { command: "grep", args: ["-rn", "MARK", "."], cwd: "." }],
  ])("leaves out the files that can hold secrets, and says so: %s", async (_name, command) => {
    const { stdout, stderr, chunks, exitCode } = await run(command);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("src/a.ts");
    expect(stdout).toContain(".env.example");
    expect(stdout).not.toMatch(/id_rsa|production/u);
    expect(stderr).toBe(
      "Not searched: config/.env.production, id_rsa. They can hold secrets; the person can look there.\n",
    );
    expect(chunks).toContain("Not searched: ");
  });
  it("runs as it was written with full access, and so does every other line", async () => {
    expect((await run(shell("grep -rn MARK ."), () => true)).stdout).toContain("id_rsa");
    for (const line of ["cat src/a.ts", "grep MARK src/a.ts", "echo grep"]) {
      const { stderr, exitCode } = await run(shell(line));
      expect([stderr, exitCode], line).toEqual(["", 0]);
    }
  });
});
