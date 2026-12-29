import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SandboxTempDirectory } from "./sandbox-temp-directory.js";

const SCRATCH_BASE = fileURLToPath(new URL("../../../.omega/tmp/", import.meta.url));
let fileRoot = "";

beforeAll(async () => {
  await mkdir(SCRATCH_BASE, { recursive: true });
  fileRoot = await mkdtemp(path.join(SCRATCH_BASE, "omega-confined-tmpdir-"));
});

afterAll(async () => {
  if (fileRoot !== "") await rm(fileRoot, { recursive: true, force: true });
});

describe("confined shell private TMPDIR when /tmp is blocked and /run/user/<uid> is absent", () => {
  it("grants a private temp directory when host /tmp is blocked under confinement, even without XDG_RUNTIME_DIR or /run/user/<uid>", async () => {
    const parent = await mkdtemp(path.join(fileRoot, "unit-"));
    const temp = new SandboxTempDirectory({
      mode: "private",
      parent,
      platform: "linux",
      userRuntimeDirectoryUsable: () => false,
    });
    const unconfinedEnv: NodeJS.ProcessEnv = {};
    expect(await temp.applyTo(unconfinedEnv, [])).toBeUndefined();
    expect(unconfinedEnv.TMPDIR).toBeUndefined();
    expect(temp.describe().withheld).toBeDefined();

    const confinedEnv: NodeJS.ProcessEnv = {};
    const granted = await temp.applyTo(confinedEnv, [], { hostTmpBlocked: true });
    expect(granted).toBeDefined();
    expect(path.dirname(granted!)).toBe(parent);
    expect([confinedEnv.TMPDIR, confinedEnv.TMP, confinedEnv.TEMP]).toEqual([
      granted,
      granted,
      granted,
    ]);
    expect(temp.describe().withheld).toBeUndefined();
    await temp.release();
  });
});

describe.skipIf(process.platform !== "linux")(
  "LocalSandbox Linux confinement with missing /run/user/<uid>",
  () => {
    const realGeteuid = Object.getOwnPropertyDescriptor(process, "geteuid");
    const sandboxes: Array<{ dispose(): Promise<void> }> = [];

    afterEach(async () => {
      if (realGeteuid !== undefined) Object.defineProperty(process, "geteuid", realGeteuid);
      else delete (process as { geteuid?: unknown }).geteuid;
      vi.unstubAllEnvs();
      for (const sb of sandboxes.splice(0)) await sb.dispose();
    });

    it("exports a writable private TMPDIR so mktemp and $TMPDIR scripts succeed while /tmp remains denied", async () => {
      // Simulate a Linux container without /run/user/<uid>, XDG_RUNTIME_DIR, or host TMPDIR.
      Object.defineProperty(process, "geteuid", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: () => 999999,
      });
      vi.stubEnv("XDG_RUNTIME_DIR", "");
      vi.stubEnv("TMPDIR", "");
      vi.stubEnv("TMP", "");
      vi.stubEnv("TEMP", "");

      const { LocalSandbox } = await import("./sandbox.js");
      const root = await mkdtemp(path.join(fileRoot, "ws-"));
      const sandbox = new LocalSandbox({
        mode: "local",
        root,
        confineShell: "auto",
        tempDirectory: "private",
      });
      sandboxes.push(sandbox);

      const confinement = sandbox.describeConfinement();
      if (confinement.shell.writeConfinement !== "enforced") {
        // Host kernel lacks Landlock/mount confinement; nothing to assert for kernel enforcement.
        return;
      }

      const result = await sandbox.run({
        command: "/bin/sh",
        args: [
          "-c",
          'set -e; test -n "$TMPDIR"; f=$(mktemp); printf ok > "$f"; printf py > "$TMPDIR/n.py"; printf "%s|%s|%s" "$TMPDIR" "$(cat "$f")" "$(cat "$TMPDIR/n.py")"',
        ],
      });
      expect(result.exitCode, result.stderr).toBe(0);
      const [reportedTmp, mktempVal, scriptVal] = result.stdout.split("|");
      expect(reportedTmp).toContain("omega-tmp-");
      expect(mktempVal).toBe("ok");
      expect(scriptVal).toBe("py");

      // Verify /tmp itself is still confined (cannot create files directly in /tmp).
      const probeName = `omega-confined-probe-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const escape = await sandbox.run({
        command: "/bin/sh",
        args: ["-c", `touch "/tmp/${probeName}"`],
      });
      expect(escape.exitCode).not.toBe(0);
    });
  },
);
