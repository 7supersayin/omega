import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  ModelProviderHttpError,
  type ModelProvider,
  type ModelRequest,
  type ModelStreamEvent,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import {
  createChatOutputLimit,
  createLeftOutOutputLimitNote,
  fitOutputLimit,
} from "./left-out-output-limit.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiMessage } from "./tui/types.js";

const LINE = /is not used: the model service of this chat takes no output limit\./gu;
const SKEPTIC =
  'VERDICT: CORRECT\n{"deliverables":[],"statedCheck":null,"properties":[],"examples":[],"requiredMechanisms":[],"mechanismGroundings":[],"sizeLimits":[]}';

async function* lines(...values: readonly string[]): AsyncIterable<string> {
  yield* values;
}

/** Answers every turn and, like a ChatGPT sign-in, refuses a request that carries an output limit. */
function service(honorsMaxOutputTokens: boolean): ModelProvider & { readonly limits: unknown[] } {
  const limits: unknown[] = [];
  const answer = (request: ModelRequest): string => {
    if (request.agent.id !== "omega-chat") return SKEPTIC;
    limits.push(request.maxOutputTokens);
    if (!honorsMaxOutputTokens && request.maxOutputTokens !== undefined)
      throw new Error("capped request refused");
    return "Hello there.";
  };
  return {
    id: "fixture",
    supports: ["text"],
    honorsMaxOutputTokens,
    limits,
    async generate(request) {
      return { content: answer(request) };
    },
    async *stream(request): AsyncIterable<ModelStreamEvent> {
      const content = answer(request);
      yield { kind: "model.stream.delta", content };
      yield { kind: "model.stream.completed", response: { content } };
    },
  };
}

describe("an output limit on a service that takes none", () => {
  let root: string;
  let stderr: string;
  const controllers: ChatTuiController[] = [];
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omega-left-out-limit-"));
    vi.stubEnv("HOME", root);
    vi.stubEnv("OMEGA_HOME", path.join(root, ".omega"));
    stderr = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
  });
  afterEach(async () => {
    for (const controller of controllers.splice(0))
      await (controller.shutdown?.() ?? controller.stop());
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });

  async function chat(
    args: readonly string[],
    options: {
      provider: ModelProvider;
      env?: Record<string, string>;
      stdin?: AsyncIterable<string>;
    },
  ): Promise<{ code: number; stdout: string }> {
    let stdout = "";
    const code = await chatCommand(["--backend", "openai", "--model", "fixture", ...args], {
      stdout: { write: (value: string) => ((stdout += value), true) },
      isTty: false,
      color: false,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: root,
        OMEGA_HOME: path.join(root, ".omega"),
        OMEGA_NO_UPDATE_CHECK: "1",
        ...options.env,
      },
      workspace: root,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      provider: options.provider,
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
    });
    return { code, stdout };
  }

  it.each([
    ["the variable", [], { OMEGA_MAX_OUTPUT_TOKENS: "9000" }, "OMEGA_MAX_OUTPUT_TOKENS=9000 "],
    ["the flag", ["--max-output-tokens", "9000"], {}, "--max-output-tokens 9000 "],
    [
      "both",
      ["--max-output-tokens", "9000"],
      { OMEGA_MAX_OUTPUT_TOKENS: "8000" },
      "--max-output-tokens 9000 ",
    ],
  ])(
    "answers `omega chat <prompt>` and names %s once on stderr",
    async (_name, args, env, named) => {
      const provider = service(false);
      const result = await chat([...args, "hello"], { provider, env });
      expect(result.code, result.stdout).toBe(0);
      expect(result.stdout).toContain("Hello there.");
      expect(result.stdout).not.toMatch(LINE);
      expect(provider.limits.every((limit) => limit === undefined)).toBe(true);
      expect(stderr.match(LINE)).toHaveLength(1);
      expect(stderr).toContain(named);
    },
    60_000,
  );

  it("keeps --json output clean", async () => {
    const result = await chat(["--json", "hello"], {
      provider: service(false),
      env: { OMEGA_MAX_OUTPUT_TOKENS: "9000" },
    });
    expect(result.code, result.stdout).toBe(0);
    for (const line of result.stdout.trim().split("\n"))
      expect(() => JSON.parse(line)).not.toThrow();
    expect(stderr.match(LINE)).toHaveLength(1);
  }, 60_000);

  it("says it once in a chat with two piped messages", async () => {
    const result = await chat([], {
      provider: service(false),
      env: { OMEGA_MAX_OUTPUT_TOKENS: "9000" },
      stdin: lines("one", "two"),
    });
    expect(result.code, result.stdout).toBe(0);
    expect(result.stdout.match(/Hello there\./gu)?.length).toBeGreaterThanOrEqual(2);
    expect(stderr.match(LINE)).toHaveLength(1);
  }, 60_000);

  it("still sends the limit to a service that takes one, and says nothing", async () => {
    const provider = service(true);
    const result = await chat(["hello"], { provider, env: { OMEGA_MAX_OUTPUT_TOKENS: "9000" } });
    expect(result.code, result.stdout).toBe(0);
    expect(provider.limits[0]).toBe(9000);
    expect(stderr).not.toMatch(LINE);
  }, 60_000);

  it("says nothing without a limit", async () => {
    const result = await chat(["hello"], { provider: service(false) });
    expect(result.code, result.stdout).toBe(0);
    expect(stderr).not.toMatch(LINE);
    expect(
      createLeftOutOutputLimitNote([], { OMEGA_MAX_OUTPUT_TOKENS: "off" })(service(false)),
    ).toBeUndefined();
  }, 60_000);

  it("sends the limit in a line chat too, with every message", async () => {
    const provider = service(true);
    const result = await chat(["--max-output-tokens", "9000"], {
      provider,
      stdin: lines("one", "two"),
    });
    expect(result.code, result.stdout).toBe(0);
    expect(provider.limits).toEqual([9000, 9000]);
  }, 60_000);

  it("answers every message of a line chat where the limit is more than the window leaves", async () => {
    const provider = service(true);
    const { generate, stream } = provider;
    const seen: (number | undefined)[] = [];
    const strict = (request: ModelRequest): void => {
      if (request.agent.id === "omega-chat") seen.push(request.maxOutputTokens);
      if ((request.maxOutputTokens ?? 0) >= 64_000)
        throw new ModelProviderHttpError(
          "This model's maximum context length is 64000 tokens.",
          400,
          undefined,
        );
    };
    provider.generate = async (request) => (strict(request), generate(request));
    provider.stream = (request) => (strict(request), stream!(request));
    const result = await chat([], {
      provider,
      env: { OMEGA_MAX_OUTPUT_TOKENS: "64000" },
      stdin: lines("one", "two"),
    });
    expect(result.code, result.stdout).toBe(0);
    expect(result.stdout.match(/Hello there\./gu)?.length).toBeGreaterThanOrEqual(2);
    expect(seen).toEqual([64_000, undefined, undefined]);
  }, 60_000);

  it("shows it once in the full screen, as a message", async () => {
    vi.stubEnv("OMEGA_MAX_OUTPUT_TOKENS", "9000");
    const messages: TuiMessage[] = [];
    let settled = 0;
    const noop = (): void => {};
    const handlers: TuiEventHandlers = {
      onMessage: (message) => messages.push(message),
      onStatus: (status) => {
        if (status.settledTurn === true) settled++;
      },
      onStreamDelta: noop,
      onStreamEnd: noop,
      onTool: noop,
      onThinking: noop,
      onApproval: noop,
      onModelOptions: noop,
      onSocietyTree: noop,
      onExit: noop,
    };
    const controller = createLiveTuiController({
      io: {
        provider: service(false),
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        workspace: root,
      },
      args: ["--model", "fixture"],
      workspaceRoot: root,
    });
    controllers.push(controller);
    await controller.start(handlers);
    for (const [turn, text] of ["hello there friend", "and once more please"].entries()) {
      controller.submit(text);
      await vi.waitFor(() => expect(settled).toBeGreaterThan(turn), { timeout: 20_000 });
    }
    expect(
      messages.filter((message) => message.role === "system" && message.text.match(LINE) !== null),
    ).toHaveLength(1);
    expect(stderr).not.toMatch(LINE);
  }, 60_000);
});

