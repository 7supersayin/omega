import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const hasPython = spawnSync("python3", ["--version"]).status === 0;

/** Runs a program that takes the screen, keeps words and then ends in one of three ways, on a terminal of its own. */
function run(end: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-guard-"));
  roots.push(root);
  const program = path.join(root, "program.ts"),
    out = path.join(root, "out.bin");
  writeFileSync(
    program,
    `import { guardTerminal } from ${JSON.stringify(path.resolve(import.meta.dirname, "terminal-guard.ts"))};
const guard = guardTerminal("\\u001b[?1000l\\u001b[?1049l");
guard.keep("old words\\n"); guard.keep("it's 100% \\\\n of $(id) \\\\ \\u001b[1mbold\\u001b[0m\\n中文\\n");
process.stdout.write("ON\\n"); setTimeout(() => { ${end} }, 300);`,
  );
  writeFileSync(
    path.join(root, "terminal.py"),
    `import os, pty, sys, time
out = open(sys.argv[1], "wb")
def read(fd):
    data = os.read(fd, 4096); out.write(data); out.flush(); return data
pty.spawn(["/bin/sh", "-c", sys.argv[2] + "; sleep 0.7"], read)
`,
  );
  execFileSync(
    "python3",
    [path.join(root, "terminal.py"), out, `${process.execPath} --import tsx ${program}`],
    { stdio: "ignore", timeout: 30_000 },
  );
  return readFileSync(out, "utf8").replaceAll("\r\n", "\n");
}

describe.skipIf(!hasPython || process.platform === "win32")("terminal guard", () => {
  it.each([
    ["a hard kill", "process.kill(process.pid, 'SIGKILL')"],
    ["an abort", "process.abort()"],
  ])(
    "after %s the terminal is switched back and the newest words stand there as they were",
    (_name, end) => {
      const seen = run(end);
      const after = seen.slice(seen.indexOf("ON\n") + 3);
      expect(after).toContain(
        "\u001b[?1000l\u001b[?1049lit's 100% \\n of $(id) \\ \u001b[1mbold\u001b[0m\n中文\n",
      );
      expect(after).not.toContain("old words");
    },
    40_000,
  );
  it("gives the pictures back first, on the screen where they stand; the newest list counts", () => {
    const lines = [
      `guard.pictures(${JSON.stringify("\u001b_Gi=1\u001b\\")});`,
      "guard.keep('\\\\p words that begin like it\\n');",
      `guard.pictures(${JSON.stringify("\u001b\\\u001b_Gq=2,a=d,d=I,i=7\u001b\\")});`,
      "process.kill(process.pid, 'SIGKILL')",
    ];
    const seen = run(lines.join(" "));
    expect(seen.slice(seen.indexOf("ON\n") + 3)).toContain(
      "\u001b\\\u001b_Gq=2,a=d,d=I,i=7\u001b\\\u001b[?1000l\u001b[?1049l\\p words that begin like it\n",
    );
    expect(seen).not.toContain("Gi=1");
  }, 40_000);
  it("says nothing about pictures once they are all given back", () => {
    const seen = run(
      `guard.pictures(${JSON.stringify("\u001b_Gi=1\u001b\\")}); guard.pictures(""); process.kill(process.pid, 'SIGKILL')`,
    );
    expect(seen.slice(seen.indexOf("ON\n") + 3)).toMatch(/^\u001b\[\?1000l/u);
  }, 40_000);
  it("a chat that ends in order writes nothing twice", () => {
    expect(run("guard.end(); setTimeout(() => process.exit(0), 100)")).toBe("ON\n");
  }, 40_000);
});
