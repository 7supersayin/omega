/** The full-screen chat in a folder where a person used `omega memory put`: its facts are in the request and in /memory, also when that is asked for at once. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelProvider } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryCommand } from "../memory-command.js";
import { createLiveTuiController } from "./tui/live-controller.js";

const THURSDAY = "We deploy on Thursdays at noon.";
const cwd = process.cwd();
let root: string;
let shop: string;
beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-put-live-")));
  shop = path.join(root, "shop");
  mkdirSync(shop);
  vi.stubEnv("HOME", root);
  vi.stubEnv("OMEGA_HOME", path.join(root, ".omega"));
  vi.stubEnv("OMEGA_BRAIN_DIR", path.join(root, "brain"));
  vi.stubEnv("OMEGA_TOOL_CALL", undefined);
  process.chdir(shop);
  const io = { stdout: { write: () => true }, stdin: (async function* () {})() };
  expect(await memoryCommand(["put", "--content", THURSDAY, "--importance", "0.8"], io)).toBe(0);
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

/** Opens the chat, asks for the facts before it has started, sends one message, and gives what reached the model. */
async function open(...args: readonly string[]) {
  const requests: string[] = [];
  let settled = 0;
  const provider = {
    id: "fixture",
    supports: ["text"],
    generate: async (request: unknown) => {
      requests.push(JSON.stringify(request));
      return { content: "All right." };
    },
  } as unknown as ModelProvider;
  const controller = createLiveTuiController({
    io: { env: process.env, workspace: shop, provider },
    args: ["--model", "fixture", "--no-onboarding", ...args],
    workspaceRoot: shop,
  });
  const nothing = () => undefined;
  const started = controller.start({
    onStatus: (next) => {
      if (next.settledTurn === true) settled += 1;
    },
    ...{ onMessage: nothing, onApproval: nothing, onStreamDelta: nothing, onStreamEnd: nothing },
    ...{ onTool: nothing, onThinking: nothing, onModelOptions: nothing, onExit: nothing },
  });
  const shown = await controller.recallUserFacts!();
  await started;
  controller.submit("Hello");
  await vi.waitFor(() => expect(settled).toBe(1), { timeout: 20_000 });
  await controller.shutdown?.();
  return { shown, request: requests.join("\n") };
}

it("has them in the first request, and in /memory while the chat still starts", async () => {
  const { shown, request } = await open();
  expect(request).toContain(THURSDAY);
  expect(shown).toEqual([THURSDAY]);
}, 60_000);

it("has none of them when a flag names another project", async () => {
  const { shown, request } = await open("--project", "other");
  expect(request).not.toContain(THURSDAY);
  expect(shown).toEqual([]);
}, 60_000);
