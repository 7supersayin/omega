import { scryptSync } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import {
  checkLiveCredentialBeforeTurn,
  resolveLiveCredentialSnapshot,
} from "./live-credential-guard.js";

vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  return { ...real, scryptSync: vi.fn(real.scryptSync) };
});

const env = (key: string): NodeJS.ProcessEnv => ({
  OMEGA_MODEL_BASE_URL: "http://127.0.0.1:9/v1",
  OMEGA_MODEL_API_KEY: key,
});
beforeEach(() => void vi.mocked(scryptSync).mockClear());

it("makes the slow digest of a credential once, and still sees each change of it", async () => {
  const first = await resolveLiveCredentialSnapshot("gateway", env("fake-key-one"));
  for (let message = 0; message < 5; message += 1) {
    const check = await checkLiveCredentialBeforeTurn({
      vendor: "gateway",
      previousSnapshot: first,
      env: env("fake-key-one"),
    });
    expect(check.status).toBe("unchanged");
  }
  expect(scryptSync).toHaveBeenCalledTimes(1);

  const other = await checkLiveCredentialBeforeTurn({
    vendor: "gateway",
    previousSnapshot: first,
    env: env("fake-key-two"),
  });
  expect(other.status).toBe("changed");
  expect(scryptSync).toHaveBeenCalledTimes(2);
  const back = await checkLiveCredentialBeforeTurn({
    vendor: "gateway",
    previousSnapshot: first,
    env: env("fake-key-one"),
  });
  expect(back.status).toBe("unchanged");
});
