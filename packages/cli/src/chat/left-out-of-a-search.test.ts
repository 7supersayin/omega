/** What a search really leaves out, name by name: each file that it does not find is one that Omega names, and no other. The searches run for real. */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject, ToolApprovalRequest } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { grepLeavesOut } from "./grep-leaves-out.js";
import { holdsSecrets } from "./looking-commands.js";
import { withReplacedParts } from "./plain-command-line.js";
import { ReadRootSandbox } from "./read-root-sandbox.js";
import { changesOfSearches, saysLeftOut } from "./yes-kinds.js";

const TEMPLATES = [".env.example", ".env.sample", ".env.template", ".env.dist", ".ENV.Example"];
const PRIVATE = [
  ...[
    ".env",
    ".ENV",
    ".Env.Prod",
    ".envrc",
    ".env-old",
    ".env.local",
    ".env.production",
    ".env.test",
  ],
  ...[".env.development", ".env.staging", ".env.dev", ".env.e", ".env.ex", ".env.exa", ".env.exam"],
  ...[
    ".env.examp",
    ".env.exampl",
    ".env.examples",
    ".env.example.local",
    ".env.temp",
    ".env.templat",
  ],
  ...[
    ".env.sampler",
    ".env.samp",
    ".env.di",
    ".env.dis",
    ".env.dist.bak",
    ".env.x",
    ".env.tmpl",
    ".env.",
  ],
  ...[
    ".env.exbmple",
    ".env.sbmple",
    ".env.district",
    "prod.env",
    ".npmrc",
    "id_rsa",
    "ID_RSA",
    "id_rsa.pub",
  ],
  ...[
    "a.pem",
    "Server.KEY",
    "credentials",
    "credentials.json",
    "secrets.yaml",
    "client_secret_1.json",
  ],
  ...[".ssh/config", ".Aws/credentials", ".config/gh/hosts.yml"],
];
/** Nobody looks for a file of their own in these, so they are left out without a word. */
const WITHOUT_A_WORD = [".omega/auth.json", ".git/config"];
/** Nothing private has to stand in these, and a pattern for the private ones takes them along: then Omega says so. */
const ALONG = ["example.env", ".config/app.json"];
const ORDINARY = [
  ...["env.ts", "environment.md", "a.env.ts", "src/keys.ts", "keyboard.json", "credentials.ts"],
  ...["secret.ts", "docs/env.md", "config/app.json", "my notes.txt", "pem.txt", "id_card.txt"],
];
let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-leaves-out-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Whether a search in a folder with only this file finds it, and what Omega says. */
function search(
  name: string,
  line = "grep -rn MARK .",
): { finds: boolean; says: string | undefined } {
  const folder = mkdtempSync(path.join(root, "f-"));
  mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
  writeFileSync(path.join(folder, name), "MARK\n");
  const own = withReplacedParts(line, changesOfSearches(folder, line, undefined));
  expect(own).not.toBe(line);
  const { stdout, stderr } = spawnSync("bash", ["-c", own], { cwd: folder, encoding: "utf8" });
  expect(stderr).toBe("");
  return { finds: stdout.includes("MARK"), says: saysLeftOut(folder, line) };
}

