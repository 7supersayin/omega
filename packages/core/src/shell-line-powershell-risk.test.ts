/** A text for PowerShell is rated by the commands PowerShell runs of it. */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classifyHardenedCommandRisk } from "./sandbox-command-risk.js";
import { LocalSandbox } from "./sandbox.js";

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "omega-powershell-risk-")));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const call = (text: string) => `pwsh -Command '${text.replaceAll("'", "'\\''")}'`;

describe("a line for PowerShell without a rule", () => {
  // The rating stays what it was: nothing in these is more than it looks.
  it.each([
    'Write-Host "a`n"; npm test',
    '$a = @(1,2); Write-Host "n: $($a.Count)`n"; npm run build',
    'Get-ChildItem | ForEach-Object { "$($_.Name)`t$($_.Length)" }',
    'git add -A; git commit -m "a `"quoted`" word"',
    "if (Test-Path dist) { Remove-Item dist -Recurse }; npm run build",
    "Get-Content package.json | ConvertFrom-Json | Select-Object -ExpandProperty version",
    'foreach ($f in Get-ChildItem *.ts) { Write-Host "$($f.Name)`t$($f.Length)" }',
    'try { npm ci } catch { Write-Host "failed`n"; exit 1 }',
    "git status; git diff --stat",
  ])("runs: %s", async (text) => {
    const box = new LocalSandbox({ mode: "local", root, commandApproval: {} });
    const said = await box.inspectCommand({ command: "pwsh", args: ["-Command", text] });
    expect(said.refusal).toBeUndefined();
    expect(classifyHardenedCommandRisk({ command: call(text) }).level).toBe("low");
  });
});
