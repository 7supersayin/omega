/** The row about changed files in the line chat: each chat names what it has read itself. */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore, type ToolCall } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatCommand } from "../chat-command.js";

const LOOK: ToolCall = { id: "read-1", name: "file_read", arguments: { path: "prices.txt" } };
const NAMED =
  "Changed since you read them in this chat: prices.txt. If your answer depends on them, read them again first; otherwise do not mention this.";
let shop: string;
beforeEach(() => {
  shop = mkdtempSync(path.join(tmpdir(), "omega-line-changed-files-"));
  writeFileSync(path.join(shop, "prices.txt"), "tea 3\n");
});
afterEach(() => rmSync(shop, { recursive: true, force: true }));

/** Sends the lines one after the other; "SAVE" saves the file. Every request, in the order they were sent. */
async function requestsOf(lines: readonly string[]): Promise<readonly string[]> {
  const requests: string[] = [];
  let clock = 1_800_000_000;
  const provider = functionModel({
    id: "fixture",
    respond(request) {
      const asked = JSON.stringify(request.messages);
      requests.push(asked);
      const last = JSON.stringify(request.messages.at(-1));
      return last.includes("LOOK") ? { toolCalls: [LOOK] } : "Tea.";
    },
  });
  await chatCommand(["--model", "fixture", "--session", "first", "--no-society-auto"], {
    stdout: { write: () => true },
    isTty: false,
    provider,
    workspace: shop,
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    env: { PATH: process.env["PATH"] ?? "", HOME: shop, OMEGA_HOME: path.join(shop, ".omega") },
    stdin: (async function* () {
      for (const line of lines) {
        if (line !== "SAVE") yield line;
        else {
          writeFileSync(path.join(shop, "prices.txt"), `tea ${clock}\n`);
          utimesSync(path.join(shop, "prices.txt"), (clock += 5), clock);
        }
      }
    })(),
  });
  return requests;
}

describe("the line chat after a file that was read has changed", () => {
  it("names it in the chat that read it", async () => {
    const requests = await requestsOf(["LOOK", "SAVE", "What is cheapest?"]);
    expect(requests.at(-1)).toContain(NAMED);
  }, 60_000);

  it.each([
    ["/new", ["LOOK", "SAVE", "/new"]],
    ["/resume", ["Hello", "/new", "LOOK", "SAVE", "/resume first"]],
  ])(
    "says nothing of it in another chat after %s",
    async (_name, lines) => {
      const requests = await requestsOf([...lines, "What is cheapest?"]);
      expect(requests.at(-1)).toContain("What is cheapest?");
      expect(requests.at(-1)).not.toContain("prices.txt");
    },
    60_000,
  );

  it("still names it when the chat that read it is opened again", async () => {
    const requests = await requestsOf([
      "LOOK",
      "/new",
      "Hello",
      "SAVE",
      "/resume first",
      "And now?",
    ]);
    expect(requests.at(-1)).toContain(NAMED);
  }, 60_000);

  it("goes on naming it in the branch after /fork", async () => {
    const requests = await requestsOf(["LOOK", "SAVE", "/fork", "What is cheapest?"]);
    expect(requests.at(-1)).toContain(NAMED);
  }, 60_000);
});
