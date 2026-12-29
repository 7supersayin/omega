/** What the `--json` record of a failed turn keeps: a real server, and the whole command around it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createRetryingModelProvider,
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ToolResult,
} from "@omega/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { chatCommand } from "../chat-command.js";
import { createTurnResends, withLineModelRetry } from "./chat-model-retry.js";
import { failedTurnProgressRecord } from "./failed-turn-progress.js";
import { tellChatOfWaits } from "./inner-waits.js";

const chunk = (delta: object, finish: string | null = null): string =>
  `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const TOOL_STEP = `${chunk({ role: "assistant", content: "I read the file first." })}${chunk({
  tool_calls: [
    {
      index: 0,
      id: "call_1",
      type: "function",
      function: { name: "file_read", arguments: '{"path":"a.txt"}' },
    },
  ],
})}${chunk({}, "tool_calls")}data: [DONE]\n\n`;

const scratch = mkdtempSync(path.join(tmpdir(), "omega-failed-turn-"));
let posts = 0;
/** What the server does after the step with the tool. */
let then: "drop" | "refuse the key" = "drop";
const server = http.createServer((request, response) => {
  request.resume();
  request.on("end", () => {
    if (request.method !== "POST") return response.writeHead(404).end();
    posts += 1;
    if (posts === 1)
      return response.writeHead(200, { "content-type": "text/event-stream" }).end(TOOL_STEP);
    if (then === "drop") return request.socket.destroy();
    return response
      .writeHead(401, { "content-type": "application/json" })
      .end('{"error":{"message":"Bad key."}}');
  });
});
let port = 0;
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
beforeEach(() => {
  posts = 0;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(scratch, { recursive: true, force: true });
});

async function failedTurn(name: string, flags: readonly string[], stdin?: string) {
  const home = path.join(scratch, name);
  const workspace = path.join(home, "shop");
  mkdirSync(path.join(home, ".omega"), { recursive: true });
  mkdirSync(workspace);
  writeFileSync(path.join(workspace, "a.txt"), "hello\n");
  writeFileSync(
    path.join(home, ".omega", "models.json"),
    JSON.stringify({
      version: 1,
      providers: { deadproxy: { baseUrl: `http://127.0.0.1:${port}/v1`, auth: { env: "K" } } },
      models: [{ id: "m", provider: "deadproxy", contextWindow: 200_000 }],
    }),
  );
  let out = "";
  const code = await chatCommand(
    [
      ...["--json", "--backend", "deadproxy", "--model", "m", "--dangerously-allow-all-tools"],
      ...flags,
      ...(stdin === undefined ? ["read a.txt"] : []),
    ],
    {
      stdout: { write: (text: string) => ((out += text), true) },
      stderr: { write: () => true },
      ...(stdin === undefined
        ? {}
        : {
            stdin: (async function* () {
              yield stdin;
            })(),
          }),
      isTty: false,
      color: false,
      sleep: async () => {},
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: home,
        OMEGA_HOME: path.join(home, ".omega"),
        OMEGA_NO_UPDATE_CHECK: "1",
        K: "stand-in",
      },
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
    },
  );
  const record = out
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((line) => "turn" in line);
  return { code, record, out };
}

const WORK = {
  error: "fetch failed",
  stopReason: "failed",
  toolCalls: [{ id: "call_1", name: "file_read", arguments: { path: "a.txt" } }],
  toolResults: [{ id: "call_1", name: "file_read", ok: true }],
  partialContent: "I read the file first.",
  partialSummary:
    "1 tool call ended before the failure (file_read). The text written so far is in partialContent.",
};