describe("the output limit of a chat", () => {
  const inUse = (model: string, vendor = "anthropic", takesLimit = true) => ({
    provider: service(takesLimit),
    vendor,
    model,
  });
  afterEach(() => createChatOutputLimit([], {}));

  it("is what its own turns carry, and one line for each model that writes less says so", () => {
    const { tokens, note } = createChatOutputLimit(["--max-output-tokens", "100000"], {});
    expect([tokens(inUse("claude-opus-5-6")), note(inUse("claude-opus-5-6"))]).toEqual([
      100_000,
      undefined,
    ]);
    expect(tokens(inUse("claude-haiku-4-5"))).toBe(64_000);
    expect(note(inUse("claude-haiku-4-5"))).toBe(
      "claude-haiku-4-5 writes at most 64,000 tokens in one answer; Omega uses that.",
    );
    expect(note(inUse("claude-haiku-4-5"))).toBeUndefined();
    expect(note(inUse("claude-opus-4-1"))).toContain("claude-opus-4-1 writes at most 32,000");
  });

  it("is none without a number, or with a service that takes none, and as it was set for a model Omega does not know", () => {
    expect(createChatOutputLimit([], {}).tokens(inUse("claude-opus-5-6"))).toBeUndefined();
    const { tokens, note } = createChatOutputLimit([], { OMEGA_MAX_OUTPUT_TOKENS: "400000" });
    expect(tokens(inUse("claude-opus-5-6"))).toBe(128_000);
    expect(tokens(inUse("anthropic/claude-opus-5.6", "openrouter"))).toBe(128_000);
    expect(note(inUse("anthropic/claude-opus-5.6", "openrouter"))).toBe(
      "anthropic/claude-opus-5.6 writes at most 128,000 tokens in one answer; Omega uses that.",
    );
    expect(tokens(inUse("gpt-6-luna", "openai", false))).toBeUndefined();
    expect(tokens(inUse("made-up-model", "openrouter"))).toBe(400_000);
    expect(note(inUse("made-up-model", "openrouter"))).toBeUndefined();
  });
});

it("a refused setting is told once for each service, also when two of them have a model of the same name", async () => {
  const said: string[] = [];
  const ask = async (providerId: string): Promise<void> => {
    const leaf = {
      id: `${providerId}:one-name`,
      supports: ["text"],
      route: { providerId, modelId: "one-name" },
      async generate(request: ModelRequest) {
        if (request.maxOutputTokens !== undefined)
          throw new ModelProviderHttpError("Unsupported parameter: 'max_tokens'", 400, undefined);
        return { content: "Hello there." };
      },
    } as unknown as ModelProvider;
    fitOutputLimit(leaf, ["--max-output-tokens", "500"], {}, (line) => said.push(line));
    const messages = [{ role: "user", content: "hello" }];
    await leaf.generate({ messages, tools: [], maxOutputTokens: 500 } as unknown as ModelRequest);
  };
  for (const service of ["first-service", "first-service", "second-service"]) await ask(service);
  expect(said).toHaveLength(2);
  expect(said[0]).toBe(
    "--max-output-tokens 500 is not used: the model service of this chat takes no output limit.",
  );
});
