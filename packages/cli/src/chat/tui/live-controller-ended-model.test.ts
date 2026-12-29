/**
 * The provider has ended the model that a person chose: the full screen asks how to go on, and the kept message goes to the
 * chosen model, once. Real key, provider class and model switch; only the provider's answers are scripted.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VENDOR_PROFILES } from "../../connect/vendor-metadata.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiAccessQuestion, TuiEventHandlers, TuiStatus } from "./types.js";

const NOW = VENDOR_PROFILES.nvidia.defaultModel;
const OLD = "nvidia/a-model-of-last-year";
const wait = { timeout: 30_000 };

let home: string;
const open: ChatTuiController[] = [];
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "omega-ended-model-"));
});
afterEach(async () => {
  for (const live of open.splice(0)) await (live.shutdown?.() ?? Promise.resolve(live.stop()));
  vi.unstubAllGlobals();
  await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

const answer = (): Response => {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const text = `${chunk({ role: "assistant", content: "an answer" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`;
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
};

async function chatOnOld(more: NodeJS.ProcessEnv = {}) {
  const asked: string[] = [];
  const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const times = String(init?.body).split("message one").length - 1;
    if (init?.method !== "POST" || times === 0) return new Response("{}", { status: 404 });
    const { model } = JSON.parse(String(init.body)) as { model: string };
    asked.push(url.hostname === "integrate.api.nvidia.com" ? `${model} ${times}` : url.hostname);
    const message = `The model ${OLD} has been retired and is no longer available.`;
    return model === OLD
      ? Response.json({ error: { message, code: "model_not_found" } }, { status: 404 })
      : answer();
  }) as typeof fetch;
  vi.stubGlobal("fetch", fetchStub);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    OMEGA_HOME: home,
    OMEGA_TELEMETRY: "0",
    OMEGA_MODELS_DEV_REFRESH: "0",
    NVIDIA_API_KEY: "fixture-nvidia",
    ...more,
  };
  const live = createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), workspace: home, env, fetch: fetchStub },
    args: ["--backend", "nvidia", "--model", OLD, "--no-society-auto", "--max-retries", "0"],
    workspaceRoot: home,
  });
  open.push(live);
  const messages: string[] = [];
  const failed: string[] = [];
  const back: string[] = [];
  const statuses: TuiStatus[] = [];
  let question: TuiAccessQuestion | undefined;
  const handlers: TuiEventHandlers = {
    onMessage: (message) => {
      if (message.verboseOnly !== true) messages.push(message.text);
      if (message.failed !== undefined) failed.push(message.failed);
    },
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: (status) => statuses.push(status as TuiStatus),
    onApproval: (request) => live.resolveApproval(request.id, "deny"),
    onModelOptions: () => {},
    onTextReturned: (text) => back.push(text),
    onAccessQuestion: (next) => {
      question = next;
    },
    onExit: () => {},
  };
  await live.start(handlers);
  live.setWorkflowMode?.("direct");
  const settled = () => statuses.filter((status) => status.settledTurn === true).length;
  live.submit("message one");
  await vi.waitFor(() => expect(question).toBeDefined(), wait);
  return { live, asked, messages, failed, back, settled, question: () => question };
}

it("asks how to go on, and sends the message to the model that is chosen, once", async () => {
  const chat = await chatOnOld();
  expect(chat.messages).toContain(`NVIDIA has ended ${OLD}. Your message is kept.`);
  expect(chat.messages.join("\n")).not.toMatch(/\/model|TUI-TURN|Fix:/u);
  expect(chat.failed).toEqual(["NVIDIA ended the model"]);
  expect(chat.question()).toEqual({
    vendor: "nvidia",
    title: "",
    waits: 1,
    choices: [
      {
        kind: "go-on",
        label: expect.stringMatching(
          new RegExp(`^Go on with ${NOW}(?:, which .*cost.* more)?$`, "u"),
        ),
        vendor: "nvidia",
        model: NOW,
        insteadOfEnded: expect.any(String),
      },
      { kind: "choose-model", label: "Choose another model" },
    ],
  });
  expect(await chat.live.switchModel!("nvidia", NOW)).toMatchObject({ ok: true });
  expect(chat.question()).toBeUndefined();
  await vi.waitFor(() => expect(chat.settled()).toBeGreaterThan(0), wait);
  expect(chat.asked).toEqual([`${OLD} 1`, `${NOW} 1`]);
}, 90_000);

it("sends nothing after Esc and gives the message back, also when another company is connected", async () => {
  const chat = await chatOnOld({ GROQ_API_KEY: "fixture-groq" });
  chat.live.dismissAccessQuestion!();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(chat.question()).toBeUndefined();
  expect(chat.back).toEqual(["message one"]);
  expect(chat.asked).toEqual([`${OLD} 1`]);
}, 90_000);
