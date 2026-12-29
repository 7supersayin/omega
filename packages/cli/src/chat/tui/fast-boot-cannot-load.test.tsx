// The first screen of `omega chat` when the chat behind it cannot be loaded, as with a file missing from the package.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { render as renderToTest } from "ink-testing-library";
import type { ReactElement } from "react";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  screen: undefined as unknown,
  look: undefined as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock("ink", async (original) => ({
  ...(await original<typeof import("ink")>()),
  render: (screen: unknown) => {
    seen.screen = screen;
    return { waitUntilExit: async () => {}, unmount: () => {} };
  },
}));
vi.mock("../../chat-command/update-notice.js", () => {
  seen.look = vi.fn(async () => {});
  return { maybeShowChatUpdateNotice: seen.look };
});
vi.mock("./load-app.js", async (original) => ({
  ...(await original<typeof import("./load-app.js")>()),
  loadChatApp: async () => {
    throw Object.assign(new Error("Cannot find module"), { code: "ERR_MODULE_NOT_FOUND" });
  },
}));
// The real words load the core of the program, which takes long on a busy machine; turn-error-copy.test.ts has them.
vi.mock("./turn-error-copy.js", () => ({ formatTuiStartupException: () => "Startup failed." }));
const { tryRunFastChatTui } = await import("./fast-boot.js");

const FAILED = Symbol.for("omega.start-failed");
const host = globalThis as { [FAILED]?: (error: unknown) => void };
const home = mkdtempSync(path.join(os.tmpdir(), "omega-fb-cannot-load-"));
const failed = vi.fn();
const LOADS = { timeout: 10_000 };
let exitCode: typeof process.exitCode;
beforeEach(() => {
  exitCode = process.exitCode;
  host[FAILED] = failed;
});
afterEach(() => {
  process.exitCode = exitCode;
  delete host[FAILED];
  vi.clearAllMocks();
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

it.each([
  ["a new chat", []],
  ["a chat that was asked for by its name", ["--session", "s1"]],
])(
  "tells the launcher, looks for a repaired version, and leaves with exit code 1: %s",
  async (_name, args) => {
    const env = { ...process.env, HOME: home, OMEGA_HOME: path.join(home, ".omega") };
    const exit = vi.fn();
    const hooks = { env, stdinIsTty: true, markOwnsProcess: () => {}, exit };
    await tryRunFastChatTui(["--workspace", home, ...args], hooks);
    const { stdin, lastFrame, unmount } = renderToTest(seen.screen as ReactElement);
    await vi.waitFor(() => expect(lastFrame()).toContain("Press R to try again"), LOADS);
    expect(failed.mock.calls.map(([error]) => error.code)).toEqual(["ERR_MODULE_NOT_FOUND"]);
    expect(seen.look.mock.calls.map((call) => call.at(-1))).toEqual([0]); // at once: nothing else is loading
    stdin.write("r");
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(lastFrame()).toContain("Press R to try again"), LOADS);
    expect(seen.look).toHaveBeenCalledTimes(1);
    stdin.write("\u0003");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(1));
    unmount();
  },
  30_000,
);
