import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import type { ConnectVendor } from "../connect/store.js";
import { VENDOR_PROFILES } from "../connect/vendor-metadata.js";
import { type AccessEnd, accessChoices, onlyWayOn } from "./ended-access.js";
import { keyAtQuestion, type LineAccessQuestion } from "./line-access-ended.js";
import { declinedEnvKeys, givenUpEnvKeys } from "./chat-model-memory.js";
import { dropRefusedEnvKeys } from "./unnamed-model.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { TuiAccessQuestion, TuiEventHandlers } from "./tui/types.js";

vi.mock("./unnamed-model.js", async (original) => ({
  ...(await original<typeof import("./unnamed-model.js")>()),
  personAtTerminal: (io: { readonly isTty?: boolean }) => io.isTty === true,
}));

let home: string;
let env: NodeJS.ProcessEnv;
const cleanups: (() => Promise<unknown>)[] = [];
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-key-dead-end-"));
  mkdirSync(path.join(home, "work"));
  mkdirSync(path.join(home, ".omega"), { mode: 0o700 });
  env = {
    PATH: process.env.PATH,
    HOME: home,
    OMEGA_HOME: path.join(home, ".omega"),
    OMEGA_TELEMETRY: "0",
    OMEGA_MODELS_DEV_REFRESH: "0",
  };
});
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean();
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

describe("the way on when nothing can be chosen", () => {
  const way = (
    vendor: string,
    source: "env" | "key-file" | "store",
    why: AccessEnd = "refused",
    others: Parameters<typeof accessChoices>[2] = [],
  ) => {
    const ended = { vendor, why, sentence: "", short: "" };
    const sent = { vendor, source, authMode: "apiKey" } as const;
    // The line chat, which has no list of ways to connect.
    const choices = accessChoices(ended, sent, others, env).filter(({ kind }) => kind !== "connect");
    return onlyWayOn(ended, sent, choices, env);
  };

  it("is another key for every provider whose key comes from a variable", () => {
    for (const vendor of Object.keys(VENDOR_PROFILES) as ConnectVendor[]) {
      const { apiKeyEnv, keyless } = VENDOR_PROFILES[vendor];
      if (keyless === true || apiKeyEnv === undefined || vendor === "vertex") continue;
      env[apiKeyEnv] = "fixture-key";
      expect(way(vendor, "env"), vendor).toBeUndefined();
      delete env[apiKeyEnv];
    }
  });

  it("names the file, and the variable of a provider that the person added", () => {
    const file = path.join(home, ".omega", "groq.key");
    writeFileSync(file, "fixture-key\n", { mode: 0o600 });
    expect(way("groq", "key-file")).toBe(`Put another key in ${file} and start Omega again.`);
    const mine = {
      id: "mine",
      label: "Mine",
      kind: "openai-compatible",
      baseUrl: "https://models.example.test/v1",
      apiKeyEnv: "MINE_KEY",
      defaultModel: "m1",
    };
    writeFileSync(
      path.join(home, ".omega", "providers.json"),
      JSON.stringify({ version: 1, providers: [mine] }),
      { mode: 0o600 },
    );
    env.MINE_KEY = "fixture-key";
    expect(way("mine", "env")).toBe("Put another key in MINE_KEY and start Omega again.");
  });

  it("speaks of credit, and says nothing while there is something to choose", () => {
    const file = path.join(home, ".omega", "google.key");
    writeFileSync(file, "fixture-key\n", { mode: 0o600 });
    expect(way("google", "key-file", "no credit")).toBe(
      `Add credit there, or put another key in ${file} and start Omega again.`,
    );
    expect(way("google", "store")).toBeUndefined(); // another key can be typed
    env.GROQ_API_KEY = "fixture-key";
    const groq = { vendor: "groq", defaultModel: "openai/gpt-oss-120b", configured: true };
    expect(way("google", "env", "refused", [groq])).toBeUndefined();
  });
});

/** Google refuses every key but the second one. */
const refuseKey = () => {
  const error = { code: 400, message: "API key not valid. Please pass a valid API key." };
  const details = [{ reason: "API_KEY_INVALID" }];
  const asked: string[] = [];
  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST" && String(init.body).includes("message one"))
      asked.push(new URL(String(input instanceof Request ? input.url : input)).hostname);
    const headers = new Headers(init?.headers);
    const sent = `${String(input instanceof Request ? input.url : input)} ${headers.get("authorization")} ${headers.get("x-goog-api-key")}`;
    if (sent.includes("fixture-second"))
      return Response.json({ object: "list", data: [{ id: "gemini-3.5-flash-lite" }], models: [{ name: "models/gemini-3.5-flash-lite" }] });
    return Response.json([{ error: { ...error, status: "INVALID_ARGUMENT", details } }], {
      status: 400,
    });
  }) as typeof fetch;
  vi.stubGlobal("fetch", stub);
  return { stub, asked };
};
const WORDS = "Google does not accept the key in GEMINI_API_KEY. Your message is kept.";

