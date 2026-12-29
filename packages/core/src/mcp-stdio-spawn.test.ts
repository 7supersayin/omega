import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  KILL_LATER,
  ambientMcpStdioNames,
  mcpStdioSpawnPlan,
  resolveWindowsCommand,
  terminateMcpStdioChild,
  type McpStdioSpawnHost,
} from "./mcp-stdio-spawn.js";

function windowsHost(files: readonly string[]): McpStdioSpawnHost {
  return {
    platform: "win32",
    env: {
      Path: "C:\\Program Files\\nodejs;C:\\Windows\\System32",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
    },
    isFile: (candidate) => files.some((file) => file.toLowerCase() === candidate.toLowerCase()),
  };
}

describe("ambientMcpStdioNames", () => {
  const names = ["PATH", "HTTPS_PROXY", "ALL_PROXY", "https_proxy", "all_proxy"];

  it("takes both spellings where they are two variables, and leaves out a granted one", () => {
    expect(ambientMcpStdioNames(names, undefined, "linux")).toEqual(names);
    expect(ambientMcpStdioNames(names, { https_proxy: "http://granted.test" }, "linux")).toEqual([
      "PATH",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "all_proxy",
    ]);
  });

  it("on Windows takes each variable once, and not at all when the server grants it in any spelling", () => {
    expect(ambientMcpStdioNames(names, undefined, "win32")).toEqual([
      "PATH",
      "HTTPS_PROXY",
      "ALL_PROXY",
    ]);
    const granted = { Path: "C:\\tools", https_proxy: "http://granted.test" };
    expect(ambientMcpStdioNames(names, granted, "win32")).toEqual(["ALL_PROXY"]);
  });
});

