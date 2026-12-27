// The limits that ship with Omega (models-dev-limits.ts): which model gets which numbers, and that they stay the weakest
// claim. A model newer than the hand-written catalog declared nothing, so a hard spend budget sent `max_tokens` 1,024 with
// every call and cut each longer answer.
import { describe, expect, it } from "vitest";
import { modelContextWindow } from "../model-context-window.js";
import { markChosenOutputAllowance } from "../default-output-allowance.js";
import { createMetacognitionFromProvider } from "../metacognition-port.js";
import { createProviderFromModel, ProviderRegistry } from "../models.js";
import { PidBudgetController } from "../pid-budget-controller.js";
import { OmegaRuntime, type OmegaRuntimeRunOptions } from "../runtime.js";
import {
  createRunCappedModelProvider,
  createSpendBudgetedModelProvider,
  createSpendBudgetLedger,
  generateModelWithFailureProvenance,
  type OmegaSpendBudgetPolicy,
  withDefaultModelOutputAllowance,
} from "../spend-budget.js";
import { generateViaStream } from "../streaming.js";
import type { ModelProvider, ModelRequest } from "../types.js";
import { createVertexGeminiStreamingProvider } from "../vertex-gemini-stream.js";
import { ContextOverflowGuard } from "../context-overflow-guard.js";
import { MODELS_DEV_LIMITS } from "./models-dev-limits.js";
import { routeModelLimits, withShippedModelLimits } from "./route-limits.js";

const env = {
  OMEGA_MODEL_RETRY: "off",
  AWS_REGION: "us-east-1",
  AWS_ACCESS_KEY_ID: "k",
  AWS_SECRET_ACCESS_KEY: "k",
};
const build = (spec: string): ModelProvider => createProviderFromModel(spec, { apiKey: "k", env });
const request: ModelRequest = {
  agent: { id: "a", name: "A", instructions: "Answer.", model: "m", tools: [] },
  messages: [{ role: "user", content: "Write the file." }],
  tools: [],
  modalities: ["text"],
};
async function reserved(
  provider: ModelProvider,
  policy: Partial<OmegaSpendBudgetPolicy> = {},
  more: Partial<ModelRequest> = {},
): Promise<number> {
  return (
    await createSpendBudgetLedger({ policy: { maxRunTokens: 200_000, ...policy } }).reserve(
      provider,
      { ...request, ...more },
    )
  ).maxOutputTokens;
}
const [firstOpenAi] = MODELS_DEV_LIMITS.openai!.trim()
  .split("\n")
  .filter((row) => row.startsWith("gpt-5.6 "));

