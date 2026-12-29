import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { setManagedSettingsSystemPathForTests } from "./managed-settings.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { ChatTuiController } from "./tui/types.js";

/** `modes.defaultMode` of the managed settings is the mode a chat starts in when nothing else names one. */

vi.setConfig({ testTimeout: 60_000 }); // whole chat starts

let root: string;
let home: string;
let workspace: string;
let controller: ChatTuiController | undefined;
/** What the screen was told, and what line mode wrote to standard error. */
let told: string[] = [];
let out = "";
const provider = {
  id: "fixture",
  supports: ["text"] as const,
  generate: async () => ({ content: "Add it in two steps." }),
};

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "omega-default-mode-"));
  [home, workspace] = [path.join(root, "home"), path.join(root, "ws")];
  mkdirSync(home);
  mkdirSync(workspace);
  vi.stubEnv("OMEGA_HOME", home);
  [told, out] = [[], ""];
});
afterEach(async () => {
  await controller?.shutdown?.();
  controller = undefined;
  setManagedSettingsSystemPathForTests(undefined);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

function company(modes: object): void {
  const file = path.join(root, "managed.json");
  writeFileSync(file, JSON.stringify({ modes }));
  setManagedSettingsSystemPathForTests(file);
}
const person = (chat: object): void =>
  writeFileSync(path.join(home, "config.json"), JSON.stringify({ chat }));

/** The mode that the full screen starts in. */
async function screenMode(...args: string[]): Promise<string | undefined> {
  controller = createLiveTuiController({
    io: {
      memory: new InMemoryMemoryStore(),
      workspace,
      env: { HOME: root, OMEGA_HOME: home },
      provider,
    },
    args: ["--no-society-auto", ...args],
    workspaceRoot: workspace,
  });
  await controller.start({
    onMessage: ({ text }) => void told.push(text),
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: () => {},
    onApproval: () => {},
    onModelOptions: () => {},
    onExit: () => {},
  });
  return controller.permissionMode?.();
}

/** Runs one question with these arguments. */
async function ask(...args: string[]): Promise<void> {
  const code = await chatCommand(["--backend", "openai", "--model", "fixture", ...args, "hello"], {
    stdout: { write: (text: string) => ((out += text), true) },
    stderr: { write: (text: string) => (told.push(text), true) },
    isTty: false,
    env: { PATH: process.env.PATH, HOME: root, OMEGA_HOME: home, OMEGA_NO_UPDATE_CHECK: "1" },
    workspace,
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    provider,
  });
  expect(code).toBe(0);
}

/** Whether line mode starts in plan mode: only there the answer to a typed question is kept as the plan. */
async function linePlans(...args: string[]): Promise<boolean> {
  async function* typed(): AsyncIterable<string> {
    yield* ["how would you add a cache", "/exit"];
  }
  const code = await chatCommand(
    ["--backend", "openai", "--model", "fixture", "--no-tui", ...args],
    {
      stdout: { write: () => true },
      stdin: typed(),
      stdinIsTty: true,
      isTty: true,
      env: { PATH: process.env.PATH, HOME: root, OMEGA_HOME: home, OMEGA_NO_UPDATE_CHECK: "1" },
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      provider,
    },
  );
  expect(code).toBe(0);
  const plans = path.join(workspace, ".omega", "plans");
  return existsSync(plans) && readdirSync(plans).length > 0;
}

describe("the company's default mode", () => {
  it("is the mode of a chat for which nothing else names one", async () => {
    company({ defaultMode: "plan" });
    expect(await linePlans()).toBe(true);
    expect(await screenMode()).toBe("plan");
  });

  it("without it, a chat starts in the usual mode", async () => {
    company({ disableBypassMode: true });
    expect(await linePlans()).toBe(false);
    expect(await screenMode()).toBe("default");
  });

  it("a mode in the person's chat config counts before it", async () => {
    company({ defaultMode: "plan" });
    person({ permissionMode: "default" });
    expect(await linePlans()).toBe(false);
    expect(await screenMode()).toBe("default");
  });

  it("a profile and a flag count before it", async () => {
    company({ defaultMode: "plan" });
    expect(await linePlans("--permission-profile", "safe-dev")).toBe(false);
    expect(await screenMode("--mode", "auto-edit")).toBe("auto-edit");
  });

  it("a word that is no mode is plan mode", async () => {
    company({ defaultMode: "readonly" });
    expect(await linePlans()).toBe(true);
    expect(await screenMode()).toBe("plan");
  });

  it.each([
    ["full-access", "every tool call is approved without a question", "acts without asking here"],
    [
      "auto-edit",
      "edits of files in the project are approved without a question",
      "edits files without asking here",
    ],
  ])(
    "a looser mode is named at the start, for a script with its file: %s",
    async (mode, effect, onScreen) => {
      company({ defaultMode: mode });
      const line = `this chat starts in ${mode} mode, so ${effect}. modes.defaultMode in the managed settings file ${path.join(root, "managed.json")} says so.`;
      expect(await screenMode()).toBe(mode);
      expect(told.filter((text) => text.includes("Your company"))).toEqual([
        `Your company set that Omega ${onScreen}.`,
      ]);
      expect(told.join()).not.toContain("modes.defaultMode");
      for (const args of [[], ["--json"], ["-p"]]) {
        [told, out] = [[], ""];
        await ask(...args);
        expect(
          told.filter((text) => text.includes("modes.defaultMode")),
          args.join(),
        ).toEqual([`omega chat: ${line}\n`]);
        expect(out).not.toMatch(/FULL-ACCESS|modes\.defaultMode/u);
      }
    },
  );

  it("a stricter mode, and a mode that the person chose, are not named", async () => {
    company({ defaultMode: "plan" });
    expect(await screenMode()).toBe("plan");
    await ask();
    company({ defaultMode: "full-access" });
    person({ permissionMode: "auto-edit" });
    await ask();
    expect(told.join()).not.toMatch(/modes\.defaultMode|Your company/u);
  });

  it("a mode that the same settings forbid is not used", async () => {
    company({ defaultMode: "full-access", disableBypassMode: true });
    expect(await screenMode()).toBe("default");
  });
});
