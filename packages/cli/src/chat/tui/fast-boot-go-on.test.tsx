/** The command that goes on with a chat names the options of a plain start too, which does not go through `chatCommand`. */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { render as renderToTest } from "ink-testing-library";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { goOnCommand, rememberLaunch } from "../go-on-command.js";

const seen = vi.hoisted(() => ({
  screen: undefined as unknown,
  prepared: undefined as { readonly command: string; readonly note: string } | undefined,
  goOn: undefined as (() => { readonly command: string; readonly note: string }) | undefined,
}));

vi.mock("ink", async (original) => ({
  ...(await original<typeof import("ink")>()),
  render: (screen: unknown) => {
    seen.screen = screen;
    return { waitUntilExit: async () => {}, unmount: () => {} };
  },
}));
vi.mock("../../chat-command/update-notice.js", () => ({
  maybeShowChatUpdateNotice: async () => {},
}));
vi.mock("./load-app.js", async (original) => ({
  ...(await original<typeof import("./load-app.js")>()),
  loadChatApp: async () => ({
    // The app is made here for real. What it says about going on has to be right from its first picture on.
    prepareChatTuiLaunch: async (
      ...given: Parameters<typeof import("./entry.js").prepareChatTuiLaunch>
    ) => {
      const { prepareChatTuiLaunch } = await import("./entry.js");
      (await prepareChatTuiLaunch(...given)).disposeRejectionHandler();
      seen.prepared = seen.goOn!();
      return new Promise(() => {});
    },
  }),
}));

const { tryRunFastChatTui } = await import("./fast-boot.js");
let home = "";
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "omega-fb-go-on-"));
  seen.prepared = undefined;
  seen.goOn = () => goOnCommand();
  for (const name of Object.keys(process.env))
    if (name.startsWith("OMEGA_")) vi.stubEnv(name, undefined);
  vi.stubEnv("HOME", home);
  vi.stubEnv("OMEGA_HOME", path.join(home, "own-place"));
  rememberLaunch([], {});
});
afterEach(() => {
  rememberLaunch([], {});
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("a plain start keeps its provider, model and folder for the command that goes on, and names its settings", async () => {
  vi.stubEnv("OMEGA_CHAT_COST_BUDGET_USD", "3");
  const isHandled = await tryRunFastChatTui(
    ["--backend=openai", "--model", "gpt-4o-mini", "--workspace", home],
    { env: process.env, stdinIsTty: true, markOwnsProcess: () => {}, exit: () => {} },
  );
  expect(isHandled).toBe(true);
  const { unmount } = renderToTest(seen.screen as ReactElement);
  await vi.waitFor(() => expect(seen.prepared).toBeDefined(), { timeout: 60_000 });
  expect(seen.prepared!.command).toBe(
    `omega chat --continue --backend openai --model gpt-4o-mini --workspace ${home}`,
  );
  expect(seen.prepared!.note).toContain("OMEGA_CHAT_COST_BUDGET_USD");
  expect(seen.prepared!.note).toContain("OMEGA_HOME");
  unmount();
}, 90_000);
