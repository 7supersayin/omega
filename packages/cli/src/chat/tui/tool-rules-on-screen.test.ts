/** A company's rules for tools in the full screen, with full access: for the chat itself, and for a task in the background. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setManagedSettingsSystemPathForTests } from "../managed-settings.js";
import { trustFolderAsItIs } from "../trusted-folder.test-helper.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

let root: string;
let shop: string;
let controller: ChatTuiController | undefined;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-rules-screen-")));
  shop = path.join(root, "shop");
  mkdirSync(shop);
  writeFileSync(path.join(shop, "a.txt"), "the words of a\n");
  vi.stubEnv("HOME", root);
  vi.stubEnv("OMEGA_HOME", path.join(root, "home"));
  vi.stubEnv("OMEGA_CHAT_VERIFY", "0");
  trustFolderAsItIs({ workspaceRoot: shop, env: process.env });
});
afterEach(async () => {
  await controller?.shutdown?.();
  controller = undefined;
  setManagedSettingsSystemPathForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

interface Call {
  readonly name: string;
  readonly arguments: JsonObject;
}
/** Sends one message; the chat makes `call`, a task in the background makes `inTask`. What came back to each, and the cards. */
async function play(rules: JsonObject, call: Call, inTask?: Call) {
  writeFileSync(path.join(root, "company.json"), JSON.stringify({ tools: rules }));
  setManagedSettingsSystemPathForTests(path.join(root, "company.json"));
  const got: Record<"chat" | "task", string> = { chat: "", task: "" };
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    generate: async (request: ModelRequest): Promise<ModelResponse> => {
      const isTask = request.agent.id.startsWith("chat-sub-");
      const result = request.messages.filter(({ role }) => role === "tool").at(-1);
      const mine = isTask ? inTask : call;
      if (result === undefined && mine !== undefined)
        return { content: "", toolCalls: [{ id: "one", ...mine }] };
      if (result !== undefined) got[isTask ? "task" : "chat"] = JSON.stringify(result.content);
      return { content: "done" };
    },
  };
  const cards: string[] = [];
  let settled = false;
  const nothing = (): void => {};
  const handlers: TuiEventHandlers = {
    onMessage: nothing,
    onStreamDelta: nothing,
    onStreamEnd: nothing,
    onTool: nothing,
    onThinking: nothing,
    onStatus: (status: Partial<TuiStatus>) => {
      settled ||= status.settledTurn === true;
    },
    onApproval: (card) => void cards.push(JSON.stringify(card)),
    onModelOptions: nothing,
    onSocietyTree: nothing,
    onExit: nothing,
  };
  controller = createLiveTuiController({
    io: {
      provider,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      workspace: shop,
      env: process.env,
    },
    args: [
      "--model",
      "fixture",
      "--dangerously-allow-all-tools",
      "--max-retries",
      "0",
      "--no-society-auto",
    ],
    workspaceRoot: shop,
  });
  await controller.start(handlers);
  controller.setWorkflowMode?.("direct");
  controller.submit("look");
  await vi.waitFor(
    () =>
      expect(cards.length > 0 || (settled && (inTask === undefined || got.task !== ""))).toBe(true),
    { timeout: 60_000 },
  );
  return { got, cards };
}
const READ: Call = { name: "file_read", arguments: { path: "a.txt" } };

it("without a rule a read just runs", { timeout: 90_000 }, async () => {
  const { got, cards } = await play({}, READ);
  expect(got.chat).toContain("the words of a");
  expect(cards).toEqual([]);
});

it("a deny refuses it, and the model reads which rule said so", { timeout: 90_000 }, async () => {
  const { got, cards } = await play({ deny: ["file_read"] }, READ);
  expect(got.chat).toContain('managed policy rule \\\\\\"file_read\\\\\\"');
  expect(got.chat).not.toContain("the words of a");
  expect(cards).toEqual([]);
});

it("a deny holds for a task in the background", { timeout: 90_000 }, async () => {
  const task: Call = {
    name: "start_background_task",
    arguments: { agent: "researcher", task: "read a.txt" },
  };
  const { got } = await play({ deny: ["file_read"] }, task, READ);
  expect(got.task).toContain("Blocked by managed settings");
  expect(got.task).not.toContain("the words of a");
});

it("an ask brings a card that names every address", { timeout: 90_000 }, async () => {
  const requests = ["one", "two"].map((name) => ({ url: `https://${name}.example/` }));
  const { cards } = await play(
    { ask: ["web_fetch"] },
    { name: "web_fetch_many", arguments: { requests } },
  );
  expect(cards).toHaveLength(1);
  expect(cards[0]).toContain("https://one.example/");
  expect(cards[0]).toContain("https://two.example/");
});
