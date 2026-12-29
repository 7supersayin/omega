import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawnSync = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: (...args: unknown[]) => spawnSync(...args),
}));

const hasPython =
  process.platform === "linux" && (existsSync("/usr/bin/python3") || existsSync("/bin/python3"));

describe.skipIf(!hasPython)("the python3 that ends the processes of a command", () => {
  const command = { command: "ls", args: ["-la"] };
  beforeEach(() => {
    spawnSync.mockReset();
    vi.resetModules();
  });
  const wrap = async () => (await import("./sandbox-orphan-reap.js")).withSandboxCommandReaper;

  it("is not used without its ctypes module: the command runs as it is", async () => {
    spawnSync.mockReturnValue({ status: 1 });
    const withReaper = await wrap();
    expect(withReaper(command, "token")).toBe(command);
    expect(withReaper(command, "token")).toBe(command);
    expect(spawnSync).toHaveBeenCalledTimes(1);
    const [, args, options] = spawnSync.mock.calls[0] as [
      string,
      string[],
      { cwd: string; env: object },
    ];
    expect(args).toEqual(["-I", "-S", "-c", "import ctypes"]);
    expect(options).toMatchObject({ cwd: "/", env: { PATH: "/usr/bin:/bin" } });
  });

  it.each([
    ["with the module", { status: 0 }],
    ["when the check was cut off", { status: null, signal: "SIGTERM" }],
  ])("is used %s", async (_when, result) => {
    spawnSync.mockReturnValue(result);
    const wrapped = (await wrap())(command, "token");
    expect(wrapped.command).toMatch(/\/python3$/u);
    expect(wrapped.args.slice(-2)).toEqual(["ls", "-la"]);
  });

  it("is not asked about for a command without read-only paths", async () => {
    expect((await wrap())(command, undefined)).toBe(command);
    expect(spawnSync).not.toHaveBeenCalled();
  });
});
