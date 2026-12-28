/** What a bot sends to the model when a message names a picture: the same words as in version 1.14, in the next request too. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type Message,
  type ModelProvider,
  type ModelRequest,
} from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChatTurnRunner } from "./chat-turn.js";

const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
let root: string;
let shop: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "omega-bot-files-"));
  shop = path.join(root, "shop");
  const home = path.join(root, "omega-home");
  await Promise.all([shop, home].map((folder) => mkdir(folder)));
  await writeFile(path.join(shop, "error.png"), Buffer.from(PIXEL, "base64"));
  await writeFile(path.join(shop, "photo.jpg"), Buffer.from(PIXEL, "base64"));
  // A list that knows the model of the bot as one that reads text only.
  const model = { id: "maker/fixture", modalities: { input: ["text"], output: ["text"] } };
  const api = { openrouter: { id: "openrouter", models: { "maker/fixture": model } } };
  await writeFile(
    path.join(home, "models-dev.json"),
    JSON.stringify({ fetchedAt: Date.now(), api }),
  );
  vi.stubEnv("OMEGA_HOME", home);
  vi.stubEnv("OMEGA_MODELS_DEV_REFRESH", "0");
  vi.stubEnv("OMEGA_TUI_AUTO_COMPACT", "0");
  vi.stubEnv("OMEGA_NO_SLEEP_INHIBITOR", "1");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

/** The messages of people in each request: their words, and what kind of file stands beside them. */
async function requestsFor(...texts: readonly string[]) {
  const requests: ModelRequest[] = [];
  const provider = {
    id: "fixture",
    supports: ["text", "image"],
    async generate(request: ModelRequest) {
      requests.push(request);
      return { content: "It is a page." };
    },
  } as unknown as ModelProvider;
  const runner = await createChatTurnRunner({
    args: ["--model", "fixture", "--no-society-auto", "--max-retries", "0"],
    io: {
      ...{
        provider,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
      },
      ...{ workspace: shop, env: { ...process.env }, isTty: false, stdinIsTty: false },
    },
    workspaceRoot: shop,
    sessionId: "bot",
  });
  const source = { platform: "telegram", chatId: "43", userId: "43", chatType: "dm" } as never;
  for (const text of texts) await runner.runTurn({ sessionKey: "telegram:43", text, source });
  runner.stop();
  const wordsOf = ({ content }: Message): readonly string[] =>
    typeof content === "string"
      ? [content]
      : [content]
          .flat()
          .map((part) =>
            typeof part === "string" ? part : part.type === "text" ? part.text : `<${part.type}>`,
          );
  return requests.map(({ messages }) =>
    messages.filter(({ role }) => role === "user").map((message) => wordsOf(message)),
  );
}

it("the picture goes along, and the next request has the mark of before without a name", async () => {
  const picture = path.join(shop, "error.png");
  const requests = await requestsFor(`what is wrong on ${picture} here`, "and what colour is it");
  expect(requests[0]!.at(-1)).toEqual([
    expect.stringMatching(/^what is wrong on here(?:\n|$)/u),
    "<image>",
  ]);
  expect(requests.at(-1)!.at(-2)).toEqual([
    "what is wrong on here\n\n[1 attachment supplied for this turn; attachment data and source references omitted from retained history]",
  ]);
}, 60_000);

it("a picture with a wrong ending is named as not sent, as before", async () => {
  const requests = await requestsFor(`what is ${path.join(shop, "photo.jpg")}`, "and now");
  expect(requests[0]!.at(-1)).toEqual([expect.stringContaining("\n\nNot sent to you: ")]);
  expect(requests.at(-1)!.at(-2)!.join("")).toContain(
    "[1 attachment of this message was not sent to the model]",
  );
}, 60_000);
