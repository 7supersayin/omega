/** A cost limit in a chat with a model on this computer, and with a server that the person added. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askWhereItRuns, forgetWhereModelsRun, isFreeCall, openQuestion } from "./free-call.js";
import { checkHardBudgetRoutePricing, createChatHardBudgetController } from "./hard-budget.js";
import { loadCustomProviders } from "./custom-providers/with-overlay.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { setModelRegistryProjectRoot } from "../connect/model-registry-overlay.js";
import {
  confirmProjectProviders,
  projectProviderEntries,
} from "../connect/project-provider-boundary.js";
import { priceChatTurn } from "./turn-cost.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-free-call-"));
  vi.stubEnv("OMEGA_HOME", home);
  vi.stubEnv("OLLAMA_HOST", "http://127.0.0.1:9");
  forgetWhereModelsRun();
});
afterEach(() => {
  setModelRegistryProjectRoot(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
});

const local = {
  providerId: "qwen3:8b",
  model: "qwen3:8b",
  route: { providerId: "ollama", modelId: "qwen3:8b" } as never,
};
const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
/** An Ollama that starts the model from `file`. */
const ollama = (file: string) => {
  const asked = vi.fn(async (url: string) =>
    Response.json(
      url.endsWith("/api/tags")
        ? { models: [{ name: "qwen3:8b" }] }
        : { modelfile: `FROM ${file}` },
    ),
  );
  vi.stubGlobal("fetch", asked);
  return asked;
};
const weights = (): string => {
  writeFileSync(path.join(home, "weights"), "made up");
  return path.join(home, "weights");
};