it("the line chat names the variable and offers to take another key", async () => {
  env.GEMINI_API_KEY = "fixture-google";
  const { asked } = refuseKey();
  const out: string[] = [];
  const lines = ["message one", "2", "/exit"];
  await chatCommand(["--no-tui", "--trust-directory", "trusted", "--backend", "google"], {
    isTty: true,
    workspace: path.join(home, "work"),
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    env,
    sleep: async () => {},
    stdout: { write: (text: string) => (out.push(text), true) } as never,
    stdin: {
      async *[Symbol.asyncIterator]() {
        for (const line of lines) yield `${line}\n`;
      },
    } as never,
  });
  expect(out.join("")).toContain(`  ${WORDS}\n  1  Enter another key here, and send your message\n  2  Not now`);
  expect(asked).toHaveLength(1);
}, 60_000);

it("the full screen asks for another key, which goes before the variable from then on", async () => {
  env.GEMINI_API_KEY = "fixture-google";
  const { stub: refuses, asked } = refuseKey();
  const keys: string[] = [];
  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = [String(input instanceof Request ? input.url : input)];
    new Headers(init?.headers).forEach((value) => sent.push(value));
    if (!sent.some((value) => value.includes("AIzaSy-typed-in-the-chat"))) return await refuses(input, init);
    if (init?.method !== "POST") return Response.json({ models: [], data: [] });
    if (String(init.body).includes("message one")) keys.push("typed");
    return new Response(
      `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "Answered." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  }) as typeof fetch;
  const live = createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), workspace: home, env, fetch: stub },
    args: ["--backend", "google", "--no-society-auto", "--max-retries", "0"],
    workspaceRoot: home,
  });
  cleanups.push(async () => await (live.shutdown?.() ?? Promise.resolve(live.stop())));
  const [messages, returned, questions]: [string[], string[], TuiAccessQuestion[]] = [[], [], []];
  const handlers: TuiEventHandlers = {
    onMessage: ({ text, verboseOnly }) => {
      if (verboseOnly !== true) messages.push(text);
    },
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: () => {},
    onApproval: (request) => live.resolveApproval(request.id, "deny"),
    onModelOptions: () => {},
    onAccessQuestion: (question) => {
      if (question !== undefined) questions.push(question);
    },
    onTextReturned: (text) => returned.push(text),
    onExit: () => {},
  };
  await live.start(handlers);
  live.setWorkflowMode?.("direct");
  live.submit("message one");
  await vi.waitFor(() => expect(messages).toContain(WORDS), { timeout: 30_000 });
  expect(returned).toEqual([]);
  expect(questions[0]?.choices[0]).toEqual({ kind: "sign-in", label: "Enter another key here", account: false });
  expect(asked).toEqual(["generativelanguage.googleapis.com"]);
  expect(await live.loginApiKey?.("google", "fixture-second-key-0000")).toMatchObject({ ok: true, insteadOf: "GEMINI_API_KEY" });
  expect(env.GEMINI_API_KEY).toBeUndefined(); // for this chat, and for every omega that it starts
  const kept = readFileSync(path.join(home, ".omega", "chat-model-choice.json"), "utf8");
  expect(kept).not.toMatch(/fixture-google|fixture-second/u);
  // The next chat: the same key in the variable stays behind the saved one, another key counts again.
  expect(givenUpEnvKeys({ ...env, GEMINI_API_KEY: "fixture-google" })).toEqual(["GEMINI_API_KEY"]);
  expect(givenUpEnvKeys({ ...env, GEMINI_API_KEY: "fixture-third" })).toEqual([]);
  // It is no "no" to the variable: `omega -p` and a script send the key they always sent, and pay from no other account.
  expect(declinedEnvKeys({ ...env, GEMINI_API_KEY: "fixture-google" })).toEqual([]);
  const script = { ...env, GEMINI_API_KEY: "fixture-google" }, chat = { ...env, GEMINI_API_KEY: "fixture-google" };
  await dropRefusedEnvKeys(script, true);
  expect(script.GEMINI_API_KEY).toBe("fixture-google");
  await dropRefusedEnvKeys(chat, true, true);
  expect(chat.GEMINI_API_KEY).toBeUndefined();
}, 90_000);

describe("a key that is pasted at the question of the plain chat", () => {
  const openai = ["sk", "proj", "made0up1".repeat(5)].join("-");
  const groq = `gsk_${"made0up1".repeat(6)}`;
  const question = (choices: LineAccessQuestion["choices"]): LineAccessQuestion => ({
    vendor: "openai", connection: {}, choices, refused: "message one", waiting: [], begun: "", shownAt: 0,
  });
  const asksForKey = question([{ kind: "sign-in", label: "Enter another key here", account: false }, { kind: "not-now", label: "Not now" }]);

  it("is the answer to it, also as a line for the shell", () => {
    expect(keyAtQuestion(asksForKey, openai)).toEqual({ key: openai, fits: true });
    expect(keyAtQuestion(asksForKey, `export OPENAI_API_KEY=${openai}`)).toEqual({ key: openai, fits: true });
  });

  it("goes nowhere when no line takes it", () => {
    expect(keyAtQuestion(asksForKey, groq)).toEqual({ key: groq, fits: false });
    expect(keyAtQuestion(question([{ kind: "not-now", label: "Not now" }]), openai)).toEqual({ key: openai, fits: false });
  });

  it("is not seen in a number, a message, or without a question", () => {
    for (const line of ["1", "please look at the shop", "retry"]) expect(keyAtQuestion(asksForKey, line)).toBeUndefined();
    expect(keyAtQuestion(undefined, openai)).toBeUndefined();
  });
});
