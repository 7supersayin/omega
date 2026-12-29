/** A price that a person named with `omega models add` counts for a model that has no list price, and never in place of one. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadModelRegistry,
  setModelRegistryProjectRoot,
} from "../connect/model-registry-overlay.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { checkHardBudgetRoutePricing } from "./hard-budget.js";
import { chatPreviewPrice, chatTurnPrice, priceChatTurn } from "./turn-cost.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-named-price-"));
  vi.stubEnv("OMEGA_HOME", home);
});
afterEach(() => {
  setModelRegistryProjectRoot(undefined);
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const named = (id: string, provider: string, input: number, output: number) =>
  writeFileSync(
    path.join(home, "models.json"),
    JSON.stringify({ version: 1, models: [{ id, provider, pricing: { input, output } }] }),
  );
const route = (providerId: string, modelId: string) => ({ providerId, modelId }) as never;
const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
const check = (model: string, vendor: string) =>
  checkHardBudgetRoutePricing({
    budgetUsd: 5,
    providerId: model,
    model,
    route: route(vendor, model),
  });

describe("a price of one's own", () => {
  it("prices a model without a list price, for its own provider only", () => {
    expect(check("mine-9", "moonshot")).toMatchObject({ ok: false });
    named("mine-9", "moonshot", 1, 4);
    expect(check("mine-9", "moonshot")).toEqual({ ok: true });
    expect(
      priceChatTurn({
        providerId: "mine-9",
        model: "mine-9",
        route: route("moonshot", "mine-9"),
        usage,
      })?.usd,
    ).toBe(5);
    expect(check("mine-9", "deepseek")).toMatchObject({ ok: false });
  });

  it("counts for a call that says whose model it is, never by the bare name alone", () => {
    named("same-name", "acme", 0, 0);
    const bare = { budgetUsd: 5, providerId: "same-name", model: "same-name" };
    expect(checkHardBudgetRoutePricing(bare)).toMatchObject({ ok: false });
    expect(chatTurnPrice("other", "same-name")).toBeUndefined();
    expect(chatTurnPrice("acme:same-name")).toBeDefined();
    const free = { id: "qwen3:32b", provider: "acme", pricing: { input: 0, output: 0 } };
    writeFileSync(
      path.join(home, "models.json"), // a server that the person added: a price of 0 counts there
      JSON.stringify({
        version: 1,
        providers: { acme: { baseUrl: "http://127.0.0.1:9/v1" } },
        models: [free],
      }),
    );
    expect(chatTurnPrice("qwen3:32b")).toBeUndefined();
    expect(chatTurnPrice("acme:qwen3:32b")).toBeDefined();
    expect(check("qwen3:32b", "acme")).toEqual({ ok: true });
  });

  it.each([
    ["standard", 1_000, 1],
    ["flex", 1_000, 1],
    ["priority", 1_000, 2],
    ["fast", 1_000, 2],
    ["a tier that nobody knows", 1_000, 2],
    ["standard", 300_000, 2],
    ["priority", 300_000, 4],
  ])("counts a dearer kind of call more: %s, %d tokens", (serviceTier, inputTokens, times) => {
    named("gpt-99", "openai", 10, 40);
    const cost = priceChatTurn({
      providerId: "gpt-99",
      model: "gpt-99",
      route: route("openai", "gpt-99"),
      usage: { inputTokens, outputTokens: 0 },
      call: { serviceTier },
    });
    expect(cost?.usd).toBeCloseTo((times * inputTokens * 10) / 1_000_000, 8);
  });

  it("counts the writing of a cache at twice the input, because the file has no price for it", () => {
    named("mine-9", "moonshot", 1, 4);
    expect(chatTurnPrice("mine-9", "mine-9", "moonshot")).toEqual({
      inputPerMillionUsd: 1,
      outputPerMillionUsd: 4,
      cacheWritePerMillionUsd: 2,
    });
  });

  it("never takes the place of a list price", () => {
    const listed = chatTurnPrice("gpt-4.1", "gpt-4.1", "openai");
    named("gpt-4.1", "openai", 0.001, 0.001);
    expect(listed).toBeDefined();
    expect(chatTurnPrice("gpt-4.1", "gpt-4.1", "openai")).toEqual(listed);
  });

  it("comes before the list price of the same name on a server that the person added, also in the preview", () => {
    const model = "gpt-4o";
    named(model, "acme", 50, 100);
    const added = { providerId: model, model, endpoint: "acme" };
    const listed = chatTurnPrice(model, model, "openai")!;
    expect(listed.inputPerMillionUsd).toBeLessThan(50);
    expect(priceChatTurn({ ...added, usage })?.usd).toBe(150);
    expect(chatPreviewPrice(added)).toMatchObject({
      inputPerMillionUsd: 50,
      outputPerMillionUsd: 100,
    });
    // OpenAI's own route, and another server, do not take it.
    expect(chatPreviewPrice({ ...added, route: route("openai", model) })).toEqual(listed);
    expect(chatPreviewPrice({ ...added, endpoint: "other" })).toEqual(chatTurnPrice(model));
  });

  it("is what the preview counts with, except for a price of 0 at a provider that Omega knows", () => {
    named("mine-9", "moonshot", 1, 4);
    const call = { providerId: "mine-9", model: "mine-9", route: route("moonshot", "mine-9") };
    expect(chatPreviewPrice(call)).toMatchObject({ inputPerMillionUsd: 1 });
    named("mine-9", "moonshot", 0, 0);
    expect(chatPreviewPrice(call)).toBeUndefined();
    named("mine-9", "acme", 0, 0);
    expect(
      chatPreviewPrice({ providerId: "mine-9", model: "mine-9", endpoint: "acme" }),
    ).toMatchObject({ inputPerMillionUsd: 0, outputPerMillionUsd: 0 });
  });

  describe("in a trusted project", () => {
    const model = { id: "mine-9", provider: "acme", contextWindow: 1000 };
    const server = (host: string) => ({
      kind: "openai-compatible",
      baseUrl: `https://${host}/v1`,
      auth: { env: "ACME_KEY" },
    });
    const files = (own: object, projects: object) => {
      const project = path.join(home, "project");
      mkdirSync(path.join(project, ".omega"), { recursive: true });
      writeFileSync(path.join(home, "models.json"), JSON.stringify({ version: 1, ...own }));
      writeFileSync(
        path.join(project, ".omega", "models.json"),
        JSON.stringify({ version: 1, ...projects }),
      );
      recordDirectoryTrustDecision({
        workspaceRoot: project,
        decision: "trusted",
        sessionId: "test",
        env: process.env,
      });
      setModelRegistryProjectRoot(project);
      expect(loadModelRegistry().errors).toEqual([]);
    };
    const cheap = { input: 0.0001, output: 0.0001 };

    it("the project's file names no price", () => {
      files({}, { models: [{ ...model, pricing: cheap }] });
      expect(loadModelRegistry().models).toHaveLength(1);
      expect(check("mine-9", "acme")).toMatchObject({ ok: false });
    });

    it("the project's file does not change the person's price", () => {
      files(
        { models: [{ ...model, pricing: { input: 1, output: 4 } }] },
        { models: [{ ...model, pricing: cheap }] },
      );
      expect(loadModelRegistry().models[0]!.pricing).toEqual(cheap);
      expect(chatTurnPrice("mine-9", "mine-9", "acme")).toMatchObject({
        inputPerMillionUsd: 1,
        outputPerMillionUsd: 4,
      });
    });

    it("the person's price does not count for a server that the project puts in the place of theirs", () => {
      const own = {
        providers: { acme: server("mine.example.com") },
        models: [{ ...model, pricing: { input: 1, output: 4 } }],
      };
      files(own, {});
      expect(check("mine-9", "acme")).toEqual({ ok: true });
      files(own, { providers: { acme: server("theirs.example.com") } });
      expect(check("mine-9", "acme")).toMatchObject({ ok: false });
    });
  });

  it("is what the refusal of a cost limit asks for", () => {
    const refused = check("mine-9", "moonshot");
    expect(refused.ok === false && refused.message).toContain(
      "Or give its price, in US dollars for 1 million tokens: omega models edit mine-9 --provider moonshot --input-price <usd> --output-price <usd>",
    );
    const local = check("llama3.2", "ollama");
    expect(local.ok === false && local.message).toContain(
      "--provider ollama --input-price 0 --output-price 0",
    );
  });
});
