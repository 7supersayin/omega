import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalSandboxProvider } from "../../harness-os-sandbox.js";
import { spawnCapped, type SpawnCappedOptions } from "./exec.js";

const groups = new Set<number>();
let dir = "";

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), "omega-exec-exit-")));
});

afterEach(async () => {
  for (const pid of groups) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The group has already ended.
    }
  }
  groups.clear();
  await rm(dir, { recursive: true, force: true });
});

function run(script: string, options: Partial<SpawnCappedOptions> = {}) {
  return spawnCapped({
    command: "/bin/sh",
    args: ["-c", script],
    cwd: dir,
    timeoutMs: 5_000,
    maxOutputBytes: 1_024,
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
    onSpawned: (pid) => {
      groups.add(pid);
      return () => {};
    },
    ...options,
  });
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function ended(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 40 && isRunning(pid); tries += 1)
    await new Promise((resolve) => setTimeout(resolve, 50));
  return !isRunning(pid);
}

const pidIn = async (file: string): Promise<number> =>
  Number(await readFile(path.join(dir, file), "utf8"));

describe.skipIf(process.platform === "win32")("a command that leaves a process behind", () => {
  it.each(["sleep 60 > /dev/null 2>&1 &", "sleep 60 &"])(
    "settles when the command itself ends: %s",
    async (left) => {
      const result = await run(`${left} echo $! > pid; echo started; echo problem >&2; exit 3`);
      expect(result).toMatchObject({
        exitCode: 3,
        timedOut: false,
        stdout: "started\n",
        stderr: "problem\n",
      });
      expect(result.signal).toBeUndefined();
      expect(isRunning(await pidIn("pid"))).toBe(true);
    },
  );

  it("is no timeout when the time limit passes right after the command has ended", async () => {
    const result = await run("sleep 60 & sleep 0.4", { timeoutMs: 550 });
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
  });

  it("keeps what arrives shortly after the end, and passes on nothing later", async () => {
    const seen: string[] = [];
    const result = await run("(sleep 0.05; echo soon; sleep 0.8; echo late) & echo first", {
      onOutput: ({ data }) => void seen.push(data),
    });
    expect(result.stdout).toBe("first\nsoon\n");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(seen.join("")).toBe("first\nsoon\n");
  });

  it("still reads everything a command writes that leaves nothing behind", async () => {
    const result = await run("head -c 3000000 /dev/zero", { maxOutputBytes: 4_000_000 });
    expect(result).toMatchObject({ exitCode: 0, stdoutBytes: 3_000_000, truncated: false });
  });

  it.each(["timeout", "cancel"])(
    "ends with SIGKILL what does not listen to SIGTERM: %s",
    async (how) => {
      const controller = new AbortController();
      const script = `sh -c 'trap "" TERM; echo $$ > pid; while :; do sleep 0.1; done' & while :; do sleep 0.1; done`;
      const timer = setTimeout(() => how === "cancel" && controller.abort(), 500);
      const result = await run(script, {
        timeoutMs: how === "timeout" ? 500 : 10_000,
        signal: controller.signal,
      });
      clearTimeout(timer);
      expect(result.timedOut).toBe(how === "timeout");
      expect(result.cancelled).toBe(how === "cancel" ? true : undefined);
      expect(await ended(await pidIn("pid"))).toBe(true);
    },
  );

  it("ends with the workspace", async () => {
    const provider = createLocalSandboxProvider({ baseDir: dir });
    const workspace = await provider.createWorkspace();
    const result = await provider.exec(workspace, {
      command: "sh",
      args: ["-c", "sleep 60 & echo $!"],
      timeoutMs: 5_000,
    });
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    const pid = Number(result.stdout);
    expect(isRunning(pid)).toBe(true);
    await provider.destroyWorkspace(workspace);
    expect(await ended(pid)).toBe(true);
  });
});
