/** A message that waits until the chat is ready is the person's own, like any later one: an address in it is not one that Omega made up. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelProvider } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiApprovalRequest } from "./types.js";

let home = "";
let shop = "";
let env: NodeJS.ProcessEnv = {};
let live: ChatTuiController | undefined;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-early-message-"));
  shop = path.join(home, "shop");
  mkdirSync(shop);
  env = { ...process.env, HOME: home, OMEGA_HOME: path.join(home, "omega") };
  recordDirectoryTrustDecision({ workspaceRoot: shop, decision: "trusted", sessionId: "t", env });
});
afterEach(async () => {
  await live?.shutdown?.();
  live = undefined;
  rmSync(home, { recursive: true, force: true });
});

/** The model opens `address` once, and is done. */
function opens(address: string): ModelProvider {
  let isAsked = false;
  const next = () => {
    if (isAsked) return { content: "It is read." };
    isAsked = true;
    return {
      content: "",
      toolCalls: [{ id: "c1", name: "web_fetch", arguments: { url: address } }],
    };
  };
  return {
    id: "fixture",
    supports: ["text", "tools"],
    generate: async () => next(),
    async *stream() {
      yield { kind: "model.stream.completed", response: next() };
    },
  } as unknown as ModelProvider;
}

/** The card for `address` when `message` goes out with the frame that says that the chat is ready, as the App sends what waits. */
async function cardFor(
  address: string,
  message: string,
  args: readonly string[],
): Promise<TuiApprovalRequest> {
  const cards: TuiApprovalRequest[] = [];
  const nothing = (): void => {};
  let isSent = false;
  live = createLiveTuiController({
    io: { provider: opens(address), memory: new InMemoryMemoryStore(), workspace: shop, env },
    args: ["--model", "fixture", "--no-society-auto", ...args],
    workspaceRoot: shop,
  });
  await live.start({
    onMessage: nothing,
    onStreamDelta: nothing,
    onStreamEnd: nothing,
    onTool: nothing,
    onThinking: nothing,
    onStatus: ({ sessionReady }) => {
      if (sessionReady !== true || isSent) return;
      isSent = true;
      live!.submit(message);
    },
    onApproval: (request) => {
      if (request !== undefined) cards.push(request);
    },
    onModelOptions: nothing,
    onSocietyTree: nothing,
    onExit: nothing,
  });
  await vi.waitFor(() => expect(cards.length).toBeGreaterThan(0), { timeout: 20_000 });
  return cards[0]!;
}

describe("the first message of a chat, sent before it is ready", () => {
  it.each([
    ["a new chat", []],
    ["a chat under a name of its own", ["--session", "a"]],
  ] as const)(
    "its address is the person's in %s",
    async (_what, args) => {
      const address = "https://typed.example/fennel";
      const card = await cardFor(address, `read ${address} please`, args);
      expect(card.command).toContain(address);
      expect(card.yes).toMatchObject({ title: "read a web page", once: "yes, for this question" });
      expect(card.yes!.because).toBeUndefined();
    },
    60_000,
  );

  it("an address that is not in it is still one that Omega made up", async () => {
    const card = await cardFor("https://made-up.example/a", "read about fennel", [
      "--session",
      "a",
    ]);
    // Nothing was read before it, so that is all there is to say.
    expect(card.yes!.because).toBe(
      "it made up this address, and neither you nor a search named made-up.example",
    );
  }, 60_000);
});
