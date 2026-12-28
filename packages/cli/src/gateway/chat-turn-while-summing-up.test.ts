/** What a person in a messenger gets for a message that comes while the bot sums up their chat. */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ContextPressureProvider,
  HIGH_PRESSURE_PROMPT_TOKENS,
  lastUserText,
} from "../chat/tui/settle-fixture.test-helper.js";
import { type ChatTurnRunner, createChatTurnRunner } from "./chat-turn.js";

let root: string;
let provider: ContextPressureProvider;
let sessionStore: InMemoryDurableRunStore;
const runners: ChatTurnRunner[] = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "omega-gateway-summing-up-"));
  await mkdir(path.join(root, "workspace"));
  provider = new ContextPressureProvider();
  sessionStore = new InMemoryDurableRunStore();
  for (const [name, value] of Object.entries({
    OMEGA_HOME: path.join(root, "omega-home"),
    OMEGA_BRAIN_DIR: path.join(root, "brain"),
    OMEGA_NO_SLEEP_INHIBITOR: "1",
    OMEGA_CHAT_VERIFY: "0",
  }))
    vi.stubEnv(name, value);
  vi.stubEnv("OMEGA_TUI_AUTO_COMPACT", undefined);
});
afterEach(async () => {
  provider.release();
  for (const runner of runners.splice(0)) runner.stop();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function bot() {
  const workspace = path.join(root, "workspace");
  const runner = await createChatTurnRunner({
    args: ["--model", "gemini-3.5-flash", "--no-society-auto", "--max-retries", "0"],
    io: {
      provider,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      workspace,
      isTty: false,
      stdinIsTty: false,
    },
    workspaceRoot: workspace,
    sessionId: "gateway-telegram-42",
  });
  runners.push(runner);
  return (text: string) => {
    const source = { platform: "telegram", chatId: "42", userId: "42", chatType: "dm" as const };
    return runner.runTurn({ sessionKey: "telegram:42", text, source });
  };
}

/** A chat that is full after its fourth answer: its summary is being written and does not end. */
async function summingUp(ask: (text: string) => Promise<string>) {
  for (const text of ["Amber archive notes. ".repeat(64), "hi two", "hi three"]) await ask(text);
  provider.promptTokens = HIGH_PRESSURE_PROMPT_TOKENS;
  provider.compactBehaviour = "block";
  await ask("hi four");
  await vi.waitFor(() => expect(provider.compactRequests).toBe(1), { timeout: 20_000 });
  provider.promptTokens = 100;
}
const timesAsked = (text: string) =>
  provider.requests.filter((request) => lastUserText(request).includes(text)).length;

it.each(["succeed", "fail"] as const)(
  "answers it after the summary, which may %s, and asks the model once",
  async (ends) => {
    const ask = await bot();
    await summingUp(ask);
    provider.replyText = "This is for the fifth.";
    const fifth = ask("hi five");
    provider.compactBehaviour = ends;
    provider.release();
    expect(await fifth).toBe("This is for the fifth.");
    provider.replyText = "This is for the sixth.";
    expect(await ask("hi six")).toBe("This is for the sixth.");
    expect([timesAsked("hi five"), timesAsked("hi six")]).toEqual([1, 1]);
  },
  30_000,
);

it("sends nothing by itself that waited when the bot was stopped", async () => {
  const ask = await bot();
  await summingUp(ask);
  void ask("hi five");
  runners.splice(0).forEach((runner) => runner.stop());
  provider.release();
  const again = await bot();
  provider.replyText = "This is for the sixth.";
  expect(await again("hi six")).toBe("This is for the sixth.");
  expect(await again("hi seven")).toBe("This is for the sixth.");
  expect(timesAsked("hi five")).toBe(0);
}, 30_000);