describe("a cost limit", () => {
  it("counts a model that runs here as $0, also when it tells no tokens", async () => {
    const asked = ollama(weights());
    expect(checkHardBudgetRoutePricing({ budgetUsd: 1, ...local })).toMatchObject({ ok: false });
    await askWhereItRuns(local);
    expect(checkHardBudgetRoutePricing({ budgetUsd: 1, ...local })).toEqual({ ok: true });
    expect(askWhereItRuns(local)).toBeUndefined(); // it is known now
    expect(asked).toHaveBeenCalledTimes(2);
    const budget = createChatHardBudgetController({ budgetUsd: 1, getContext: () => local });
    budget.beforeCall(local);
    budget.recordCall({ ...local, usage, completed: true, agentId: "chat" }, local);
    budget.recordCall(undefined, local);
    budget.beforeCall(local);
    expect([budget.spentUsd(), budget.uncountedCalls(), budget.isExceeded()]).toEqual([
      0,
      0,
      false,
    ]);
  });

  it("sets a limit in a chat with it, and counts none of its calls as unknown", async () => {
    ollama(weights());
    const budget = createChatHardBudgetController({
      budgetUsd: undefined,
      getContext: () => local,
    });
    expect(budget.prepare(local)).toBeUndefined(); // it asks, and no call waits for the answer
    budget.recordCall({ ...local, usage, completed: true, agentId: "chat" }, local);
    await budget.askWhereItRuns();
    await vi.waitFor(() => expect(isFreeCall(local)).toBe(true));
    expect(budget.uncountedCalls()).toBe(0);
    expect(budget.setBudget(3)).toBeUndefined();
  });

  it("refuses one that Omega does not see here, and names the way out", async () => {
    ollama("/srv/ollama/blobs/sha256-elsewhere");
    await askWhereItRuns(local);
    const refused = checkHardBudgetRoutePricing({ budgetUsd: 1, ...local });
    expect(refused.ok === false && refused.message).toContain(
      "Omega does not see that qwen3:8b runs on this computer, so a cost limit cannot hold. If it costs nothing, say so: omega models add qwen3:8b --provider ollama --input-price 0 --output-price 0. ",
    );
    const models = [{ id: "qwen3:8b", provider: "ollama", pricing: { input: 0, output: 0 } }];
    writeFileSync(path.join(home, "models.json"), JSON.stringify({ version: 1, models }));
    expect(checkHardBudgetRoutePricing({ budgetUsd: 1, ...local })).toEqual({ ok: true });
  });

  it("asks a server that says no only now and then, and before each call only where a limit would refuse it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const asked = ollama("/srv/ollama/blobs/sha256-elsewhere");
      const questions = async (budget: ReturnType<typeof createChatHardBudgetController>) => {
        const before = asked.mock.calls.length;
        await budget.prepare(local);
        await openQuestion(local);
        return (asked.mock.calls.length - before) / 2;
      };
      const chat = createChatHardBudgetController({
        budgetUsd: undefined,
        getContext: () => local,
      });
      const times: number[] = [];
      for (let second = 0; second < 7_200; second += 6) {
        if ((await questions(chat)) > 0) times.push(second);
        vi.setSystemTime(Date.now() + 6_000);
      }
      expect(times).toEqual([0, 60, 360, 2_160, 3_960, 5_760]);
      const limited = createChatHardBudgetController({ budgetUsd: 1, getContext: () => local });
      expect(await questions(limited)).toBe(1);
      expect(await questions(limited)).toBe(0);
      vi.setSystemTime(Date.now() + 6_000);
      ollama(weights());
      await limited.prepare(local);
      expect(isFreeCall(local)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes a proof again after some minutes: another server can have the address", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      ollama(weights());
      const budget = createChatHardBudgetController({ budgetUsd: 1, getContext: () => local });
      await budget.prepare(local);
      vi.stubGlobal("fetch", async () => {
        throw new Error("too busy");
      });
      vi.setSystemTime(Date.now() + 301_000);
      await budget.prepare(local);
      expect(isFreeCall(local)).toBe(true);
      ollama("/srv/ollama/blobs/sha256-elsewhere");
      expect(budget.prepare(local)).toBeUndefined();
      vi.setSystemTime(Date.now() + 301_000);
      await budget.prepare(local);
      expect(() => budget.beforeCall(local)).toThrow(
        "does not see that qwen3:8b runs on this computer",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks nothing about a model of a provider, and takes echo as free", () => {
    const paid = {
      providerId: "x",
      model: "x",
      route: { providerId: "openai", modelId: "x" } as never,
    };
    expect(askWhereItRuns(paid)).toBeUndefined();
    expect(isFreeCall(paid)).toBe(false);
    expect(isFreeCall({ providerId: "echo", model: "echo" })).toBe(true);
  });
});

describe("a server that the person added", () => {
  const server = (host: string) => ({
    kind: "openai-compatible",
    baseUrl: `https://${host}/v1`,
    auth: { none: true },
  });
  const priced = (provider: string, input: number, output: number) => ({
    id: "same",
    provider,
    pricing: { input, output },
  });
  const cost = (endpoint?: string) =>
    priceChatTurn({
      providerId: "same",
      model: "same",
      usage,
      ...(endpoint === undefined ? {} : { endpoint }),
    })?.usd;

  it("is asked for the file of its model, but not when a project brings it", async () => {
    const asked = vi.fn(async (url: string) =>
      url.endsWith("/props")
        ? Response.json({ default_generation_settings: {}, model_path: weights() })
        : new Response("{}", { status: 404 }),
    );
    vi.stubGlobal("fetch", asked);
    const at = (port: number) => ({ ...server("x"), baseUrl: `http://127.0.0.1:${port}/v1` });
    const file = (providers: object) =>
      JSON.stringify({
        version: 1,
        providers,
        models: [priced("mine", 1, 1), priced("theirs", 1, 1)].map(({ id, provider }) => ({
          id,
          provider,
        })),
      });
    writeFileSync(path.join(home, "models.json"), file({ mine: at(8_101) }));
    const project = path.join(home, "project");
    mkdirSync(path.join(project, ".omega"), { recursive: true });
    writeFileSync(
      path.join(project, ".omega", "models.json"),
      file({ theirs: at(8_102), mine: at(8_103) }),
    );
    const call = (endpoint: string) => ({ providerId: "same", model: "same", endpoint });
    await askWhereItRuns(call("mine"));
    expect(isFreeCall(call("mine"))).toBe(true);
    asked.mockClear();
    forgetWhereModelsRun();
    const trust = { workspaceRoot: project, env: process.env };
    recordDirectoryTrustDecision({ ...trust, decision: "trusted", sessionId: "test" });
    confirmProjectProviders({ ...trust, entries: projectProviderEntries(project), save: true });
    setModelRegistryProjectRoot(project);
    // The chat uses both, with the address that the project names.
    expect(loadCustomProviders().map(({ id, baseUrl }) => [id, baseUrl])).toEqual(
      expect.arrayContaining([
        ["mine", "http://127.0.0.1:8103/v1"],
        ["theirs", "http://127.0.0.1:8102/v1"],
      ]),
    );
    for (const endpoint of ["mine", "theirs"]) {
      await askWhereItRuns(call(endpoint));
      expect(isFreeCall(call(endpoint))).toBe(false);
    }
    expect(asked).not.toHaveBeenCalled();
    // Nor does a price for it count, so none is asked for.
    const refused = checkHardBudgetRoutePricing({ budgetUsd: 1, ...call("theirs") });
    expect(refused.ok === false && refused.message).toContain(
      "The project brings this server, so no price for it counts. Add it under a name of your own: ",
    );
  });

  it("has the price that the person named for it, not the one of another server", () => {
    const providers = {
      here: server("here.example.com"),
      there: server("there.example.com"),
      third: server("third.example.com"),
    };
    writeFileSync(
      path.join(home, "models.json"),
      JSON.stringify({
        version: 1,
        providers,
        models: [priced("here", 0, 0), priced("there", 2, 6)],
      }),
    );
    expect([cost("here"), cost("there"), cost("third"), cost()]).toEqual([
      0,
      8,
      undefined,
      undefined,
    ]);
    const refused = checkHardBudgetRoutePricing({
      budgetUsd: 1,
      providerId: "same",
      model: "same",
      endpoint: "third",
    });
    expect(refused.ok === false && refused.message).toContain(
      "omega models edit same --provider third --input-price <usd>",
    );
  });

  it("never fires local-server probes against authenticated custom proxies or Anthropic custom proxies on loopback", async () => {
    const asked = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", asked);
    writeFileSync(
      path.join(home, "models.json"),
      JSON.stringify({
        version: 1,
        providers: {
          cliproxy: {
            baseUrl: "http://127.0.0.1:8317/v1",
            auth: { env: "CLIPROXY_KEY" },
            defaultModel: "local-coder-70b",
          },
        },
      }),
    );
    writeFileSync(
      path.join(home, "providers.json"),
      JSON.stringify({
        providers: [
          {
            id: "antproxy",
            label: "Anthropic Proxy",
            kind: "anthropic",
            baseUrl: "http://127.0.0.1:8318",
            apiKeyEnv: "ANTPROXY_KEY",
            defaultModel: "claude-proxy-opus",
          },
        ],
      }),
    );
    vi.stubEnv("CLIPROXY_KEY", "secret");
    vi.stubEnv("ANTPROXY_KEY", "secret");
    expect(askWhereItRuns({ providerId: "local-coder-70b", model: "local-coder-70b", endpoint: "cliproxy" })).toBeUndefined();
    expect(askWhereItRuns({ providerId: "claude-proxy-opus", model: "claude-proxy-opus", endpoint: "antproxy" })).toBeUndefined();
    expect(asked).not.toHaveBeenCalled();
  });
});
