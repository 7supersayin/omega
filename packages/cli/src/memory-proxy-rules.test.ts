import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setManagedSettingsSystemPathForTests } from "./chat/managed-settings.js";
import { selectMemoryEmbedder } from "./memory-embedder-selection.js";
import { memoryProxyCommand } from "./memory-living-command.js";
import { underProxyRules } from "./memory-proxy-rules.js";
import { embedderRefusal } from "./model-policy.js";

const PROXY = "https://models.acme.example";
let home = "";
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-memory-rules-"));
  vi.stubEnv("OMEGA_HOME", path.join(home, "omega"));
});
afterEach(() => {
  setManagedSettingsSystemPathForTests(undefined);
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function rules(settings: object): string {
  const file = path.join(home, "managed-settings.json");
  writeFileSync(file, JSON.stringify(settings));
  setManagedSettingsSystemPathForTests(file);
  return file;
}

describe("omega memory proxy under the managed settings", () => {
  const start = (upstream?: string): Promise<number> =>
    memoryProxyCommand(
      [
        ...(upstream === undefined ? [] : ["--upstream", upstream]),
        ...["--store", path.join(home, "memory.json"), "--port", "0", "--check"],
      ],
      { stdout: { write: () => true } } as never,
    );

  it("starts without rules, and for a company that allows its own server or the provider it sends to", async () => {
    expect(await start(PROXY)).toBe(0);
    rules({ auth: { allowedProviders: ["gateway"] } });
    expect(await start(PROXY)).toBe(0);
    rules({ auth: { allowedProviders: ["openai"] } });
    expect(await start()).toBe(0); // OpenAI is where it sends unless told otherwise
  });

  it("does not start for a server that the list leaves out, and says what permits it", async () => {
    const file = rules({ auth: { allowedProviders: ["anthropic"] } });
    await expect(start(PROXY)).rejects.toThrow(
      `The proxy sends to models.acme.example: to permit that, an administrator adds "gateway" to auth.allowedProviders in ${file}.`,
    );
    await expect(start()).rejects.toThrow("The proxy sends to api.openai.com");
    await expect(start("https://gateway.futureagi.com")).rejects.toThrow(
      "The request would go to Future AGI.",
    );
  });

  it("answers a request for a model that is not permitted itself, by the rules as they are then", async () => {
    const sent: string[] = [];
    const send = async (input: RequestInfo | URL): Promise<Response> => {
      sent.push(String(input));
      return Response.json({ ok: true });
    };
    const ask = async (
      address: string,
      body: string,
    ): Promise<{ status: number; text: string }> => {
      const answer = await underProxyRules(
        send as typeof fetch,
        process.env,
        address,
      )(`${address}/v1/chat/completions`, { method: "POST", body });
      return { status: answer.status, text: await answer.text() };
    };
    const body = JSON.stringify({ model: "gpt-4o", messages: [] });
    expect((await ask(PROXY, body)).status).toBe(200);
    rules({ models: { denylist: ["gpt-*"] } });
    const denied = await ask(PROXY, body);
    expect(denied.status).toBe(403);
    expect(JSON.parse(denied.text)).toMatchObject({
      error: {
        code: "managed_settings",
        message: expect.stringContaining("Ask for a permitted model"),
      },
    });
    rules({ models: { denylist: ["groq/*"] } });
    expect((await ask(PROXY, body)).status).toBe(200);
    expect((await ask("https://api.groq.com/openai", body)).text).toContain(
      'the rules for \\"groq\\" hold',
    );
    const file = rules({ models: { allowlist: ["claude-*"] } });
    expect((await ask(PROXY, body)).text).toContain(
      `adds \\"gateway/gpt-4o\\" to models.allowlist in ${file}`,
    );
    rules({ models: { allowlist: ["gateway/gpt-4o"] } });
    expect((await ask(PROXY, body)).status).toBe(200);
    expect(sent).toHaveLength(3);
  });
});

describe("a request through the proxy that names several models, or none", () => {
  const send = (async () => Response.json({ ok: true })) as typeof fetch;
  const status = async (body: object): Promise<number> =>
    (
      await underProxyRules(
        send,
        process.env,
        PROXY,
      )(`${PROXY}/v1/responses`, {
        method: "POST",
        body: JSON.stringify(body),
      })
    ).status;

  it.each([
    [
      "the ones a gateway goes on with",
      { model: "claude-haiku", models: ["claude-haiku", "gpt-4o"] },
    ],
    ["its fallbacks", { model: "claude-haiku", fallbacks: [{ model: "gpt-4o" }] }],
    ["a map of fallbacks", { model: "claude-haiku", fallbacks: [{ "claude-haiku": ["gpt-4o"] }] }],
    ["the model of a tool", { model: "claude-haiku", tools: [{ type: "image", model: "gpt-4o" }] }],
    ["only a list", { models: ["gpt-4o"] }],
    ["a list where the model belongs", { model: ["gpt-4o"] }],
  ])("is refused for %s", async (_which, body) => {
    expect(await status(body)).toBe(200);
    rules({ models: { denylist: ["gpt-*"] } });
    expect(await status(body)).toBe(403);
    rules({ models: { allowlist: ["claude-*"] } });
    expect(await status(body)).toBe(403);
    rules({ models: { denylist: ["mistral-*"] } });
    expect(await status(body)).toBe(200);
  });

  it("is refused without a model only under a rule about models, and says so", async () => {
    const stored = { prompt: { id: "pmpt_1" }, input: "hi" };
    expect(await status(stored)).toBe(200);
    rules({ models: { allowlist: ["claude-*"] } });
    const withTool = { ...stored, tools: [{ type: "image", model: "claude-haiku" }] };
    expect(await status(withTool)).toBe(403);
    for (const model of ["", "  "]) expect(await status({ ...stored, model })).toBe(403);
    rules({ auth: { allowedProviders: ["gateway"] } });
    expect(await status(stored)).toBe(200);
    for (const models of [{ denylist: ["gpt-*"] }, { allowlist: ["claude-*"] }]) {
      rules({ models });
      const answer = await underProxyRules(
        send,
        process.env,
        PROXY,
      )(`${PROXY}/v1/responses`, {
        method: "POST",
        body: JSON.stringify(stored),
      });
      expect(answer.status).toBe(403);
      expect(await answer.text()).toContain("the request names no model");
    }
  });
});

it("reads the managed settings once for a request, however many models it names", async () => {
  rules({ models: { denylist: ["mistral-*"] } });
  const models = Array.from({ length: 20_000 }, (_, at) => `gpt-${at}`);
  const send = vi.fn(async () => Response.json({ ok: true }));
  const proxy = underProxyRules(send as typeof fetch, process.env, PROXY);
  await proxy(`${PROXY}/v1/responses`, { body: JSON.stringify({ models }) });
  expect(send).toHaveBeenCalledTimes(1);
});

it("does not advise a key in the shell that the proxy would not send", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  rules({ auth: { allowedProviders: ["anthropic"] } });
  const args = ["--upstream", PROXY, "--store", path.join(home, "memory.json"), "--check"];
  const io = { stdout: { write: () => true } } as never;
  const refused: unknown = await memoryProxyCommand(args, io).catch((error: unknown) => error);
  expect(String(refused)).toContain('adds "gateway" to auth.allowedProviders');
  expect(String(refused)).not.toContain("--backend");
});

it.each([
  [{ allowedLoginMethods: ["oauth-browser"] }, 'adds "gateway" to auth.allowedLoginMethods in '],
  [{ forceLoginMethod: "oauth-browser" }, "takes auth.forceLoginMethod out of "],
])("names what permits a key when the rule is about how one signs in: %j", async (auth, words) => {
  const file = rules({ auth });
  const args = ["--upstream", PROXY, "--store", path.join(home, "memory.json"), "--check"];
  const io = { stdout: { write: () => true } } as never;
  await expect(memoryProxyCommand(args, io)).rejects.toThrow(
    `to models.acme.example: to permit that, an administrator ${words}${file}`,
  );
});

it("neither starts nor sends while the managed settings cannot be read", async () => {
  const file = rules({});
  writeFileSync(file, "{");
  const said =
    "The proxy to models.acme.example is blocked because managed settings failed closed.";
  const args = ["--upstream", PROXY, "--store", path.join(home, "memory.json"), "--port", "0"];
  const io = { stdout: { write: () => true } } as never;
  await expect(memoryProxyCommand([...args, "--check"], io)).rejects.toThrow(said);
  const send = vi.fn(async () => Response.json({ ok: true }));
  for (const body of [{ model: "gpt-4o" }, { prompt: { id: "pmpt_1" } }]) {
    const proxy = underProxyRules(send as typeof fetch, process.env, PROXY);
    const answer = await proxy(`${PROXY}/v1/responses`, { body: JSON.stringify(body) });
    expect(answer.status).toBe(403);
    expect(await answer.text()).toContain(said);
  }
  expect(send).not.toHaveBeenCalled();
});

describe("memory recall under a deny rule", () => {
  /** What is chosen for these variables, and every line that is said. */
  function choose(env: Record<string, string>): { chosen: boolean; said: string[] } {
    const said: string[] = [];
    const embedder = selectMemoryEmbedder({
      env,
      vertex: () => undefined,
      notice: (line) => void said.push(line),
      refusal: (provider, address, model) => embedderRefusal(env, provider, address, model),
    });
    return { chosen: embedder !== undefined, said };
  }
  const OPENAI = { OPENAI_API_KEY: "test-key" };

  it("goes on with its search by words, and says why", () => {
    expect(choose(OPENAI)).toEqual({ chosen: true, said: [] });
    for (const rule of ["openai/*", "openai:text-embedding-*", "text-embedding-3-*"]) {
      rules({ models: { denylist: [rule] } });
      const { chosen, said } = choose(OPENAI);
      expect(chosen, rule).toBe(false);
      expect(said, rule).toHaveLength(1);
      expect(said[0]).toMatch(
        /^omega: memory recall may not use openai: .*\(models\.denylist\).*; memory recall stays lexical\.\n$/u,
      );
    }
  });

  it("is about the server that gets the text, too", () => {
    const env = {
      ...OPENAI,
      OMEGA_EMBEDDER: "openai",
      OMEGA_EMBEDDING_BASE_URL: "https://api.mistral.ai/v1",
    };
    rules({ models: { denylist: ["mistral/*"] } });
    const { chosen, said } = choose(env);
    expect(chosen).toBe(false);
    expect(said[0]).toContain("Name another provider in OMEGA_EMBEDDER, or ask your administrator");
    expect(choose(OPENAI).chosen).toBe(true);
  });

  it("leaves recall alone where only the list of allowed models has no embedding model", () => {
    rules({ models: { allowlist: ["claude-*"] } });
    expect(choose(OPENAI)).toEqual({ chosen: true, said: [] });
  });
});
