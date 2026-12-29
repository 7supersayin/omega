import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  injectCode: undefined as string | undefined,
  injectPid: 0,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: ((file: Parameters<typeof actual.readFileSync>[0], ...rest: unknown[]) => {
      if (state.injectCode !== undefined && file === `/proc/${state.injectPid}/stat`) {
        const err = new Error(`injected ${state.injectCode}`) as NodeJS.ErrnoException;
        err.code = state.injectCode;
        throw err;
      }
      return (actual.readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof actual.readFileSync,
  };
});

const { governedProcessSnapshotAsync } = await import("./governed-process-groups.js");

afterEach(() => {
  state.injectCode = undefined;
  state.injectPid = 0;
});

describe.skipIf(process.platform !== "linux")(
  "governedProcessSnapshotAsync /proc error fallback",
  () => {
    it.each(["EMFILE", "EIO"] as const)(
      "falls back to ps instead of dropping live processes when /proc/<pid>/stat throws %s",
      async (code) => {
        state.injectPid = process.pid;
        state.injectCode = code;
        const rows = await governedProcessSnapshotAsync();
        expect(rows.some((row) => row.pid === process.pid)).toBe(true);
      },
    );
  },
);
