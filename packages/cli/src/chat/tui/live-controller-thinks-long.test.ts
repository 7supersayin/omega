/** The full-screen chat goes around every model call with a limit of its own. It leaves a model that thinks long its time, twice. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelProvider } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RedactedSecret } from "../../connect/redacted-secret.js";
import { OmegaConnectStore } from "../../connect/store.js";
import { InMemoryMemoryStore } from "@omega/core";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers } from "./types.js";

/** A minute of the chat's own limit takes 60 ms here. */
const MINUTE = 60;
vi.mock("@omega/core", async (load) => {
  const actual = await load<typeof import("@omega/core")>();
  return {
    ...actual,
    withModelProviderOperationDeadline: (provider: ModelProvider, ms: number) =>
      actual.withModelProviderOperationDeadline(provider, ms / 1_000),
  };
});

let home: string;
let live: ChatTuiController | undefined;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "omega-thinks-long-"));
  const secret = new RedactedSecret("fixture-token", "anthropic");
  await new OmegaConnectStore({ dir: home }).setCredential({
    authMode: "oauth",
    source: "login",
    vendor: "anthropic",
    secret,
  });
});
afterEach(async () => {
  await live?.shutdown?.();
  vi.unstubAllGlobals();
  await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

/** What Claude answers. */
function answer(): Response {
  const message = {
    id: "m",
    type: "message",
    role: "assistant",
    model: "c",
    content: [],
    usage: { input_tokens: 5, output_tokens: 0 },
  };
  const events = [
    { type: "message_start", message },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "It was a long thought." },
    },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  const text = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

/** A chat with a message for a model that is silent for `silence` ms; everything the chat then says, and how often it asked. */
async function chat(
  silence: number,
): Promise<{ readonly said: () => string; readonly asked: () => number }> {
  let asked = 0;
  const said: string[] = [];
  const ask = (async (_input: string | URL | Request, init?: RequestInit) => {
    if (init?.method !== "POST" || !String(init.body).includes("message one"))
      return new Response("{}", { status: 404 });
    asked += 1;
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(answer()), silence);
      init.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(init.signal?.reason);
      });
    });
  }) as typeof fetch;
  vi.stubGlobal("fetch", ask);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    OMEGA_HOME: home,
    CODEX_HOME: path.join(home, "codex-empty"),
    OMEGA_TELEMETRY: "0",
  };
  live = createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), workspace: home, env, fetch: ask },
    args: ["--backend", "anthropic", "--no-society-auto", "--max-retries", "0"],
    workspaceRoot: home,
  });
  const nothing = (): void => {};
  const handlers: TuiEventHandlers = {
    onMessage: (message) => void said.push(message.text),
    onStreamDelta: (text) => void said.push(text),
    onStreamEnd: nothing,
    onTool: nothing,
    onThinking: nothing,
    onStatus: nothing,
    onApproval: nothing,
    onModelOptions: nothing,
    onExit: nothing,
  };
  await live.start(handlers);
  live.setWorkflowMode?.("direct");
  live.submit("message one");
  return { said: () => said.join("\n"), asked: () => asked };
}

it("a model that is silent for longer than two tries of 9 minutes would take is not cut before that", async () => {
  const { said, asked } = await chat(18.5 * MINUTE);
  await vi.waitFor(() => expect(said()).toMatch(/It was a long thought\.|took longer/u), {
    timeout: 10_000,
  });
  expect(said()).not.toContain("took longer");
  expect(asked()).toBe(1);
}, 30_000);

it("a call to which nothing ever comes ends, and the chat says after how long", async () => {
  const { said } = await chat(1_000 * MINUTE);
  await vi.waitFor(() => expect(said()).toContain("took longer than its time limit"), {
    timeout: 10_000,
  });
  expect(said()).toContain("The answer was not complete after");
}, 30_000);