describe("the token limits that ship with Omega", () => {
  it("knows a model newer than the hand-written catalog, on its own vendor, through OpenRouter and under an alias", () => {
    expect(firstOpenAi).toBe("gpt-5.6 1050000 922000 128000");
    const limits = {
      outputTokens: { value: 128_000, source: "inferred" },
    };
    expect(routeModelLimits({ providerId: "openai", modelId: "gpt-5.6" })).toEqual(limits);
    expect(
      routeModelLimits({ providerId: "openrouter", modelId: "anthropic/claude-opus-5.6:nitro" }),
    ).toEqual(limits);
    expect(
      routeModelLimits({ providerId: "moonshot", modelId: "kimi-k3" })?.outputTokens?.source,
    ).toBe("inferred");
    expect(routeModelLimits({ providerId: "moonshotai", modelId: "kimi-k3" })).toEqual(
      routeModelLimits({ providerId: "moonshot", modelId: "kimi-k3" }),
    );
  });

  it("fills only what is open: a declared number stays, and an unknown model stays unknown", () => {
    const declared = { outputTokens: { value: 500, source: "user" } } as const;
    expect(withShippedModelLimits(declared, "openai", "gpt-5.6")).toEqual(declared);
    expect(withShippedModelLimits(declared, "groq", "openai/gpt-oss-120b")).toEqual({
      contextTokens: { value: 131_072, source: "inferred" },
      ...declared,
    });
    const window = { contextTokens: { value: 32_768, source: "provider" } } as const;
    expect(withShippedModelLimits(window, "openai", "gpt-5.6")).toEqual({
      ...window,
      outputTokens: { value: 128_000, source: "inferred" },
    });
    const both = { ...window, ...declared };
    expect(withShippedModelLimits(both, "openai", "gpt-5.6")).toBe(both);
    expect(
      routeModelLimits({ providerId: "openai", modelId: "never-heard-of-it" }),
    ).toBeUndefined();
    expect(
      routeModelLimits({ providerId: "never-heard-of-it", modelId: "gpt-5.6" }),
    ).toBeUndefined();
    expect(routeModelLimits({ providerId: "constructor", modelId: "x" })).toBeUndefined();
  });

  it("leaves a model the catalog declares as it was", () => {
    expect(
      routeModelLimits({ providerId: "google", modelId: "gemini-3.5-flash" })?.outputTokens,
    ).toEqual({ value: 65_536, source: "builtin" });
  });

  for (const spec of [
    "openai:gpt-5.6",
    "openrouter:anthropic/claude-opus-5.6",
    "google:gemini-3.8-flash",
    "groq:openai/gpt-oss-120b",
    "bedrock:amazon.nova-pro-v1:0",
  ]) {
    it(`${spec} gets 8,192 output tokens under a spend budget, where it got 1,024`, async () => {
      expect(await reserved(build(spec))).toBe(8_192);
    });
  }

  it("the Vertex provider built by hand gets 8,192 too", async () => {
    const provider = createVertexGeminiStreamingProvider({
      project: "p",
      location: "global",
      model: "gemini-3.8-flash",
      tokenSource: async () => "t",
    });
    expect(provider.limits?.outputTokens?.source).toBe("inferred");
    expect(await reserved(provider)).toBe(8_192);
  });

  it("keeps a number the person or the program set", async () => {
    const provider = build("openai:gpt-5.6");
    expect(await reserved(provider, { reserveOutputTokens: 700 })).toBe(700);
    expect(await reserved(provider, {}, { maxOutputTokens: 20_000 })).toBe(20_000);
  });

  it("sends a number set for the run as it is, however long the question is", async () => {
    // A window of 16,384 that is the output limit too. Every such call got 1,024 before Omega shipped limits.
    const provider = build("openrouter:microsoft/phi-4");
    const messages = [{ role: "user" as const, content: "word ".repeat(8_000) }];
    const chosen = (set: number) =>
      withDefaultModelOutputAllowance(markChosenOutputAllowance({ ...request, messages }), set);
    for (const set of [600, 5_000, 8_000]) {
      expect(await reserved(provider, {}, chosen(set))).toBe(set);
      expect(await reserved(provider, {}, { messages, maxOutputTokens: set })).toBe(set);
      expect(await reserved(provider, { reserveOutputTokens: set }, { messages })).toBe(set);
    }
    // A default of Omega's own is nobody's number: it gets the quarter of the window, like a call without one.
    const ownDefault = withDefaultModelOutputAllowance({ ...request, messages }, 8_000);
    expect(await reserved(provider, {}, ownDefault)).toBe(4_096);
  });

  describe("calls that share one budget", () => {
    /** How many calls a budget admits next to each other, none of them settled yet. */
    async function sideBySide(spec: string, policy: OmegaSpendBudgetPolicy): Promise<number> {
      const provider = build(spec);
      const ledger = createSpendBudgetLedger({ policy });
      for (let calls = 0; ; calls += 1) {
        try {
          await ledger.reserve(provider, request);
        } catch {
          return calls;
        }
      }
    }

    // What fits when each call holds 1,024 tokens of output, as it did before Omega shipped limits.
    const before = { reserveOutputTokens: 1_024 };
    for (const [spec, budget] of [
      ["openai:gpt-5.6", { maxRunTokens: 20_000 }],
      ["openai:gpt-5.6", { maxRunTokens: 200_000 }],
      ["openrouter:anthropic/claude-opus-5.6", { maxRunUsd: 1 }],
      ["openai:gpt-4o-mini", { maxRunTokens: 50_000 }],
      ["openrouter:anthropic/claude-opus-5.6", { maxRunTokens: 100_000 }],
    ] as const) {
      it(`${spec} with ${JSON.stringify(budget)}: what fitted side by side in fifteen sixteenths of it still fits`, async () => {
        const smaller = Object.fromEntries(
          Object.entries(budget).map(([limit, value]) => [limit, (value * 15) / 16]),
        );
        const fitted = await sideBySide(spec, { ...smaller, ...before });
        expect(fitted).toBeGreaterThanOrEqual(10);
        expect(await sideBySide(spec, budget)).toBeGreaterThanOrEqual(fitted);
      });
    }

    /** A model that answers `text`, and the output cap of every request it got. */
    function answering(text: string) {
      const seen = { caps: [] as number[], peak: 0 };
      let open = 0;
      const provider = createProviderFromModel("openai:gpt-5.6", {
        apiKey: "k",
        env,
        fetch: (async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as {
            max_output_tokens: number;
            stream?: boolean;
          };
          seen.caps.push(body.max_output_tokens);
          seen.peak = Math.max(seen.peak, (open += 1));
          await new Promise((resolve) => setTimeout(resolve, 20));
          open -= 1;
          const response = {
            id: "r",
            object: "response",
            status: "completed",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text, annotations: [] }],
              },
            ],
            usage: { input_tokens: 20, output_tokens: 300, total_tokens: 320 },
          };
          if (body.stream !== true) return Response.json(response);
          const events = [
            { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
            { type: "response.completed", response },
          ];
          return new Response(
            events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
            { headers: { "content-type": "text/event-stream" } },
          );
        }) as typeof fetch,
      });
      return { provider, seen };
    }

    it("answers 16 calls at once, each with at least the 1,024 tokens it had, and one alone with 8,192", async () => {
      const { provider, seen } = answering("ok");
      const caps = seen.caps;
      const one = createSpendBudgetedModelProvider(
        provider,
        createSpendBudgetLedger({ policy: { maxRunTokens: 200_000 } }),
      );
      await one.generate(request);
      expect(caps.splice(0)).toEqual([8_192]);

      const ledger = createSpendBudgetLedger({ policy: { maxRunTokens: 24_000 } });
      const shared = createSpendBudgetedModelProvider(provider, ledger);
      const answers = await Promise.all(Array.from({ length: 16 }, () => shared.generate(request)));
      expect([answers.length, seen.peak]).toEqual([16, 16]);
      expect(Math.min(...caps)).toBe(1_024);
      // The longer part is given back once the calls are answered.
      caps.length = 0;
      await shared.generate(request);
      expect(caps).toEqual([1_024 + 24_000 / 16]);
    });

    it("answers 16 confidence checks at once, whose number is Omega's own default", async () => {
      const { provider, seen } = answering('{"confidence":0.8,"rationale":"checked"}');
      const ledger = createSpendBudgetLedger({ policy: { maxRunTokens: 100_000 } });
      const shared = createSpendBudgetedModelProvider(provider, ledger);
      const checks = createMetacognitionFromProvider(shared, {
        ...request.agent,
        model: shared.id,
      });
      const answers = await Promise.all(
        Array.from({ length: 16 }, () =>
          checks.assessConfidence("Write the file.", { admitted: [], lastAction: "wrote it" }),
        ),
      );
      expect(answers.map(({ confidence }) => confidence)).toEqual(Array(16).fill(0.8));
      expect(seen.caps.sort((a, b) => b - a)).toEqual([1_024 + 6_250, ...Array(15).fill(1_024)]);
    });

    /** The output caps of `runs` runs at once that share one budget of 100,000 tokens. */
    async function runsAtOnce(
      runs: number,
      options: () => OmegaRuntimeRunOptions,
      spendBudget?: OmegaSpendBudgetPolicy,
    ): Promise<number[]> {
      const { provider, seen } = answering("Done.");
      const ledger = createSpendBudgetLedger({ policy: { maxRunTokens: 100_000 } });
      const shared = createSpendBudgetedModelProvider(provider, ledger);
      const runtime = new OmegaRuntime({
        providers: new ProviderRegistry().register(shared),
        streaming: "off",
        ...(spendBudget === undefined ? {} : { spendBudget }),
      });
      const agent = { ...request.agent, model: shared.id, sandbox: { mode: "none" as const } };
      await Promise.all(
        Array.from({ length: runs }, () => runtime.run(agent, { input: "Go." }, options())),
      );
      return seen.caps.sort((a, b) => b - a);
    }

    it("answers 16 runs at once whose cap is the budget controller's built-in one", async () => {
      const caps = await runsAtOnce(16, () => ({ pidBudgetController: new PidBudgetController() }));
      expect(caps).toEqual([1_024 + 6_250, ...Array(15).fill(1_024)]);
    });

    // Each of the three ways a ledger sends a call.
    for (const [how, send] of [
      ["an answer", (provider: ModelProvider) => provider.generate(request)],
      ["a stream", (provider: ModelProvider) => generateViaStream(provider, request)],
      [
        "a memory selection",
        (provider: ModelProvider) => generateModelWithFailureProvenance(provider, request),
      ],
    ] as const) {
      it(`counts a call that passes two budgets like one that passes one: ${how}`, async () => {
        const { provider, seen } = answering("ok");
        const ledger = createSpendBudgetLedger({ policy: { maxRunTokens: 100_000 } });
        const shared = createSpendBudgetedModelProvider(provider, ledger);
        const own = () => createSpendBudgetLedger({ policy: { maxRunTokens: 90_000 } });
        await Promise.all(
          Array.from({ length: 16 }, () => send(createRunCappedModelProvider(shared, own()))),
        );
        expect(seen.caps.sort((a, b) => b - a)).toEqual([
          1_024 + 5_625,
          1_024 + 625,
          ...Array(14).fill(1_024),
        ]);
      });
    }

    it("answers 16 runs at once that have a budget of their own besides the shared one", async () => {
      const own = { maxRunTokens: 90_000 };
      const caps = await runsAtOnce(16, () => ({}), own);
      expect(caps).toEqual([1_024 + 5_625, 1_024 + 625, ...Array(14).fill(1_024)]);
      expect(
        await runsAtOnce(4, () => ({ modelSettings: { maxOutputTokens: 8_000 } }), own),
      ).toEqual(Array(4).fill(8_000));
      // A reserve chosen for one of the two budgets is a chosen number for the other.
      expect(await runsAtOnce(4, () => ({}), { ...own, reserveOutputTokens: 3_000 })).toEqual(
        Array(4).fill(3_000),
      );
    });

    it("sends a number that was set for the run as it is, to each of four runs at once", async () => {
      expect(await runsAtOnce(4, () => ({ modelSettings: { maxOutputTokens: 8_000 } }))).toEqual(
        Array(4).fill(8_000),
      );
      const pidBudgetController = () => new PidBudgetController({ baseMaxOutputTokens: 8_000 });
      expect(await runsAtOnce(4, () => ({ pidBudgetController: pidBudgetController() }))).toEqual(
        Array(4).fill(8_000),
      );
    });

    it("keeps the longer part as large as it is beside calls that ask for less than 1,024", async () => {
      const provider = build("openai:gpt-5.6");
      const ledger = createSpendBudgetLedger({ policy: { maxRunTokens: 48_000 } });
      for (let call = 0; call < 8; call += 1)
        await ledger.reserve(provider, withDefaultModelOutputAllowance(request, 24));
      expect((await ledger.reserve(provider, request)).maxOutputTokens).toBe(1_024 + 3_000);
    });

    it("gives a free model its whole allowance under a budget of 0 USD", async () => {
      const provider = Object.create(build("openai:gpt-5.6"), {
        billing: { value: "free" },
      }) as ModelProvider;
      const ledger = createSpendBudgetLedger({ policy: { maxRunUsd: 0 } });
      expect((await ledger.reserve(provider, request)).maxOutputTokens).toBe(8_192);
    });

    it("does not lose the longer part call after call when the provider reports no usage", async () => {
      const provider = build("openai:gpt-5.6");
      const ledger = createSpendBudgetLedger({ policy: { maxRunTokens: 20_000 } });
      let calls = 0;
      let charged = 0;
      for (; calls < 12; calls += 1) {
        const reservation = await ledger.reserve(provider, request);
        await ledger.settle(reservation, calls % 2 === 0 ? "completed" : "outcome_unknown");
        charged += Math.max(0, reservation.maxOutputTokens - 1_024);
      }
      expect([calls, charged]).toEqual([12, 20_000 / 16]);
    });

    for (const [how, outcome, usage] of [
      ["its connection dropped or somebody stopped it", "failed", undefined],
      ["nobody knows how it ended", "outcome_unknown", undefined],
      ["its provider reported no usage", "completed", undefined],
    ] as const) {
      it(`leaves the longer part of a call used up when ${how}`, async () => {
        const provider = build("openai:gpt-5.6");
        const ledger = createSpendBudgetLedger({ policy: { maxRunTokens: 20_000 } });
        const first = await ledger.reserve(provider, request);
        expect(first.maxOutputTokens).toBe(1_024 + 1_250);
        await ledger.settle(first, outcome, usage);
        expect(ledger.snapshot().outputTokens).toBe(1_024 + 1_250);
        expect((await ledger.reserve(provider, request)).maxOutputTokens).toBe(1_024);
      });
    }

    it("takes a number that was put on a call between two budgets for a chosen one", async () => {
      let sent: ModelRequest | undefined;
      const provider = build("openai:gpt-5.6");
      const between = Object.create(provider, {
        generate: {
          value: async (wire: ModelRequest) => {
            sent = wire;
            return { content: "ok", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
          },
        },
      }) as ModelProvider;
      const own = createSpendBudgetLedger({ policy: { maxRunTokens: 90_000 } });
      await createSpendBudgetedModelProvider(between, own).generate(request);
      const shared = () => createSpendBudgetLedger({ policy: { maxRunTokens: 24_000 } });
      // As the first budget sent it, its cap is still nobody's choice. Another number is somebody's.
      expect((await shared().reserve(provider, sent!)).maxOutputTokens).toBe(1_024 + 1_500);
      expect(
        (await shared().reserve(provider, { ...sent!, maxOutputTokens: 3_000 })).maxOutputTokens,
      ).toBe(3_000);
    });

    // Google's OpenAI-compatible endpoint counts the thinking of a model only in the total.
    for (const [name, usage] of [
      ["thinking only in the total", { inputTokens: 40, outputTokens: 900, totalTokens: 1_500 }],
      ["cut while it was thinking", { inputTokens: 40, outputTokens: 12, totalTokens: 8_232 }],
      ["no input count", { outputTokens: 900, totalTokens: 1_500 }],
      ["a total alone", { totalTokens: 1_500 }],
    ] as const) {
      for (const policy of [{ maxRunTokens: 200_000 }, { maxRunUsd: 2 }]) {
        it(`gives the longer part back when the usage report is not exact: ${name}, ${JSON.stringify(policy)}`, async () => {
          const provider = build("google:gemini-3.8-flash");
          const ledger = createSpendBudgetLedger({
            policy: {
              ...policy,
              priceTable: { [provider.id]: { inputPerMillionUsd: 1, outputPerMillionUsd: 10 } },
            },
          });
          const caps: number[] = [];
          for (let call = 0; call < 6; call += 1) {
            const reservation = await ledger.reserve(provider, request);
            caps.push(reservation.maxOutputTokens);
            await ledger.settle(reservation, "completed", usage);
          }
          expect(caps).toEqual(Array.from({ length: 6 }, () => 8_192));
          expect(ledger.snapshot().totalTokens).toBe(6 * usage.totalTokens);
        });
      }
    }

    it("gives the longer part back when the reservation could not be written down or nothing was sent", async () => {
      const provider = build("openai:gpt-5.6");
      let broken = true;
      const ledger = createSpendBudgetLedger({
        policy: { maxRunTokens: 200_000 },
        onReserve: () => {
          if (broken) throw new Error("disk full");
        },
      });
      for (let i = 0; i < 4; i += 1)
        await expect(ledger.reserve(provider, request)).rejects.toThrow("disk full");
      broken = false;
      for (let i = 0; i < 4; i += 1)
        await ledger.settle(await ledger.reserve(provider, request), "not_dispatched");
      expect((await ledger.reserve(provider, request)).maxOutputTokens).toBe(8_192);
    });
  });

  it("may lower the window a conversation is sized for, never raise it", () => {
    // Left out, not only ignored: a project whose own `@omega/core` is 1.9.0 reads every declared window.
    expect(build("openai:gpt-5.6").limits).toEqual({
      outputTokens: { value: 128_000, source: "inferred" },
    });
    expect(modelContextWindow(build("openai:gpt-5.6")).tokens).toBe(272_000); // the list says 1,050,000
    expect(modelContextWindow(build("anthropic:claude-opus-5-6")).tokens).toBe(200_000);
    expect(modelContextWindow(build("groq:openai/gpt-oss-120b"))).toMatchObject({
      tokens: 131_072,
      source: "route",
    });
  });

  it("trims no request before the provider has refused one", () => {
    const messages = [
      { role: "user" as const, content: "Go." },
      ...Array.from({ length: 6 }, (_, i) => [
        {
          role: "assistant" as const,
          content: "",
          toolCalls: [{ id: `c${i}`, name: "read", arguments: {} }],
        },
        {
          role: "tool" as const,
          toolCallId: `c${i}`,
          name: "read",
          content: "lorem ipsum ".repeat(12_000),
        },
      ]).flat(),
    ];
    const fit = (source: "inferred" | "catalog") =>
      new ContextOverflowGuard().fit({
        providerId: "p",
        limits: { contextTokens: { value: 100_000, source } },
        messages,
        tools: [],
        run: { transcript: messages, start: 0 },
      });
    expect(fit("inferred").trim).toBeUndefined();
    expect(fit("catalog").trim).toBeDefined();
  });
});
