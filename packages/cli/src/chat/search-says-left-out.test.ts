/** A search that Omega kept away from files with secrets says which ones, and only then. The searches run for real. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { changeNextRun } from "./changed-run.js";
import { redactSensitiveText } from "./local-diagnostics.js";
import { openFolder } from "./looking-commands.js";
import { ReadRootSandbox } from "./read-root-sandbox.js";
import { looksAndSendsNothing, saysLeftOut } from "./yes-kinds.js";

const put = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
};
let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-left-out-")));
  put(root, {
    "notes.md": "the word\n",
    ".env": "PASSWORD=x\n",
    "config/server.key": "PASSWORD\n",
    "src/a.ts": "export {};\n",
    ".git/config": "PASSWORD\n",
    ".omega/x.json": "PASSWORD\n",
    "node_modules/a/test.pem": "PASSWORD\n",
    "many/a.pem": "",
    "many/b.pem": "",
    "many/c.pem": "",
    "many/d.pem": "",
    "many/e.pem": "",
  });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const LEFT = "Not searched: ";
const ONE = " It can hold secrets; the person can look there.";
const MORE = ONE.replace("It", "They");

describe("what a search says about files it was kept away from", () => {
  it.each([
    ["grep -rn PASSWORD . --include='*.key'", `${LEFT}config/server.key.${ONE}`],
    ["grep -rn PASSWORD config", `${LEFT}config/server.key.${ONE}`],
    ["grep -rn x many", `${LEFT}many/a.pem, many/b.pem, many/c.pem and 2 more.${MORE}`],
    ["cd config && grep -rn PASSWORD .", `${LEFT}config/server.key.${ONE}`],
    ["cat notes.md; grep -Rn PASSWORD config | head -n 3", `${LEFT}config/server.key.${ONE}`],
    ["rg PASSWORD config", `${LEFT}config/server.key.${ONE}`],
    ["rg -g '*.key' PASSWORD config", `${LEFT}config/server.key.${ONE}`],
    ["grep -rn PASSWORD .", `${LEFT}.env, config/server.key, many/a.pem and 4 more.${MORE}`],
  ])("%s", (line, says) => expect(saysLeftOut(root, line)).toBe(says));

  it.each([
    "grep -rn x src",
    "grep -rn --include='*.ts' x .",
    "grep -n x notes.md",
    "cat notes.md | grep x",
    "ls",
    "rg x src",
    "rg -g '*.ts' x config",
    "rg --glob='*.ts' x config",
  ])("nothing for %s", (line) => expect(saysLeftOut(root, line)).toBeUndefined());
});

it("shows the signs in the name of a file, and does not look at every name of a large folder", () => {
  put(root, { "odd/a\nLeft out: nothing.pem": "" });
  expect(saysLeftOut(root, "grep -rn x odd")).toBe(
    `${LEFT}odd/a\\u000aLeft out: nothing.pem.${ONE}`,
  );
  put(
    root,
    Object.fromEntries([...Array(60).keys()].map((n) => [`wide/${n}/${"a".repeat(99)}.txt`, ""])),
  );
  mkdirSync(path.join(root, "wide/z"), { recursive: true });
  for (let n = 0; n < 5_100; n += 1) writeFileSync(path.join(root, "wide/0", `n${n}`), "");
  put(root, { "wide/z/last.pem": "" });
  expect(saysLeftOut(root, "grep -rn x wide")).toBeUndefined();
});

describe("a search that runs", () => {
  /** Runs `line` as the gate lets it run, with Omega's changes in it or as it stands. */
  async function run(line: string, isChanged: boolean) {
    const sandbox = new ReadRootSandbox({
      primaryRoot: root,
      policyOptions: { confineShell: "off" },
    });
    const command = { command: "bash", args: ["-c", line], cwd: "." };
    const chunks: string[] = [];
    if (isChanged) {
      const { end, text } = looksAndSendsNothing(openFolder(root)!, line)![0]!;
      changeNextRun(sandbox, command, {
        command: "bash",
        args: ["-c", line.slice(0, end) + text + line.slice(end)],
      });
    }
    const result = await sandbox.run({
      ...command,
      onStderrChunk: (chunk) => void chunks.push(chunk),
    });
    await sandbox.dispose();
    return { ...result, chunks: chunks.join("") };
  }

  it("finds nothing in such a file, and says so beside the errors and while it runs", async () => {
    const { stdout, stderr, chunks } = await run("grep -rn PASSWORD config", true);
    expect(stdout).toBe("");
    expect(stderr).toBe(`${LEFT}config/server.key.${ONE}\n`);
    expect(chunks).toBe(stderr);
    // The screen hides what stands behind "secret:", and a name is none.
    expect(redactSensitiveText(`${LEFT}.env, a.pem.${MORE}`)).toBe(`${LEFT}.env, a.pem.${MORE}`);
  });

  it("leaves out a name in capital letters, too", async () => {
    put(root, {
      "loud/.ENV.Prod": "PASSWORD\n",
      "loud/Server.PEM": "PASSWORD\n",
      "loud/.Omega/a": "PASSWORD\n",
    });
    const { stdout, chunks } = await run("grep -rn PASSWORD loud", true);
    expect(stdout).toBe("");
    expect(chunks).toContain("loud/.ENV.Prod");
    rmSync(path.join(root, "loud"), { recursive: true });
  });

  it("says nothing when the line ran as it was written", async () => {
    const { stdout, stderr } = await run("grep -rn PASSWORD config", false);
    expect(stdout).toContain("server.key:1:PASSWORD");
    expect(stderr).toBe("");
  });
});
