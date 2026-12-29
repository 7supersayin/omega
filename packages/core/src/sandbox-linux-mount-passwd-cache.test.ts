import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  failUserInfoOnce: false,
  failPasswdOnce: false,
  fakeAccountHome: "",
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: ((file: Parameters<typeof actual.readFileSync>[0], ...rest: unknown[]) => {
      if (file === "/etc/passwd" && state.failPasswdOnce) {
        state.failPasswdOnce = false;
        const err = new Error("transient passwd read error") as NodeJS.ErrnoException;
        err.code = "EIO";
        throw err;
      }
      return (actual.readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof actual.readFileSync,
  };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    userInfo: ((...args: unknown[]) => {
      if (state.failUserInfoOnce) {
        state.failUserInfoOnce = false;
        const err = new Error("transient userInfo error") as NodeJS.ErrnoException;
        err.code = "EMFILE";
        throw err;
      }
      const real = (actual.userInfo as (...a: unknown[]) => os.UserInfo<string>)(...args);
      return state.fakeAccountHome !== "" ? { ...real, homedir: state.fakeAccountHome } : real;
    }) as typeof actual.userInfo,
  };
});

const { planLinuxMountConfinement } = await import("./sandbox-linux-mount-confinement.js");

const temps: string[] = [];
afterEach(() => {
  state.failUserInfoOnce = false;
  state.failPasswdOnce = false;
  state.fakeAccountHome = "";
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform !== "linux")("passwd homes cache resilience", () => {
  it("does not cache transient userInfo() or /etc/passwd failures and hides account stores once reads recover", () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "omega-passwd-cache-"));
    temps.push(base);
    const workspace = path.join(base, "work");
    const envHome = path.join(base, "env-home");
    const accountHome = path.join(base, "account-home");
    const awsDir = path.join(accountHome, ".aws");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(envHome, { recursive: true });
    mkdirSync(awsDir, { recursive: true });
    writeFileSync(path.join(awsDir, "credentials"), "secret\n");
    state.fakeAccountHome = accountHome;

    const prevHome = process.env.HOME;
    process.env.HOME = envHome;
    try {
      // First call experiences transient userInfo() + /etc/passwd failure; must NOT poison cache.
      state.failUserInfoOnce = true;
      state.failPasswdOnce = true;
      const duringOutage = planLinuxMountConfinement({ root: workspace, hideHomeSecrets: true });
      expect(duringOutage.hidden).not.toContain(realpathSync(awsDir));

      // Second call succeeds: must re-read and hide the account's credential store.
      const afterRecovery = planLinuxMountConfinement({ root: workspace, hideHomeSecrets: true });
      expect(afterRecovery.hidden).toContain(realpathSync(awsDir));
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
  });
});
