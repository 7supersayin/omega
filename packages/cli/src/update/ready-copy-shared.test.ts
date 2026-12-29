// Two places where an update beside open windows met others: a container whose process 1 is omega, and a folder that several
// people may write.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPidAlive } from "./auto-update.js";
import { processInfo } from "./process-info.js";
import { keepAsReady, npmPackageDir, READY_DIR } from "./ready-copy.js";

vi.mock("./process-info.js", () => ({ processInfo: vi.fn() }));
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("process 1", () => {
  it.each([
    ["omega", true],
    ["omega /opt/omega", true],
    ["omega-launcher", true],
    ["/sbin/init splash", false],
    ["sh -c omega gateway", false],
    ["omegas", false],
  ])("counts as a running omega only when it is one: %s", (command, isOmega) => {
    vi.mocked(processInfo).mockReturnValue({ startedAt: 0, command });
    expect(isPidAlive(1)).toBe(isOmega);
  });

  it("does not count when the system does not tell what it is", () => {
    vi.mocked(processInfo).mockReturnValue(undefined);
    expect(isPidAlive(1)).toBe(false);
    expect([isPidAlive(0), isPidAlive(-1), isPidAlive(process.pid)]).toEqual([false, false, true]);
  });
});

it.skipIf(process.platform === "win32")(
  "a second person who may write npm's folder may write the folder of the ready versions too",
  () => {
    const prefix = mkdtempSync(path.join(tmpdir(), "omega-shared-"));
    roots.push(prefix);
    const live = npmPackageDir(prefix, "@future-agi/omega");
    mkdirSync(live, { recursive: true });
    chmodSync(live, 0o775);
    const before = process.umask(0o022);
    try {
      const staging = mkdtempSync(path.join(prefix, "staging-"));
      keepAsReady(staging, prefix, "@future-agi/omega", "1.4.0");
    } finally {
      process.umask(before);
    }
    expect(statSync(path.join(live, READY_DIR)).mode & 0o777).toBe(0o775);
  },
);
