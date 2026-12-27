/** In the full screen Omega's own search leaves out what a rule of the person's own profile closes, and a command that would show it is refused with that hint. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelProvider } from "@omega/core";
import { afterEach, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { userPermissionProfilesPath } from "../permission-profiles.js";
import { createLiveTuiController } from "./live-controller.js";

const disposers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose();
  vi.unstubAllEnvs();
});

it.each([false, true])(
  "with nobody there: %s",
  async (headless) => {
    const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-own-rules-")));
    disposers.push(() => rmSync(scratch, { recursive: true, force: true }));
    const shop = path.join(scratch, "shop");
    for (const [name, text] of [
      ["vault/x.txt", "WORD of the house\n"],
      ["src/a.txt", "WORD here\n"],
    ] as const) {
      mkdirSync(path.dirname(path.join(shop, name)), { recursive: true });
      writeFileSync(path.join(shop, name), text);
    }
    vi.stubEnv("OMEGA_HOME", path.join(scratch, "home"));
    vi.stubEnv("OMEGA_BRAIN_DIR", path.join(scratch, "brain"));
    const profiles = userPermissionProfilesPath(process.env);
    mkdirSync(path.dirname(profiles), { recursive: true });
    const tools = { deny: ["Read(./vault/**)"] };
    writeFileSync(
      profiles,
      JSON.stringify({ profiles: { careful: { mode: "full-access", tools } } }),
    );
    recordDirectoryTrustDecision({
      workspaceRoot: shop,
      decision: "trusted",
      sessionId: "own-rules",
      env: process.env,
    });

    const calls = [
      { id: "own", name: "grep", arguments: { pattern: "WORD" } },
      { id: "line", name: "shell", arguments: { command: "grep -r WORD ." } },
    ];
    const seen: string[] = [];
    const provider: ModelProvider = {
      id: "fixture",
      supports: ["text"],
      generate: async ({ messages }) => {
        seen.push(JSON.stringify(messages));
        const next = calls[messages.filter(({ role }) => role === "tool").length];
        return next === undefined ? { content: "Done." } : { content: "", toolCalls: [next] };
      },
    };
    const controller = createLiveTuiController({
      io: { provider, memory: new InMemoryMemoryStore(), workspace: shop, env: process.env },
      args: [
        "--model",
        provider.id,
        "--session",
        "own-rules",
        "--no-society-auto",
        "--permission-profile",
        "careful",
      ],
      workspaceRoot: shop,
      ...(headless ? { headless } : {}),
    });
    disposers.push(async () => {
      if (controller.shutdown === undefined) controller.stop();
      else await controller.shutdown();
    });
    let settled = 0;
    const nothing = (): void => {};
    await controller.start({
      onMessage: nothing,
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
      onStatus: ({ settledTurn }) => void (settledTurn === true && (settled += 1)),
      onApproval: nothing,
      onModelOptions: nothing,
      onExit: nothing,
    });
    controller.submit("Where is WORD?");
    await vi.waitFor(() => expect(settled).toBe(1), { timeout: 30_000 });
    const last = seen.at(-1)!;
    expect(last).toContain("src/a.txt");
    expect(last).not.toContain("of the house");
    expect(last).toContain("use grep or file_search for this");
    expect(last).toContain("take that way now");
  },
  60_000,
);