describe("the --json record of a turn whose connection drops after a tool ran", () => {
  it("keeps the steps, counts the retries and names the server", async () => {
    then = "drop";
    const { code, record, out } = await failedTurn("one-shot", []);
    expect(code, out).toBe(1);
    expect(record).toMatchObject({ ...WORK, retries: 3 });
    expect(posts).toBe(1 + 1 + 3);
    const { cause, fix } = record?.["recovery"] as { cause: { detail: string }; fix: string };
    expect(cause.detail).toContain(`fetch failed: 127.0.0.1:${port} closed the connection`);
    expect(fix).toContain(`deadproxy at 127.0.0.1:${port} closed the connection.`);
    expect(fix).not.toContain("network");
  }, 120_000);

  it("does so for a piped line, and counts no retry that --max-retries 0 forbids", async () => {
    then = "drop";
    const { record } = await failedTurn("piped", ["--max-retries", "0"], "read a.txt\n");
    expect(record).toMatchObject({ ...WORK, retries: 0 });
    expect(posts).toBe(2);
    const { failure } = record?.["recovery"] as { failure: { detail: string; fix: string } };
    expect(failure.detail).toContain(`127.0.0.1:${port}`);
    expect(failure.fix).toContain("then send the message again.");
  }, 120_000);

  it("keeps the steps when the key is refused too, and says nothing of the server", async () => {
    then = "refuse the key";
    const { record } = await failedTurn("refused", []);
    expect(record).toMatchObject({
      toolCalls: WORK.toolCalls,
      toolResults: WORK.toolResults,
      partialContent: WORK.partialContent,
      retries: 0,
      recovery: { cause: { kind: "credential", detail: "401 Bad key." } },
    });
  }, 120_000);
});

describe("failedTurnProgressRecord", () => {
  const result = (id: string, name: string, ok = true): ToolResult =>
    ({ id, name, ok, content: {}, ...(ok ? {} : { error: "no such file" }) }) as ToolResult;
  const call = (id: string, name: string) => ({ id, name, argumentKeys: [] });

  it("sums up results, errors and calls without a result", () => {
    const record = failedTurnProgressRecord({
      toolCalls: [call("1", "shell"), call("2", "shell"), call("3", "file_edit")] as never,
      toolResults: [result("1", "shell"), result("2", "shell", false)],
      partialContent: "",
      retries: 2,
    });
    expect(record?.partialSummary).toBe(
      "2 tool calls ended before the failure (shell ×2), 1 of them with an error. 1 tool call had no result yet.",
    );
    expect(record).not.toHaveProperty("partialContent");
  });

  it("says that nothing was done with empty lists, and adds nothing when it is not known", () => {
    expect(
      failedTurnProgressRecord({ toolCalls: [], toolResults: [], partialContent: "", retries: 0 }),
    ).toEqual({ retries: 0, toolCalls: [], toolResults: [] });
    expect(failedTurnProgressRecord(undefined)).toBeUndefined();
  });
});

it("hears the retries of a provider that has a retry of its own", async () => {
  const dropped = new TypeError("fetch failed", {
    cause: Object.assign(new Error("closed"), { code: "ECONNRESET" }),
  });
  const inner: ModelProvider = {
    id: "gateway-like",
    supports: ["text"],
    generate: async () => {
      throw dropped;
    },
  };
  const own = createRetryingModelProvider(inner, {
    maxRetries: 2,
    sleep: async () => {},
    isAdditionalReplaySafe: () => true,
    ...tellChatOfWaits,
  });
  const resends = createTurnResends((request) => request.agent.id === "lead");
  let heard = 0;
  const stop = resends.listen({
    waiting: () => {},
    resumed: () => {},
    printed: () => false,
    resentInside: () => (heard += 1),
  });
  const provider = withLineModelRetry(own, undefined, { ...resends, sleep: async () => {} });
  const ask = (id: string) =>
    provider.generate({ agent: { id }, messages: [], tools: [] } as unknown as ModelRequest);
  await expect(ask("lead")).rejects.toThrow("fetch failed");
  const ofLead = heard;
  expect(ofLead).toBeGreaterThan(0);
  await expect(ask("helper")).rejects.toThrow("fetch failed");
  expect(heard).toBe(ofLead);
  stop();
});