describe("mcpStdioSpawnPlan", () => {
  it("spawns directly off Windows, with arguments unchanged", () => {
    const host: McpStdioSpawnHost = { platform: "linux", env: {}, isFile: () => false };
    expect(mcpStdioSpawnPlan("npx", ["-y", "a b&c"], host)).toEqual({
      command: "npx",
      args: ["-y", "a b&c"],
    });
  });

  it("spawns a Windows .exe directly even when its path has spaces", () => {
    const host = windowsHost(["C:\\Program Files\\nodejs\\node.exe"]);
    expect(
      mcpStdioSpawnPlan(
        "C:\\Program Files\\nodejs\\node.exe",
        ["server.js", "D:\\My Projects"],
        host,
      ),
    ).toEqual({
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: ["server.js", "D:\\My Projects"],
    });
    expect(resolveWindowsCommand("node", host)).toBe("C:\\Program Files\\nodejs\\node.EXE");
  });

  it("runs a .cmd shim under Program Files through cmd.exe with the path and each argument quoted", () => {
    const host = windowsHost(["C:\\Program Files\\nodejs\\npx.cmd"]);
    const plan = mcpStdioSpawnPlan(
      "npx",
      ["-y", "@scope/server", "D:\\My Projects\\notes", "https://x.example/?a=1&b=2"],
      host,
    );
    expect(plan).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: [
        "/d",
        "/e:on",
        "/v:off",
        "/s",
        "/c",
        '""C:\\Program Files\\nodejs\\npx.CMD" "-y" "@scope/server" "D:\\My Projects\\notes" "https://x.example/?a=1&b=2""',
      ],
      windowsVerbatimArguments: true,
    });
    // No caret anywhere: cmd.exe would still split a caret-escaped `Program^ Files` at the space.
    expect(plan.args.join(" ")).not.toContain("^");
  });

  it("keeps quotes balanced, so a batch file's second parse never sees a metacharacter outside quotes", () => {
    const host = windowsHost(["C:\\Program Files\\nodejs\\npx.cmd"]);
    const line = (arg: string) => mcpStdioSpawnPlan("npx", [arg], host).args.at(-1);
    // A quote is doubled (never \" plus carets): `"&calc.exe` stays one literal argument.
    expect(line('a"&calc.exe')).toBe('""C:\\Program Files\\nodejs\\npx.CMD" "a""&calc.exe""');
    // Backslashes double only before a quote or the closing quote.
    expect(line('C:\\dir\\"x')).toBe('""C:\\Program Files\\nodejs\\npx.CMD" "C:\\dir\\\\""x""');
    expect(line("C:\\dir\\")).toBe('""C:\\Program Files\\nodejs\\npx.CMD" "C:\\dir\\\\""');
    expect(line("")).toBe('""C:\\Program Files\\nodejs\\npx.CMD" """');
    for (const arg of ['a"&calc.exe', 'x" | whoami & "', "^&|<>()!,;="]) {
      const quotes = (line(arg)!.match(/"/g) ?? []).length;
      expect(quotes % 2).toBe(0);
    }
  });

  it("neutralises %VAR% expansion in the shim path and in arguments", () => {
    const host = windowsHost(["C:\\Tools 100%\\npx.cmd"]);
    const plan = mcpStdioSpawnPlan("C:\\Tools 100%\\npx.cmd", ["%PATH%", "50%"], host);
    expect(plan.args.at(-1)).toBe(
      '""C:\\Tools 100%%cd:~,%\\npx.cmd" "%%cd:~,%PATH%%cd:~,%" "50%%cd:~,%""',
    );
  });

  it("refuses a CR or LF in an argument run through cmd.exe, since cmd.exe cannot escape it", () => {
    const host = windowsHost(["C:\\Program Files\\nodejs\\npx.cmd"]);
    expect(() => mcpStdioSpawnPlan("npx", ["-y", "pkg\r\ncalc.exe"], host)).toThrow(/line breaks/);
    expect(() => mcpStdioSpawnPlan("npx", ["a\nb"], host)).toThrow(/line breaks/);
    // A direct .exe spawn has no cmd.exe parse, so its arguments pass unchanged.
    const exe = windowsHost(["C:\\Program Files\\nodejs\\node.exe"]);
    expect(mcpStdioSpawnPlan("node", ["a\nb"], exe).args).toEqual(["a\nb"]);
  });

  it("finds a quoted shim name, since cmd.exe ignores quotes in command names", () => {
    const host = windowsHost(["C:\\Program Files\\nodejs\\npx.cmd"]);
    expect(mcpStdioSpawnPlan('"npx"', ["-y"], host).args.at(-1)).toBe(
      '""C:\\Program Files\\nodejs\\npx.CMD" "-y""',
    );
  });

  it("finds a relative command path in the server's working directory, where it runs", () => {
    const host = { ...windowsHost(["D:\\repo\\tools\\server.cmd"]), cwd: "D:\\repo" };
    const plan = mcpStdioSpawnPlan(".\\tools\\server", ["--stdio"], host);
    expect(plan.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(plan.args.at(-1)).toBe('""D:\\repo\\tools\\server.CMD" "--stdio""');
  });

  it("reads a shim name with trailing dots and spaces as Windows does, and still runs it through cmd.exe", () => {
    const host: McpStdioSpawnHost = {
      platform: "win32",
      env: { PATHEXT: ".CMD" },
      isFile: (candidate) => candidate === "C:\\tools\\npx.cmd. \t",
    };
    expect(mcpStdioSpawnPlan("C:\\tools\\npx.cmd. \t", ["-y"], host).command).toBe("cmd.exe");
  });

  it("decides a long run of dots and whitespace in the command in linear time", () => {
    // `/[.\s]+$/` restarted its scan at every one of these: quadratic, tens of seconds on a run this long.
    const command = `C:\\tools\\a${". \t".repeat(100_000)}b.exe`;
    const host: McpStdioSpawnHost = {
      platform: "win32",
      env: { PATHEXT: ".CMD" },
      isFile: (candidate) => candidate === command,
    };
    const started = performance.now();
    expect(mcpStdioSpawnPlan(command, [], host)).toEqual({ command, args: [] });
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe.skipIf(process.platform === "win32")("terminateMcpStdioChild", () => {
  it.each([
    ["kills a server that ignores SIGTERM and the end of its input", "", [null, "SIGKILL"]],
    [
      "lets a server that ignores SIGTERM save when its input ends",
      'process.stdin.resume().on("end", () => setTimeout(() => process.exit(7), 200));',
      [7, null],
    ],
    [
      "lets a server take 2.5 seconds to save after SIGTERM",
      'process.on("SIGTERM", () => setTimeout(() => process.exit(7), 2_500));',
      [7, null],
    ],
  ])("%s", { timeout: 30_000 }, async (_name, saves, exit) => {
    const script = `process.on("SIGTERM", () => {}); setInterval(() => {}, 60_000); ${saves} console.log("up");`;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "ignore"] });
    await once(child.stdout, "data");
    terminateMcpStdioChild(child);
    expect(await once(child, "exit")).toEqual(exit);
  });

  // What omega does when a chat is left: it asks its servers to end, and is gone a moment later.
  const leave = async (server: string, ends: string): Promise<{ pid: number; took: number }> => {
    const script = `import { spawn } from "node:child_process";
      import { terminateMcpStdioChild } from ${JSON.stringify(fileURLToPath(new URL("./mcp-stdio-spawn.ts", import.meta.url)))};
      const server = spawn(process.execPath, ["-e", ${JSON.stringify(`${server} setInterval(() => {}, 60_000); console.log("up");`)}], { stdio: ["pipe", "pipe", "ignore"] });
      server.stdout.once("data", () => { terminateMcpStdioChild(server); console.log(server.pid, Date.now()); setTimeout(() => { ${ends} }, 50); });`;
    const omega = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        cwd: fileURLToPath(new URL(".", import.meta.url)),
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let said = "";
    omega.stdout.on("data", (text: Buffer) => (said += String(text)));
    await once(omega, "exit");
    const [pid = 0, asked = 0] = said.trim().split(" ").map(Number);
    return { pid, took: Date.now() - asked };
  };
  const isThere = (pid: number): boolean => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const DEAF = 'process.on("SIGTERM", () => {});';

  it.each([
    ["ends", "process.exit(0);"],
    ["ends with an error", 'throw new Error("the chat broke");'],
  ])(
    "a server that ignores SIGTERM does not outlive an omega that %s",
    { timeout: 40_000 },
    async (_name, ends) => {
      const { pid, took } = await leave(DEAF, ends);
      expect(took).toBeLessThan(1_500); // nobody waits for it
      expect(isThere(pid)).toBe(true); // it still has its time to save
      await sleep(6_000 - took);
      expect(isThere(pid)).toBe(false);
    },
  );

  it("a server that takes 2.5 seconds to save has them after omega is gone too", {
    timeout: 40_000,
  }, async () => {
    const { pid, took } = await leave(
      'process.on("SIGTERM", () => setTimeout(() => process.exit(0), 2_500));',
      "process.exit(0);",
    );
    await sleep(1_800 - took);
    expect(isThere(pid)).toBe(true);
    await sleep(1_700);
    expect(isThere(pid)).toBe(false);
  });

  it.each([
    ["is killed when its time is over", "began at nine", true],
    [
      "is left alone when it is another program with the number of the server",
      "began at ten",
      false,
    ],
  ])("what still runs after omega %s", { timeout: 30_000 }, async (_name, later, killed) => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-kill-later-"));
    try {
      const began = path.join(dir, "began");
      const gone = path.join(dir, "gone");
      await writeFile(began, "began at nine");
      // A `ps` that takes its time: what it says has to be there before omega ends, not after.
      const slow = `ps() { sleep 0.3; cat "$BEGAN"; }\nkill() { : > "$GONE"; }\n`;
      const env = { PATH: "/usr/bin:/bin", BEGAN: began, GONE: gone };
      spawnSync("/bin/sh", ["-c", slow + KILL_LATER, "omega", "1", "none"], {
        stdio: "ignore",
        env,
      });
      await writeFile(began, later);
      await sleep(3_000);
      expect(existsSync(gone)).toBe(killed);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("kills nobody where there is no sleep: a server keeps its time to save", {
    timeout: 30_000,
  }, async () => {
    const server = spawn("sleep", ["60"]);
    await once(server, "spawn");
    const env = { PATH: "/none" };
    spawnSync("/bin/sh", ["-c", KILL_LATER, "omega", "1", String(server.pid)], {
      stdio: "ignore",
      env,
    });
    await sleep(500);
    expect(server.signalCode).toBeNull();
    server.kill("SIGKILL");
    await once(server, "exit");
  });

  it("holds no listener of its own once the servers are gone", { timeout: 30_000 }, async () => {
    const before = process.listenerCount("exit");
    const child = spawn("cat");
    await once(child, "spawn");
    terminateMcpStdioChild(child);
    expect(process.listenerCount("exit")).toBe(before + 1);
    await once(child, "exit");
    expect(process.listenerCount("exit")).toBe(before);
  });

  it("does not wait for standard error that a process the server started still holds", {
    timeout: 30_000,
  }, async () => {
    const pipes = () =>
      process.getActiveResourcesInfo().filter((name) => name === "PipeWrap").length;
    const before = pipes();
    const child = spawn("sh", ["-c", "sleep 5 & echo up >&2; wait"], {
      stdio: ["pipe", "ignore", "pipe"],
    });
    await once(child.stderr, "data");
    child.stderr.resume();
    terminateMcpStdioChild(child);
    await once(child, "exit");
    expect(pipes()).toBeLessThanOrEqual(before);
    child.stderr.destroy();
  });
});