describe("a search that Omega runs by itself", () => {
  it.each([...TEMPLATES, ...ORDINARY])("finds what stands in %s", (name) => {
    expect(search(name)).toEqual({ finds: true, says: undefined });
    expect(holdsSecrets(name)).toBe(false);
  });
  it.each([...PRIVATE, ...ALONG])("leaves %s out and says so", (name) => {
    const { finds, says } = search(name);
    expect([finds, says?.startsWith("Not searched: ")]).toEqual([false, true]);
  });
  it.each(WITHOUT_A_WORD)("leaves %s out", (name) => {
    expect(search(name)).toEqual({ finds: false, says: undefined });
  });
  it("names a file that the line itself names", () => {
    for (const name of ["example.env", ".env.example"])
      writeFileSync(path.join(root, name), "MARK\n");
    expect(saysLeftOut(root, "grep -rn MARK example.env")).toBe(
      "Not searched: example.env. It can hold secrets; the person can look there.",
    );
    expect(saysLeftOut(root, "grep -rn MARK .env.example")).toBeUndefined();
  });
  it("finds a template next to its private file, and the one that is named", () => {
    writeFileSync(path.join(root, ".env"), "MARK\n");
    writeFileSync(path.join(root, ".env.example"), "MARK\n");
    for (const line of ["grep -rn MARK .", "grep -rnH MARK .env.example"]) {
      const own = withReplacedParts(line, changesOfSearches(root, line, undefined));
      const { stdout } = spawnSync("bash", ["-c", own], { cwd: root, encoding: "utf8" });
      expect(stdout).toContain(".env.example:1:MARK");
      expect(stdout).not.toContain(".env:1");
    }
  });
});

describe("a search that a tool of the chat runs", () => {
  /** What the model gets, when the gate lets the call run without a question. */
  async function run(
    toolName: string,
    given: JsonObject,
  ): Promise<{ stdout: string; stderr: string }> {
    const sandbox = new ReadRootSandbox({
      primaryRoot: root,
      policyOptions: { confineShell: "off" },
    });
    const approve = makeChatApproveTool(
      { stdout: { write: () => true }, env: {}, confirm: async () => false },
      true,
      sandbox,
      false,
      () => [],
      undefined,
      true,
      () => "default",
      () => [],
      () => true,
    );
    const request = { id: "r", callId: "c", toolName, arguments: given, reason: "asks" };
    const { approved } = await approve(asBuiltInCall(request as unknown as ToolApprovalRequest));
    expect(approved).toBe(true);
    const words = [given.command as string, ...((given.args as string[] | undefined) ?? [])];
    const [command, ...args] = toolName === "shell" ? ["bash", "-lc", words[0]!] : words;
    const result = await sandbox.run({ command: command!, args, cwd: "." });
    await sandbox.dispose();
    return result;
  }
  it.each([
    ["shell", { command: "grep -rn MARK ." }],
    ["terminal_exec", { command: "grep", args: ["-rn", "MARK", "."] }],
    ["shell", { command: "grep -rn 'MARK it' 'my folder'" }],
    ["terminal_exec", { command: "grep", args: ["-rn", "MARK it", "my folder"] }],
  ])("says what it left out: %s %j", async (tool, given) => {
    mkdirSync(path.join(root, "my folder"), { recursive: true });
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "my folder/live.env"), "MARK it\n");
    writeFileSync(path.join(root, "my folder/a.txt"), "MARK it\n");
    const { stdout, stderr } = await run(tool, given);
    expect(stdout).not.toContain("live.env");
    expect(stderr).toMatch(/^Not searched: \S/u);
    if (JSON.stringify(given).includes("my folder"))
      expect(stderr).toContain("Not searched: my folder/live.env.");
  });
  it("says nothing where it left nothing out", async () => {
    mkdirSync(path.join(root, "clean one"), { recursive: true });
    writeFileSync(path.join(root, "clean one/a.txt"), "MARK\n");
    const given = { command: "grep", args: ["-rn", "MARK", "clean one"] };
    expect((await run("terminal_exec", given)).stderr).toBe("");
    expect((await run("terminal_exec", { command: "ls", args: ["my folder"] })).stderr).toBe("");
  });
});

it("says 'and more' where it did not look at every name", () => {
  const folder = mkdtempSync(path.join(root, "wide-"));
  writeFileSync(path.join(folder, ".env"), "");
  mkdirSync(path.join(folder, "z"));
  for (let n = 0; n < 5_100; n += 1) writeFileSync(path.join(folder, "z", `n${n}`), "");
  expect(saysLeftOut(folder, "grep -rn x .")).toBe(
    "Not searched: .env and more. They can hold secrets; the person can look there.",
  );
});

