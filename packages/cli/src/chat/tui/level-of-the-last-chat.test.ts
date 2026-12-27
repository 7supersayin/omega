/** Two chats after each other in the same folder: the level that a person chose in the first one is there in the second. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore, type ModelProvider } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { trustFolderAsItIs } from "../trusted-folder.test-helper.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

/** What the company allows; its file belongs to the administrator, so a test cannot write one. */
const company = vi.hoisted(() => ({ settings: undefined as object | undefined }));
vi.mock("../managed-settings.js", async (original) => {
  const own = await original<typeof import("../managed-settings.js")>();
  return {
    ...own,
    loadManagedSettings: (env?: NodeJS.ProcessEnv) =>
      company.settings === undefined
        ? own.loadManagedSettings(env)
        : { active: true, settings: company.settings, errors: [] },
  };
});

const provider: ModelProvider = {
  id: "fixture",
  supports: ["text"],
  generate: async () => ({ content: "Done." }),
};

let root: string;
let workspaceRoot: string;
let env: NodeJS.ProcessEnv;
let controller: ChatTuiController | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-last-level-")));
  workspaceRoot = path.join(root, "shop");
  mkdirSync(workspaceRoot);
  vi.stubEnv("HOME", root);
  vi.stubEnv("OMEGA_HOME", path.join(root, "home"));
  env = process.env;
  trustFolderAsItIs({ workspaceRoot, env });
});
afterEach(async () => {
  await controller?.shutdown?.();
  controller = undefined;
  vi.unstubAllEnvs();
  company.settings = undefined;
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

interface Chat {
  readonly controller: ChatTuiController;
  /** The levels that stood at the bottom, one after the other. */
  readonly levels: readonly string[];
  readonly said: readonly string[];
}

/** Opens a chat, and closes the one before. `early`: what happens before it is ready. */
async function chat(
  args: readonly string[] = [],
  {
    keepsLevel = true,
    headless = false,
    early,
  }: { keepsLevel?: boolean; headless?: boolean; early?: (c: ChatTuiController) => void } = {},
): Promise<Chat> {
  await controller?.shutdown?.();
  const levels: string[] = [];
  const said: string[] = [];
  const nothing = (): void => {};
  const handlers: TuiEventHandlers = {
    onMessage: ({ text }) => void said.push(text),
    onStreamDelta: nothing,
    onStreamEnd: nothing,
    onTool: nothing,
    onThinking: nothing,
    onStatus: ({ mode }: Partial<TuiStatus>) => {
      if (mode !== undefined && mode !== levels.at(-1)) levels.push(mode);
    },
    onApproval: nothing,
    onModelOptions: nothing,
    onSocietyTree: nothing,
    onExit: nothing,
  };
  controller = createLiveTuiController({
    io: {
      provider,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      workspace: workspaceRoot,
      env,
    },
    args: ["--model", "fixture", "--no-society-auto", ...args],
    workspaceRoot,
    keepsLevel,
    ...(headless ? { headless: true } : {}),
  });
  const started = controller.start(handlers);
  early?.(controller);
  await started;
  return { controller, levels, said };
}
const AS_LAST_TIME = expect.stringMatching(/^As last time, it edits files without asking/u);

it("is there from the first word of the bottom row, and the chat says so", async () => {
  const first = await chat();
  expect(first.levels).toEqual(["default"]);
  expect(first.said).not.toContainEqual(expect.stringContaining("As last time"));
  expect(first.controller.cyclePermissionMode?.()).toBe("auto-edit");

  const second = await chat();
  expect(second.levels).toEqual(["auto-edit"]);
  expect(second.said).toContainEqual(AS_LAST_TIME);
  second.controller.setPermissionMode?.("plan");

  const third = await chat();
  expect(third.levels).toEqual(["plan"]);
  expect(third.said).toContainEqual(
    expect.stringContaining("As last time, it only reads and plans."),
  );
  third.controller.setPermissionMode?.("default");

  const fourth = await chat();
  expect(fourth.levels).toEqual(["default"]);
  expect(fourth.said).not.toContainEqual(expect.stringContaining("As last time"));
}, 60_000);

it("is kept also when it was chosen while the chat was starting", async () => {
  await chat([], { early: (starting) => void starting.cyclePermissionMode?.() });
  expect((await chat()).levels).toEqual(["auto-edit"]);
}, 60_000);

it("does not bring back the level at which nearly nothing asks, and says so once", async () => {
  (await chat()).controller.setPermissionMode?.("full-access");
  const next = await chat();
  expect(next.levels).toEqual(["default"]);
  expect(next.said).toContainEqual(
    expect.stringContaining("“Rarely asks” held for your last chat only."),
  );
  const after = await chat();
  expect(after.levels).toEqual(["default"]);
  expect(after.said).not.toContainEqual(expect.stringContaining("your last chat only"));
}, 60_000);

it("a level on the command line counts for its chat alone, and before the kept one", async () => {
  (await chat()).controller.setPermissionMode?.("auto-edit");
  for (const args of [["--mode", "plan"], ["--mode=plan"]])
    expect((await chat(args)).levels.at(-1)).toBe("plan");
  expect((await chat(["--yolo"])).levels.at(-1)).toBe("full-access");
  // One that is no level: nobody knows how strict it was meant to be.
  expect((await chat(["--mode", "strict"])).levels.at(-1)).toBe("default");
  expect((await chat()).levels).toEqual(["auto-edit"]);
}, 90_000);

it("company rules come first, also when they came after the choice", async () => {
  (await chat()).controller.setPermissionMode?.("auto-edit");
  for (const modes of [
    { allowedModes: ["default", "plan"] },
    { disableAutoEditMode: true },
    { defaultMode: "default" },
  ]) {
    company.settings = { modes };
    const ruled = await chat();
    expect(ruled.levels, JSON.stringify(modes)).toEqual(["default"]);
    expect(ruled.said).not.toContainEqual(expect.stringContaining("As last time"));
  }
  company.settings = undefined;
  expect((await chat()).levels).toEqual(["auto-edit"]);
}, 90_000);

it("does not count where the folder is not trusted any more, nor in a chat without a person", async () => {
  (await chat()).controller.setPermissionMode?.("auto-edit");
  expect((await chat([], { keepsLevel: false })).levels).toEqual(["default"]);
  expect((await chat([], { keepsLevel: false, headless: true })).levels).toEqual(["default"]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  recordDirectoryTrustDecision({ workspaceRoot, env, decision: "reduced", sessionId: "test" });
  expect((await chat()).levels).toEqual(["default"]);
}, 60_000);

it("is not kept from a chat without a person, nor from one that a permission profile leads", async () => {
  (await chat([], { keepsLevel: false })).controller.setPermissionMode?.("auto-edit");
  expect(existsSync(path.join(root, "home", "kept-levels.json"))).toBe(false);
  mkdirSync(path.join(workspaceRoot, ".omega"), { recursive: true });
  writeFileSync(
    path.join(root, "home", "permission-profiles.json"),
    JSON.stringify({ profiles: { careful: { mode: "plan" } } }),
  );
  const led = await chat(["--permission-profile", "careful"]);
  expect(led.levels.at(-1)).toBe("plan");
  led.controller.setPermissionMode?.("auto-edit");
  expect((await chat()).levels.at(-1)).toBe("default");
}, 60_000);

it("says who set the level: the last chat, the company, or nobody", async () => {
  const lines = ({ said }: Chat): readonly string[] =>
    said
      .filter((text) => /^(?:As last time|Your company)/u.test(text))
      .map((text) => text.replace(/,.*$/u, ""));
  const byCompany = "Your company set that Omega edits files without asking here.";
  const looser = { modes: { defaultMode: "auto-edit" } };

  const neither = await chat();
  expect([neither.levels, lines(neither)]).toEqual([["default"], []]);

  company.settings = looser;
  const companyOnly = await chat();
  expect([companyOnly.levels, lines(companyOnly)]).toEqual([["auto-edit"], [byCompany]]);

  company.settings = undefined;
  (await chat()).controller.setPermissionMode?.("auto-edit");
  const keptOnly = await chat();
  expect([keptOnly.levels, lines(keptOnly)]).toEqual([["auto-edit"], ["As last time"]]);

  // Company settings that name no level do not make the kept one theirs.
  company.settings = { modes: { disableBypassMode: true } };
  const otherRule = await chat();
  expect([otherRule.levels, lines(otherRule)]).toEqual([["auto-edit"], ["As last time"]]);

  company.settings = looser;
  const both = await chat();
  expect([both.levels, lines(both)]).toEqual([["auto-edit"], [byCompany]]);
}, 90_000);
