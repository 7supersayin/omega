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
    expect(seen.slice(seen.indexOf("ON\n") + 3).replace(/^Killed\n/u, "")).toMatch(/^\u001b\[\?1000l/u);
  }, 40_000);
  it("a chat that ends in order writes nothing twice", () => {
    expect(run("guard.end(); setTimeout(() => process.exit(0), 100)")).toBe("ON\n");
  }, 40_000);
});

/** Kill immediately after alternate-screen/raw-mode entry and inspect the same PTY slave. */
async function runRawKill(delayMs: number): Promise<{ canonical: boolean; echo: boolean }> {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-guard-raw-"));
  roots.push(root);
  const program = path.join(root, "raw-kill.ts"), script = path.join(root, "raw-kill.py");
  writeFileSync(program, `import { guardTerminal } from ${JSON.stringify(path.resolve(import.meta.dirname, "terminal-guard.ts"))};
const guard = guardTerminal("\u001b[?1049l");
await new Promise((resolve) => setTimeout(resolve, 100));
process.stdout.write("\u001b[?1049h");
process.stdin.setRawMode(true);
setTimeout(() => process.kill(process.pid, "SIGKILL"), ${delayMs});`);
  writeFileSync(script, `import fcntl, os, pty, sys, termios, time\nmaster, slave = pty.openpty()\nos.chdir(${JSON.stringify(path.resolve(import.meta.dirname, "../../.."))})\npid = os.fork()\nif pid == 0:\n    os.setsid()\n    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)\n    os.dup2(slave, 0); os.dup2(slave, 1); os.dup2(slave, 2)\n    os.close(master); os.close(slave)\n    os.execv(${JSON.stringify(process.execPath)}, [${JSON.stringify(process.execPath)}, "--import", "tsx", sys.argv[1]])\nos.waitpid(pid, 0)\ntime.sleep(0.15)\nattrs = termios.tcgetattr(slave)\nprint("1" if attrs[3] & termios.ICANON else "0", "1" if attrs[3] & termios.ECHO else "0")\nos.close(master); os.close(slave)\n`);
  const result = await new Promise<string>((resolve, reject) => {
    try { resolve(execFileSync("python3", [script, program], { encoding: "utf8", timeout: 30_000 })); } catch (error) { reject(error); }
  });
  const [canonical, echo] = result.trim().split(/\s+/u);
  return { canonical: canonical === "1", echo: echo === "1" };
}

/** Takes the screen in raw mode, runs `then`, and says whether the terminal reads whole lines while the program runs on, and after a hard kill. */
function lineMode(then: string): { readonly running: boolean; readonly killed: boolean } {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-guard-next-"));
  roots.push(root);
  const program = path.join(root, "next.ts"),
    script = path.join(root, "next.py");
  writeFileSync(
    program,
    `import { guardScreen } from ${JSON.stringify(path.resolve(import.meta.dirname, "terminal-guard.ts"))};
guardScreen("\\u001b[?1049l");
process.stdin.setRawMode(true);
process.stdin.resume();
${then}
setTimeout(() => process.stdout.write("READY " + process.pid + "."), 500); // the first guard has ended by then
`,
  );
  writeFileSync(
    script,
    `import os, pty, re, signal, sys, termios, time
pid, fd = pty.fork()
if pid == 0:
    os.chdir(sys.argv[2])
    os.execv("/bin/sh", ["sh", "-c", '"$@"; sleep 9', "sh", sys.argv[1], "--import", "tsx", sys.argv[3]]) # started from a shell, as ever
seen = b""
while not (ready := re.search(rb"READY (\\d+)\\.", seen)):
    seen += os.read(fd, 4096)
reads_lines = lambda: "1" if termios.tcgetattr(fd)[3] & termios.ICANON else "0"
running = reads_lines()
os.kill(int(ready.group(1)), signal.SIGKILL)
until = time.time() + 5
while reads_lines() == "0" and time.time() < until:
    time.sleep(0.02)
print(running, reads_lines())
`,
  );
  const said = execFileSync(
    "python3",
    [script, process.execPath, path.resolve(import.meta.dirname, "../../.."), program],
    { encoding: "utf8", timeout: 30_000 },
  );
  const [running, killed] = said.trim().split(" ");
  return { running: running === "1", killed: killed === "1" };
}

describe.skipIf(!hasPython || process.platform === "win32")("a guard that ends while the chat runs", () => {
  it("leaves the keys to the chat when another guard takes its place, and that one still puts the terminal right", () => {
    expect(lineMode('guardScreen("\\u001b]111\\u001b\\\\\\u001b[?1049l");')).toEqual({
      running: false, // every key would else wait for an Enter
      killed: true,
    });
  }, 40_000);
});

describe.skipIf(!hasPython || process.platform === "win32")("early raw-mode crash guard", () => {
  it.each([1, 5, 10, 25, 50])(
    "restores canonical input and echo after SIGKILL at %ims",
    async (delayMs) => {
      expect(await runRawKill(delayMs)).toEqual({ canonical: true, echo: true });
    },
    40_000,
  );
});
