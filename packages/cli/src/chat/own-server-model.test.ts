import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelProvider } from "@omega/core";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { OmegaConnectStore } from "../connect/store.js";
import { setManagedSettingsSystemPathForTests } from "./managed-settings.js";
import { nextAtOwnServer, placeAt } from "./own-server-model.js";
import { unnamedDefaultOf } from "./other-models.js";
import { resolveDefaultConnectBackend, wrapEachDefault } from "./previous-default-model.js";
import { refusedModelAdvice } from "./refused-model-advice.js";
import { startModel } from "./start-default-model.js";

const scratch = mkdtempSync(path.join(tmpdir(), "omega-own-server-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let home = "";
beforeEach(() => {
  home = mkdtempSync(path.join(scratch, "home-"));
});
const envAt = (address: string): NodeJS.ProcessEnv => ({
  HOME: home,
  OMEGA_HOME: path.join(home, ".omega"),
  OPENAI_API_KEY: "sk-made-up-0123456789",
  OPENAI_BASE_URL: address,
});
const HERE = "http://127.0.0.1:4000/v1";

/** One chat at a server that has `has`, and names them where `lists`. */
const chat = async (
  has: readonly string[],
  {
    lists = false,
    address = HERE,
    model,
    wrap = (each) => each,
  }: {
    lists?: boolean;
    address?: string;
    model?: string;
    wrap?: (each: ModelProvider) => ModelProvider;
  } = {},
) => {
  const env = envAt(address);
  const asked: string[] = [];
  const fetch = (async (input: unknown, init?: RequestInit) => {
    if (!String(input).startsWith(address)) throw new Error(`asked elsewhere: ${String(input)}`);
    if (init?.body === undefined)
      return lists
        ? Response.json({ data: has.map((id) => ({ id })) })
        : new Response("no", { status: 404 });
    const { model: name } = JSON.parse(String(init.body)) as { model: string };
    asked.push(name);
    if (!has.includes(name)) {
      const message = `The model \`${name}\` does not exist.`;
      return Response.json(
        { error: { message, type: "NotFoundError", code: 404 } },
        { status: 404 },
      );
    }
    const said = `from ${name}`;
    return String(input).endsWith("/responses")
      ? Response.json({
          id: "r",
          status: "completed",
          output: [
            { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] },
          ],
        })
      : Response.json({
          choices: [
            { index: 0, message: { role: "assistant", content: said }, finish_reason: "stop" },
          ],
        });
  }) as typeof globalThis.fetch;
  const notices: string[] = [];
  const resolved = await resolveDefaultConnectBackend(
    {
      vendor: "openai",
      store: new OmegaConnectStore({ env }),
      env,
      fetch,
      ...(model === undefined ? {} : { model }),
    },
    (line) => notices.push(line),
  );
  if (!resolved.ok) throw new Error(resolved.reason);
  const provider = wrapEachDefault(resolved.provider, wrap);
  const agent = { id: "a", name: "A", instructions: "", model: resolved.model };
  const messages = [{ role: "user" as const, content: "hello" }];
  const ask = async () =>
    await provider.generate({ agent, messages, tools: [], modalities: ["text"] }).then(
      ({ content }) => String(content),
      (error: Error) => error.message,
    );
  return { env, asked, notices, ask, provider: resolved.provider };
};

describe("a server at an address of the person's own", () => {
  it("that has the model Omega always asked for hears of no other", async () => {
    const { ask, asked, notices } = await chat(["gpt-4o", "gpt-6.2-sol"], { lists: true });
    expect([await ask(), await ask()]).toEqual(["from gpt-4o", "from gpt-4o"]);
    expect(asked).toEqual(["gpt-4o", "gpt-4o"]);
    expect(notices).toEqual([]);
  });

  it("that names none gets the default of now with the same message, and it is kept for this address only", async () => {
    const first = await chat(["gpt-6.2-sol"]);
    expect([await first.ask(), await first.ask()]).toEqual([
      "from gpt-6.2-sol",
      "from gpt-6.2-sol",
    ]);
    expect(first.asked.filter((one) => one === "gpt-4o")).toHaveLength(1);
    expect(first.notices).toEqual([
      "Your model server has no gpt-4o. Omega uses gpt-6.2-sol there from now on. To choose another: --model or /model",
    ]);
    const next = await chat(["gpt-6.2-sol"]);
    expect(await next.ask()).toBe("from gpt-6.2-sol");
    expect(next.asked).not.toContain("gpt-4o");
    expect(next.notices).toEqual([]);
    expect(startModel("openai", "apiKey", envAt("http://127.0.0.1:5000/v1"))).toBe("gpt-4o");
    const kept = readFileSync(path.join(home, ".omega", "default-model-notices.json"), "utf8");
    expect(kept).not.toContain("127.0.0.1"); // the path of an address can hold a secret
  });

  it("gives the model it names, and what is around the provider is around that one too", async () => {
    const wrapped: string[] = [];
    const wrap = (each: ModelProvider): ModelProvider => ({
      ...each,
      id: each.id,
      generate: async (request) => {
        wrapped.push(each.id);
        return await each.generate(request);
      },
    });
    const { ask } = await chat(["house-1", "text-embedding-1"], { lists: true, wrap });
    expect(await ask()).toBe("from house-1");
    expect(wrapped).toHaveLength(2);
    expect(wrapped[1]).toContain("house-1");
  });

  it("with several models that Omega does not know is not guessed at: their names are said", async () => {
    const { ask, asked, env, provider, notices } = await chat(
      ["house-1", "house-2", "house-3", "house-4"],
      { lists: true },
    );
    const message = await ask();
    expect(message).toContain("gpt-4o");
    expect(asked).toEqual(["gpt-4o"]);
    expect(notices).toEqual([]);
    const unnamed = unnamedDefaultOf(provider);
    expect(unnamed).toBeDefined();
    const advice = refusedModelAdvice(message, {
      model: "gpt-4o",
      provider: "openai",
      env,
      unnamed,
    });
    expect(advice?.inChat).toBe(
      "It has house-1, house-2, house-3 and 1 more. Choose one with /model.",
    );
    expect(advice?.again).toContain("behind --model, or set OMEGA_OPENAI_MODEL.");
  });

  it("that has neither and names none leads to the question for a name", async () => {
    const { ask, env, provider } = await chat(["house-1"]);
    const advice = refusedModelAdvice(await ask(), {
      model: "gpt-4o",
      provider: "openai",
      env,
      unnamed: unnamedDefaultOf(provider),
    });
    expect(advice?.inChat).toBe("Which model does it have? Type /model openai and its name.");
  });

  it("is not asked for a model that the managed settings forbid", async () => {
    const file = path.join(home, "managed-settings.json");
    writeFileSync(file, JSON.stringify({ models: { denylist: ["gpt-6.2-sol"] } }));
    setManagedSettingsSystemPathForTests(file);
    try {
      const { ask, asked } = await chat(["gpt-6.2-sol"]);
      expect(await ask()).toContain("does not exist");
      expect(asked).toEqual(["gpt-4o"]);
    } finally {
      setManagedSettingsSystemPathForTests(undefined);
    }
  });

  it("gets no other model than the one that somebody chose", async () => {
    const { ask, asked, notices } = await chat(["gpt-6.2-sol"], { lists: true, model: "gpt-4o" });
    expect(await ask()).toContain("does not exist");
    expect(asked).toEqual(["gpt-4o"]);
    expect(notices).toEqual([]);
  });
});

it("the next model is one the server names, the known ones first, and never the refused one", () => {
  const next = (listed: readonly string[] | undefined, refused = "gpt-4o") =>
    nextAtOwnServer(placeAt("test", HERE), listed, refused, "gpt-6.2-sol");
  expect(next(undefined)).toBe("gpt-6.2-sol");
  expect(next([])).toBe("gpt-6.2-sol");
  expect(next(undefined, "gpt-6.2-sol")).toBeUndefined();
  expect(next(["house-1", "gpt-6.2-sol", "gpt-6.3-astra"])).toBe("gpt-6.2-sol");
  expect(next(["gpt-4o", "house-1"])).toBe("house-1");
  expect(next(["house-1", "house-2"])).toBeUndefined();
});
