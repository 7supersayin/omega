/** What a one-shot asks a model of one's own for at the most: 16,384 tokens, or the number a person set. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chatCommand } from "../chat-command.js";
import { LOCAL_ANSWER_TOKENS } from "../connect/local-answer-end.js";

const SHOWN = {
  capabilities: ["completion", "tools"],
  details: { family: "qwen2" },
  model_info: { "general.architecture": "qwen2", "qwen2.context_length": 32_768 },
};
const LOADED = { name: "small", model: "small", context_length: 32_768 };
const scratch = mkdtempSync(path.join(tmpdir(), "omega-one-shot-limit-"));
let asked: (number | undefined)[] = [];
const server = http.createServer((request, response) => {
  let text = "";
  request.on("data", (piece: Buffer) => (text += piece.toString()));
  request.on("end", () => {
    if (request.url === "/api/show") return response.end(JSON.stringify(SHOWN));
    if (request.url === "/api/ps" || request.url === "/api/tags")
      return response.end(JSON.stringify({ models: [LOADED] }));
    if (request.url !== "/api/chat") {
      response.statusCode = 404;
      return response.end("{}");
    }
    const body = JSON.parse(text) as { readonly options?: { readonly num_predict?: number } };
    asked.push(body.options?.num_predict);
    response.end(
      `${JSON.stringify({ message: { role: "assistant", content: "Hello." }, done: true, done_reason: "stop" })}\n`,
    );
  });
});

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(scratch, { recursive: true, force: true });
});

async function largestAsked(name: string, flags: readonly string[], env: Record<string, string>) {
  asked = [];
  const home = path.join(scratch, name);
  mkdirSync(path.join(home, "shop"), { recursive: true });
  let said = "";
  const code = await chatCommand(["--backend", "ollama", "--model", "small", ...flags, "say hi"], {
    stdout: { write: (text: string) => ((said += text), true) },
    stderr: { write: (text: string) => ((said += text), true) },
    isTty: false,
    color: false,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      OMEGA_HOME: path.join(home, ".omega"),
      OMEGA_NO_UPDATE_CHECK: "1",
      OLLAMA_HOST: `127.0.0.1:${(server.address() as AddressInfo).port}`,
      ...env,
    },
    workspace: path.join(home, "shop"),
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
  });
  expect(code, said).toBe(0);
  expect(said).toContain("Hello.");
  return Math.max(...asked.map((tokens) => tokens ?? Number.POSITIVE_INFINITY));
}

describe("the longest answer a one-shot asks a local model for", () => {
  it("is 16,384 tokens, and the number of the person when there is one", async () => {
    expect(await largestAsked("none", [], {})).toBe(LOCAL_ANSWER_TOKENS);
    expect(await largestAsked("flag", ["--max-output-tokens", "20000"], {})).toBe(20_000);
    expect(await largestAsked("variable", [], { OMEGA_MAX_OUTPUT_TOKENS: "18000" })).toBe(18_000);
    expect(await largestAsked("again", [], {})).toBe(LOCAL_ANSWER_TOKENS);
  }, 120_000);
});