describe("a grep that cannot leave files out", () => {
  it("is noticed", async () => {
    expect(await grepLeavesOut()).toBe(true);
    const bin = mkdtempSync(path.join(root, "bin-"));
    const real = execFileSync("bash", ["-c", "command -v sh"], { encoding: "utf8" }).trim();
    writeFileSync(
      path.join(bin, "grep"),
      `#!${real}\necho "grep: unrecognized option: exclude=" >&2\nexit 1\n`,
    );
    chmodSync(path.join(bin, "grep"), 0o755);
    expect(await grepLeavesOut({ PATH: bin })).toBe(false);
    expect(await grepLeavesOut({ PATH: path.join(root, "nothing") })).toBe(false);
  });

  it("caches confirmed unsupported-option failures and retries indeterminate failures", async () => {
    if (process.platform === "win32") return;
    const realGrep =
      spawnSync("which", ["grep"], { encoding: "utf8" }).stdout.trim() || "/usr/bin/grep";

    // Confirmed unsupported option is cached so grep is only probed once.
    const unsupportedBin = mkdtempSync(path.join(root, "unsupported-bin-"));
    const unsupportedCalls = path.join(unsupportedBin, "calls");
    writeFileSync(
      path.join(unsupportedBin, "grep"),
      `#!/bin/sh\necho x >> "${unsupportedCalls}"\necho "grep: illegal option -- -" >&2\nexit 2\n`,
      { mode: 0o755 },
    );
    const unsupportedEnv = { PATH: unsupportedBin };
    expect(await grepLeavesOut(unsupportedEnv)).toBe(false);
    expect(await grepLeavesOut(unsupportedEnv)).toBe(false);
    expect(readFileSync(unsupportedCalls, "utf8").trim().split("\n")).toHaveLength(1);

    // Transient non-option failure (e.g. resource error) is NOT cached and succeeds on retry.
    const flakyBin = mkdtempSync(path.join(root, "flaky-bin-"));
    const flakyMarker = path.join(flakyBin, "called");
    writeFileSync(
      path.join(flakyBin, "grep"),
      `#!/bin/sh\nif [ ! -f "${flakyMarker}" ]; then touch "${flakyMarker}"; echo "grep: memory exhausted" >&2; exit 2; fi\nexec "${realGrep}" "$@"\n`,
      { mode: 0o755 },
    );
    const flakyEnv = { PATH: `${flakyBin}:${process.env.PATH ?? ""}` };
    expect(await grepLeavesOut(flakyEnv)).toBe(false);
    expect(await grepLeavesOut(flakyEnv)).toBe(true);

    // Missing executable (ENOENT) is NOT cached and succeeds once available.
    const lateBin = mkdtempSync(path.join(root, "late-bin-"));
    const lateEnv = { PATH: lateBin };
    expect(await grepLeavesOut(lateEnv)).toBe(false);
    writeFileSync(path.join(lateBin, "grep"), `#!/bin/sh\nexec "${realGrep}" "$@"\n`, {
      mode: 0o755,
    });
    expect(await grepLeavesOut(lateEnv)).toBe(true);
  });

  it("asks again after a probe timeout instead of remembering false", {
    timeout: 20_000,
  }, async () => {
    if (process.platform === "win32") return;
    const slowBin = mkdtempSync(path.join(root, "slow-bin-"));
    const marker = path.join(slowBin, "called");
    const realGrep =
      spawnSync("which", ["grep"], { encoding: "utf8" }).stdout.trim() || "/usr/bin/grep";
    writeFileSync(
      path.join(slowBin, "grep"),
      `#!/bin/sh\nif [ ! -f "${marker}" ]; then touch "${marker}"; sleep 8; exit 0; fi\nexec "${realGrep}" "$@"\n`,
      { mode: 0o755 },
    );
    const env = { PATH: `${slowBin}:${process.env.PATH ?? ""}` };
    expect(await grepLeavesOut(env)).toBe(false);
    expect(await grepLeavesOut(env)).toBe(true);
  });
});
