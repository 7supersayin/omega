// A model with a shipped limit may refuse a call for the longer answer it asks for: question and answer together pass the
// window, or the asked answer passes the credit, the tokens a minute or the server's own output limit. Such a call was sent
// with 1,024 output tokens before Omega shipped limits, and answered. So the spend ledger asks it again with 1,024.
import { describe, expect, it } from "vitest";
import { markChosenOutputAllowance } from "./default-output-allowance.js";
import { createProviderFromModel, ProviderRegistry } from "./models.js";
import { PidBudgetController } from "./pid-budget-controller.js";
import { OmegaRuntime, type OmegaRuntimeRunOptions } from "./runtime.js";
import {
  createRunCappedModelProvider,
  createSpendBudgetedModelProvider,
  createSpendBudgetLedger,
  generateModelWithFailureProvenance,
  type OmegaSpendBudgetLedger,
  type OmegaSpendBudgetPolicy,
  withDefaultModelOutputAllowance,
} from "./spend-budget.js";
import { generateViaStream } from "./streaming.js";
import { defineTool, ToolRegistry } from "./tools.js";
import type { ModelProvider, ModelRequest } from "./types.js";

/** Refusals as servers word them: with the window, and with an error code alone. */
const stated = (window: number, asked: number) =>
  `This endpoint's maximum context length is ${window} tokens. However, you requested about ${asked} tokens. Please reduce the length of either one.`;
const unstated = () => "context_length_exceeded: Please shorten the messages or the completion.";

type Refuse = (
  prompt: number,
  asked: number,
) => { status: number; message: string; [field: string]: unknown } | undefined;

/**
 * A model server whose window is `window`, where a token is `bytes` bytes of the question. Longer calls get a 400, unless
 * `refuse` says which calls are refused, and how.
 */
function server(
  window: number,
  options: {
    bytes?: number;
    files?: number;
    say?: typeof stated;
    headers?: Record<string, string>;
    refuse?: Refuse;
  } = {},
) {
  const { bytes = 4, files = 0, say = stated, headers = {} } = options;
  const refuse: Refuse =
    options.refuse ??
    ((prompt, asked) =>
      prompt + asked > window ? { status: 400, message: say(window, prompt + asked) } : undefined);
  const seen = { caps: [] as number[], refused: 0, question: "" };
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.body === undefined)
      return Response.json({
        data: [
          { id: "openrouter/microsoft/phi-4" },
          { id: "openrouter/anthropic/claude-opus-5.6" },
        ],
      });
    const body = JSON.parse(String(init.body)) as {
      max_tokens: number;
      max_completion_tokens?: number;
      stream?: boolean;
      messages: unknown;
    };
    seen.question = JSON.stringify(body.messages);
    const prompt = Math.ceil(Buffer.byteLength(seen.question) / bytes);
    const asked = body.max_completion_tokens ?? body.max_tokens;
    seen.caps.push(asked);
    const refusal = refuse(prompt, asked);
    if (refusal !== undefined) {
      seen.refused += 1;
      const { status, ...error } = refusal;
      return Response.json({ error }, { status, headers });
    }
    const read = seen.caps.length - seen.refused - 1;
    const tool_calls = [
      {
        index: 0,
        id: `c${read}`,
        type: "function",
        function: { name: "read_file", arguments: "{}" },
      },
    ];
    const message = {
      role: "assistant",
      ...(read < files ? { content: null, tool_calls } : { content: "Seven." }),
    };
    const finish_reason = read < files ? "tool_calls" : "stop";
    const usage = { prompt_tokens: prompt, completion_tokens: 10, total_tokens: prompt + 10 };
    if (body.stream !== true)
      return Response.json(
        { id: "c", choices: [{ index: 0, message, finish_reason }], usage },
        { headers },
      );
    const chunks = [
      { choices: [{ index: 0, delta: message }] },
      { choices: [{ index: 0, delta: {}, finish_reason }], usage },
    ];
    return new Response(
      `${chunks.map((chunk) => `data: ${JSON.stringify({ id: "c", ...chunk })}\n\n`).join("")}data: [DONE]\n\n`,
      {
        headers: { ...headers, "content-type": "text/event-stream" },
      },
    );
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

const PHI = { spec: "openrouter:microsoft/phi-4", window: 16_384 };
const build = (fetch: typeof globalThis.fetch, spec = PHI.spec): ModelProvider =>
  createProviderFromModel(spec, { apiKey: "k", env: {}, retry: false, fetch });
/** Prose of about `tokens` tokens at four bytes a token. */
const prose = (tokens: number) => "word ".repeat(Math.round((tokens * 4) / 5));

/** One run under a budget, through the runtime. */
async function run(
  provider: ModelProvider,
  input: string,
  options: OmegaRuntimeRunOptions = {},
  setup: {
    streaming?: "off" | "auto";
    files?: string[];
    spendBudget?: OmegaSpendBudgetPolicy;
  } = {},
): Promise<string> {
  const files = [...(setup.files ?? [])];
  const tools = new ToolRegistry();
  tools.register(
    defineTool({
      name: "read_file",
      description: "Read the next file.",
      inputSchema: { type: "object", properties: {} },
      execute: () => files.shift() ?? "",
    }),
  );
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(provider),
    tools,
    streaming: setup.streaming ?? "off",
    spendBudget: setup.spendBudget ?? { maxRunTokens: 5_000_000 },
  });
  const agent = {
    id: "a",
    name: "A",
    instructions: "Answer.",
    model: provider.id,
    tools: setup.files === undefined ? [] : ["read_file"],
    sandbox: { mode: "none" as const },
  };
  return (await runtime.run(agent, { input }, options)).content;
}

const request = (content: string): ModelRequest => ({
  agent: { id: "a", name: "A", instructions: "Answer.", model: "m", tools: [] },
  messages: [{ role: "user", content }],
  tools: [],
  modalities: ["text"],
});
const ledgerOf = (policy: Partial<OmegaSpendBudgetPolicy> = {}): OmegaSpendBudgetLedger =>
  createSpendBudgetLedger({ policy: { maxRunTokens: 5_000_000, ...policy } });

describe("a question that leaves no room for the longer answer of a shipped limit", () => {
  for (const streaming of ["off", "auto"] as const) {
    it(`is answered, with 1,024 as before, when no number was set (streaming ${streaming})`, async () => {
      const { fetch, seen } = server(PHI.window);
      const ledger = ledgerOf();
      const provider = createSpendBudgetedModelProvider(build(fetch), ledger);
      expect(await run(provider, prose(14_000), {}, { streaming })).toBe("Seven.");
      expect(seen.caps).toEqual([4_096, 1_024]);
      // The refused call costs nothing: what is charged is what the answered one reported.
      expect(ledger.snapshot().outputTokens).toBe(10);
      expect(ledger.snapshot().totalTokens).toBeLessThan(15_000);
      expect(ledger.reservedSnapshot().totalTokens).toBe(0);
    });

    it(`is answered when a number was set for the run and the text is dense (streaming ${streaming})`, async () => {
      const table = "417,83.2,91.6,-4.17\n".repeat(750);
      for (const options of [
        { modelSettings: { maxOutputTokens: 8_000 } },
        { pidBudgetController: new PidBudgetController({ baseMaxOutputTokens: 8_000 }) },
      ]) {
        // 15,000 bytes at 1.4 bytes a token.
        const { fetch, seen } = server(PHI.window, { bytes: 1.4 });
        expect(await run(build(fetch), table, options, { streaming })).toBe("Seven.");
        expect(seen.caps).toEqual([8_000, 1_024]);
        // At four bytes a token there is room, and the number is sent as it was set.
        const roomy = server(PHI.window);
        expect(await run(build(roomy.fetch), table, options, { streaming })).toBe("Seven.");
        expect(roomy.seen.caps).toEqual([8_000]);
      }
    });
  }

  it("keeps every file that a run has read, and is refused once in the run", async () => {
    const window = 131_072;
    const { fetch, seen } = server(window, { files: 6 });
    const files = Array.from(
      { length: 6 },
      (_, file) => `FILE${file} ${prose(file < 4 ? 31_000 : 200)}`,
    );
    expect(await run(build(fetch, "openrouter:aion-labs/aion-3.0"), "Sum up.", {}, { files })).toBe(
      "Seven.",
    );
    expect(seen.caps).toEqual([8_192, 8_192, 8_192, 8_192, 8_192, 1_024, 1_024, 1_024]);
    expect(seen.question.match(/FILE\d/g)).toHaveLength(6);
  });

  it("asks the later calls of that conversation for 1,024 at once, and only the ones that have no more room", async () => {
    const { fetch, seen } = server(PHI.window);
    const provider = createSpendBudgetedModelProvider(build(fetch), ledgerOf());
    const later = (tokens: number, set?: number): ModelRequest => {
      const long = {
        ...request("Read the files."),
        messages: [
          { role: "user" as const, content: "Read the files." },
          { role: "assistant" as const, content: prose(tokens) },
        ],
      };
      return set === undefined
        ? long
        : withDefaultModelOutputAllowance(markChosenOutputAllowance(long), set);
    };
    await provider.generate(later(14_000));
    expect(seen.caps.splice(0)).toEqual([4_096, 1_024]);
    await provider.generate(later(14_500));
    // A lower number may still have room, and a conversation that was made shorter has.
    await provider.generate(later(14_000, 2_000));
    await provider.generate(later(2_000));
    expect(seen.caps.splice(0)).toEqual([1_024, 2_000, 4_096]);
    // Another conversation on the same budgeted provider may be written with more bytes to a token.
    await provider.generate(request(prose(14_500)));
    expect(seen.caps).toEqual([4_096, 1_024]);
  });

  it("is answered when the refusal names no window, or words it in another way", async () => {
    const longer = (window: number, asked: number) =>
      `The input (${asked} tokens) is longer than the model's context length (${window} tokens).`;
    for (const say of [unstated, longer]) {
      const { fetch, seen } = server(PHI.window, { say });
      expect(await run(build(fetch), prose(14_000))).toBe("Seven.");
      expect(seen.caps).toEqual([4_096, 1_024]);
    }
  });

  it("is answered when the refusal has no status, as inside a stream", async () => {
    for (const say of [stated, unstated]) {
      const caps: (number | undefined)[] = [];
      const answering = build(server(PHI.window).fetch);
      const provider = Object.create(answering, {
        generate: {
          value: async (sent: ModelRequest) => {
            caps.push(sent.maxOutputTokens);
            if (caps.length === 1) throw new Error(say(PHI.window, 17_000));
            return answering.generate(sent);
          },
        },
      }) as ModelProvider;
      const budgeted = createSpendBudgetedModelProvider(provider, ledgerOf());
      expect((await budgeted.generate(request("Go."))).content).toBe("Seven.");
      expect(caps).toEqual([4_096, 1_024]);
    }
  });

  for (const [how, send] of [
    [
      "an answer",
      (provider: ModelProvider, content: string) => provider.generate(request(content)),
    ],
    [
      "a stream",
      (provider: ModelProvider, content: string) => generateViaStream(provider, request(content)),
    ],
  ] as const) {
    it(`is asked again by one of two budgets, and counted once by each: ${how}`, async () => {
      for (const [shared, own] of [
        [{}, {}],
        [{ reserveOutputTokens: 6_000 }, {}],
      ] as const) {
        const { fetch, seen } = server(PHI.window);
        const ledgers = [ledgerOf(shared), ledgerOf(own)];
        const both = createRunCappedModelProvider(
          createSpendBudgetedModelProvider(build(fetch), ledgers[0]!),
          ledgers[1]!,
        );
        await send(both, prose(14_000));
        expect(seen.caps).toEqual([4_096, 1_024]);
        for (const ledger of ledgers) {
          expect(ledger.snapshot().outputTokens).toBe(10);
          expect(ledger.reservedSnapshot().totalTokens).toBe(0);
        }
        // Too long for any answer: it fails after the second call, which is charged what it held, as before.
        await expect(send(both, prose(16_300))).rejects.toThrow("maximum context length");
        expect(seen.caps.slice(2)).toEqual([4_096, 1_024]);
        for (const ledger of ledgers) expect(ledger.snapshot().outputTokens).toBe(10 + 1_024);
      }
    });
  }

  it("is not asked again with a number on the call or in the budget, or a limit somebody declared", async () => {
    const question = request(prose(14_000));
    const declared = (fetch: typeof globalThis.fetch) =>
      Object.create(build(fetch), {
        limits: {
          value: {
            contextTokens: { value: PHI.window, source: "user" },
            outputTokens: { value: 8_192, source: "user" },
          },
        },
      }) as ModelProvider;
    for (const [asked, policy, make, sent] of [
      [{ ...question, maxOutputTokens: 5_000 }, {}, build, 5_000],
      [question, { reserveOutputTokens: 5_000 }, build, 5_000],
      [question, {}, declared, 4_096],
      [
        withDefaultModelOutputAllowance(markChosenOutputAllowance(question), 8_000),
        {},
        declared,
        8_000,
      ],
    ] as const) {
      const { fetch, seen } = server(PHI.window);
      const ledger = ledgerOf(policy);
      await expect(
        createSpendBudgetedModelProvider(make(fetch), ledger).generate(asked),
      ).rejects.toThrow("maximum context length");
      expect(seen.caps).toEqual([sent]);
      expect(ledger.snapshot().outputTokens).toBe(sent);
    }
  });

  it("is not asked again after a failure without a status, after remote tools ran, or once a stream has written", async () => {
    const failing = (error: Error, wrote: boolean) => {
      const caps: (number | undefined)[] = [];
      const provider = Object.create(build(server(PHI.window).fetch), {
        generate: {
          value: async (sent: ModelRequest) => {
            caps.push(sent.maxOutputTokens);
            throw error;
          },
        },
        stream: {
          value: async function* (sent: ModelRequest) {
            caps.push(sent.maxOutputTokens);
            if (wrote) yield { kind: "model.stream.delta", delta: "Sev" };
            throw error;
          },
        },
      }) as ModelProvider;
      return { caps, provider: createSpendBudgetedModelProvider(provider, ledgerOf()) };
    };
    const tooLong = new Error(stated(PHI.window, 17_000));
    const answered = failing(Object.assign(new Error(tooLong.message), { mcpCallsRan: 1 }), false);
    await expect(answered.provider.generate(request("Go."))).rejects.toThrow(
      "maximum context length",
    );
    const unpaid = failing(
      Object.assign(new Error("more credits"), { status: 402, mcpCallsRan: 1 }),
      false,
    );
    await expect(unpaid.provider.generate(request("Go."))).rejects.toThrow("more credits");
    const other = failing(new Error("400 unknown parameter"), false);
    await expect(other.provider.generate(request("Go."))).rejects.toThrow("unknown parameter");
    const begun = failing(tooLong, true);
    await expect(generateViaStream(begun.provider, request("Go."))).rejects.toThrow(
      "maximum context length",
    );
    for (const { caps } of [answered, unpaid, other, begun]) expect(caps).toEqual([4_096]);
  });

  it("does not touch a memory selection, whose cap is its own", async () => {
    const { fetch, seen } = server(PHI.window);
    const provider = createSpendBudgetedModelProvider(build(fetch), ledgerOf());
    const selection = { ...request(prose(14_000)), maxOutputTokens: 4_096 };
    await expect(generateModelWithFailureProvenance(provider, selection)).rejects.toThrow(
      "maximum context length",
    );
    expect(seen.caps).toEqual([4_096]);
  });

  // The four ways a provider refuses the asked answer itself, however short the question is.
  const asked = (status: number, most: number, message: (tokens: number) => string): Refuse => {
    return (_prompt, tokens) => (tokens > most ? { status, message: message(tokens) } : undefined);
  };
  const refusals: Record<string, [spec: string, refuse: Refuse]> = {
    "more than the credit left pays for": [
      "openrouter:anthropic/claude-opus-5.6",
      asked(
        402,
        2_500,
        (tokens) =>
          `This request requires more credits, or fewer max_tokens. You requested up to ${tokens} tokens, but can only afford 2500.`,
      ),
    ],
    "more than the tokens a minute allow": [
      "groq:openai/gpt-oss-120b",
      (prompt, tokens) =>
        prompt + tokens > 6_000
          ? {
              status: 413,
              message: `Request too large on tokens per minute (TPM): Limit 6000, Requested ${prompt + tokens}, please reduce your message size and try again.`,
            }
          : undefined,
    ],
    "more than what is left of the tokens a minute allow": [
      "groq:openai/gpt-oss-120b",
      (prompt, tokens) =>
        prompt + tokens > 5_000
          ? {
              status: 429,
              message: `Rate limit reached on tokens per minute (TPM): Limit 9000, Used 4000, Requested ${prompt + tokens}. Please try again in 20s.`,
            }
          : undefined,
    ],
    "more than the server's own output limit": [
      "openrouter:aion-labs/aion-3.0",
      asked(
        400,
        2_048,
        (tokens) =>
          `max_tokens is too large: ${tokens}. This model supports at most 2048 completion tokens.`,
      ),
    ],
    "an answer that fails the server's check of the request": [
      "openrouter:aion-labs/aion-3.0",
      asked(422, 2_048, () => "Input validation error: max_new_tokens must be at most 2048"),
    ],
    "max_completion_tokens above its limit": [
      "groq:openai/gpt-oss-120b",
      asked(400, 2_048, () => "`max_completion_tokens` must be less than or equal to `2048`"),
    ],
    "Max_Output_Tokens above its limit": [
      "openrouter:aion-labs/aion-3.0",
      asked(400, 2_048, () => "Invalid value: Max_Output_Tokens must be at most 2048."),
    ],
  };
  for (const [why, [spec, refuse]] of Object.entries(refusals))
    for (const streaming of ["off", "auto"] as const)
      it(`is answered with 1,024 when the provider refuses ${why} (streaming ${streaming})`, async () => {
        const { fetch, seen } = server(131_072, { refuse, files: 2 });
        const ledger = ledgerOf();
        const provider = createSpendBudgetedModelProvider(build(fetch, spec), ledger);
        const files = ["The first file.", "The second file."];
        expect(await run(provider, "Sum up.", {}, { streaming, files })).toBe("Seven.");
        // Refused once in the run, and only the answered calls are charged.
        expect(seen.caps).toEqual([8_192, 1_024, 1_024, 1_024]);
        expect(ledger.snapshot().outputTokens).toBe(30);
        expect(ledger.reservedSnapshot().totalTokens).toBe(0);
      });

  it("is answered with 1,024 after a 429 that counts tokens, however the provider words it", async () => {
    for (const message of [
      "Limit 6000 tokens per min reached.",
      "Limit 6000 tokens per hour reached.",
      "Limit 6000 tokens per day reached.",
      "Tokens-per-minute limit reached.",
      "TPM limit exceeded.",
      "Too much: token rate limit.",
      "TOKENS PER MINUTE exceeded.",
      "Token Rate Limit exceeded.",
    ]) {
      const { fetch, seen } = server(131_072, { refuse: asked(429, 2_048, () => message) });
      const ledger = ledgerOf();
      const provider = createSpendBudgetedModelProvider(
        build(fetch, "openrouter:aion-labs/aion-3.0"),
        ledger,
      );
      expect(await run(provider, "Sum up.")).toBe("Seven.");
      expect(seen.caps).toEqual([8_192, 1_024]);
      expect(ledger.snapshot().outputTokens).toBe(10);
    }
  });

  // Errors that come after the model has worked: it used up its output while it was thinking, or wrote what the provider
  // could not read. The provider may bill that work, so the budget counts it, and the call is not sent a second time.
  const wrote: Record<
    string,
    [status: number, error: { message: string; [field: string]: string }]
  > = {
    "an answer that did not fit": [
      400,
      {
        message:
          "Could not finish the message because max_tokens or model output limit was reached. Please try again with higher max_tokens.",
        type: "invalid_request_error",
      },
    ],
    "a limit that was reached": [400, { message: "The max_tokens limit was reached." }],
    "a limit that the model hit": [400, { message: "The model hit the max_tokens limit." }],
    "an output that ran out": [422, { message: "Generation ran out of max_tokens." }],
    "a limit that did not last": [400, { message: "max_tokens exceeded during generation" }],
    "JSON that was cut": [
      400,
      {
        message: "Failed to generate JSON: response truncated, max_completion_tokens exceeded.",
        code: "json_validate_failed",
      },
    ],
    "a message that was not finished": [
      422,
      { message: "Could not finish within max_completion_tokens." },
    ],
    "a tool call that nobody can read": [
      400,
      {
        message:
          "Failed to call a function. Please adjust your prompt. See 'failed_generation' for more details.",
        type: "invalid_request_error",
        code: "tool_use_failed",
        failed_generation:
          '<function=write>{"max_tokens": 9, "text": "maximum context length is 9 tokens',
      },
    ],
    "JSON that nobody can read": [
      400,
      { message: "Failed to generate JSON.", code: "json_validate_failed", failed_generation: "{" },
    ],
    "a refusal that gives another reason": [400, { message: "Unknown field in tools." }],
    "a check of the request that gives another reason": [422, { message: "messages.0 is wrong" }],
  };
  for (const [what, [status, error]] of Object.entries(wrote))
    for (const streaming of ["off", "auto"] as const)
      it(`counts ${what} in full and does not ask again (streaming ${streaming})`, async () => {
        const { fetch, seen } = server(131_072, {
          refuse: () => ({ status, ...error }),
        });
        const ledger = ledgerOf();
        const provider = createSpendBudgetedModelProvider(
          build(fetch, "openrouter:aion-labs/aion-3.0"),
          ledger,
        );
        await expect(run(provider, "Sum up.", {}, { streaming })).rejects.toThrow(error.message);
        expect(seen.caps).toEqual([8_192]);
        expect(ledger.snapshot().outputTokens).toBe(8_192);
        expect(ledger.reservedSnapshot().totalTokens).toBe(0);
      });

  describe("with status 200 and only an error in the body", () => {
    const inBody = (error: { message: string; [field: string]: unknown }, most = 0): Refuse => {
      return (_prompt, tokens) => (tokens > most ? { status: 200, ...error } : undefined);
    };
    const tooLarge = "max_tokens is too large: 8192. This model supports at most 2048.";

    it("is answered with 1,024 when that error refuses the length", async () => {
      for (const error of [
        { code: 400, message: stated(131_072, 140_000) },
        { code: 400, message: tooLarge },
        { code: "invalid_value", message: tooLarge },
        { code: 402, message: "This request requires more credits, or fewer max_tokens." },
        { code: 429, message: "Rate limit reached on tokens per minute (TPM): Limit 6000." },
      ]) {
        const { fetch, seen } = server(131_072, { refuse: inBody(error, 2_048), files: 1 });
        const ledgers = [ledgerOf(), ledgerOf()];
        const provider = createRunCappedModelProvider(
          createSpendBudgetedModelProvider(
            build(fetch, "openrouter:aion-labs/aion-3.0"),
            ledgers[0]!,
          ),
          ledgers[1]!,
        );
        expect(await run(provider, "Sum up.", {}, { files: ["The first file."] })).toBe("Seven.");
        expect(seen.caps).toEqual([8_192, 1_024, 1_024]);
        for (const ledger of ledgers) {
          expect(ledger.snapshot().outputTokens).toBe(20);
          expect(ledger.reservedSnapshot().totalTokens).toBe(0);
        }
      }
    });

    it("stays an empty answer, counted in full, when that error says something else", async () => {
      for (const error of [
        { code: 500, message: "Internal Server Error" },
        { code: 400, message: "Provider returned error" },
        { code: 400, message: "Could not finish the message because max_tokens was reached." },
      ]) {
        const { fetch, seen } = server(131_072, { refuse: inBody(error) });
        const ledger = ledgerOf();
        const provider = createSpendBudgetedModelProvider(
          build(fetch, "openrouter:aion-labs/aion-3.0"),
          ledger,
        );
        expect((await provider.generate(request("Go."))).content).toBe("");
        expect(seen.caps).toEqual([8_192]);
        expect(ledger.snapshot().outputTokens).toBe(8_192);
      }
    });

    it("stays an answer when there is more than that error, or no error at all", async () => {
      const error = { code: 400, message: tooLarge };
      const usage = { inputTokens: 5, outputTokens: 700 };
      for (const [content, raw] of [
        ["Seven.", { error }],
        ["", { error, choices: [] }],
        ["", { error, usage: { completion_tokens: 700 } }],
        ["", { error: null }],
        ["", null],
        ["", undefined],
      ] as const) {
        const caps: (number | undefined)[] = [];
        const provider = Object.create(build(server(PHI.window).fetch), {
          generate: {
            value: async (sent: ModelRequest) => {
              caps.push(sent.maxOutputTokens);
              return { content, usage, ...(raw === undefined ? {} : { raw }) };
            },
          },
        }) as ModelProvider;
        const ledger = ledgerOf();
        const budgeted = createSpendBudgetedModelProvider(provider, ledger);
        expect((await budgeted.generate(request("Go."))).content).toBe(content);
        expect(caps).toEqual([4_096]);
        expect(ledger.snapshot().outputTokens).toBe(700);
      }
    });

    it("keeps the longer answer of later calls when the shorter one was refused too", async () => {
      const { fetch, seen } = server(131_072, {
        refuse: inBody({ code: 400, message: tooLarge }),
      });
      const provider = createSpendBudgetedModelProvider(
        build(fetch, "openrouter:aion-labs/aion-3.0"),
        ledgerOf(),
      );
      for (const _ of [1, 2]) expect((await provider.generate(request("Go."))).content).toBe("");
      expect(seen.caps).toEqual([8_192, 1_024, 8_192, 1_024]);
    });
  });

  it("never lets runs that share a budget write more than the budget when each one ends in such an error", async () => {
    const [status, error] = wrote["an answer that did not fit"]!;
    const { fetch, seen } = server(131_072, { refuse: () => ({ status, ...error }) });
    const ledger = createSpendBudgetLedger({ policy: { maxRunTokens: 100_000 } });
    const provider = createSpendBudgetedModelProvider(
      build(fetch, "openrouter:aion-labs/aion-3.0"),
      ledger,
    );
    let message = "";
    for (let runs = 0; runs < 200 && !message.includes("Token limit"); runs += 1)
      message = await run(provider, `Question ${runs}`).catch((failure: Error) => failure.message);
    expect(message).toContain("Token limit reached");
    // The model used up every cap it was given.
    const written = seen.caps.reduce((sum, cap) => sum + cap, 0);
    expect(written).toBe(ledger.snapshot().outputTokens);
    expect(written).toBeLessThan(100_000);
  });

  it("lets calls that are asked again cost little that nobody counts, whatever their error says", async () => {
    // The model uses up every cap, and the error says so in words that nobody knows.
    for (const words of [40, 4_000]) {
      let sent = 0;
      const { fetch, seen } = server(131_072, {
        refuse: (prompt, asked) => {
          sent += prompt + asked;
          return { status: 400, message: "max_tokens: nothing is left." };
        },
      });
      const maxRunTokens = 400_000;
      const ledger = createSpendBudgetLedger({ policy: { maxRunTokens } });
      const provider = createSpendBudgetedModelProvider(
        build(fetch, "openrouter:aion-labs/aion-3.0"),
        ledger,
      );
      let message = "";
      for (let calls = 0; calls < 500 && !message.includes("Token limit"); calls += 1)
        message = await provider.generate(request(`${calls} ${prose(words)}`)).then(
          () => "",
          (failure: Error) => failure.message,
        );
      expect(message).toContain("Token limit reached");
      // A sixteenth of the budget, and the call that went past it.
      const uncounted = sent - ledger.snapshot().totalTokens;
      expect(uncounted).toBeLessThan(maxRunTokens / 16 + words * 2 + 8_192);
      expect(seen.caps.filter((cap) => cap > 1_024).length).toBeLessThan(6);
    }
  });

  it("keeps the longer answer of later calls when the shorter one was refused too", async () => {
    for (const send of [
      (provider: ModelProvider) => provider.generate(request("Go.")),
      (provider: ModelProvider) => generateViaStream(provider, request("Go.")),
    ]) {
      let broken = true;
      const { fetch, seen } = server(131_072, {
        refuse: () => (broken ? { status: 400, message: "max_tokens is not known." } : undefined),
      });
      const ledger = ledgerOf();
      const provider = createSpendBudgetedModelProvider(
        build(fetch, "openrouter:aion-labs/aion-3.0"),
        ledger,
      );
      await expect(send(provider)).rejects.toThrow("max_tokens is not known.");
      // The second call is charged what it held, as before Omega shipped limits.
      expect(ledger.snapshot().outputTokens).toBe(1_024);
      broken = false;
      await send(provider);
      expect(seen.caps).toEqual([8_192, 1_024, 8_192]);
    }
  });

  it("is sent once when the refusal cannot be about the answer", async () => {
    for (const [status, message] of [
      [401, "Refused."],
      [403, "Refused."],
      [404, "Refused."],
      [429, "Rate limit reached on requests per minute (RPM): Limit 30, Used 30, Requested 1."],
      [429, "This would exceed the rate limit of 30,000 input tokens per minute."],
      [429, "Input TPM limit exceeded."],
      [500, "Failed while counting the tokens per minute."],
      [500, "max_tokens is too large."],
    ] as const) {
      const { fetch, seen } = server(PHI.window, { refuse: () => ({ status, message }) });
      const provider = createSpendBudgetedModelProvider(build(fetch), ledgerOf());
      await expect(provider.generate(request("Go."))).rejects.toThrow();
      await expect(generateViaStream(provider, request("Go."))).rejects.toThrow();
      expect(seen.caps).toEqual([4_096, 4_096]);
    }
  });

  describe("through the Future AGI gateway", () => {
    const env = {
      AGENTCC_API_KEY: ["sk", "agentcc", "0123456789abcdef0123456789abcdef"].join("-"),
    };
    const through = (spec: string, dispatched: "true" | "false", bytes = 4) => {
      const { fetch, seen } = server(PHI.window, {
        bytes,
        headers: { "x-agentcc-dispatched": dispatched },
      });
      return {
        seen,
        provider: createProviderFromModel(spec, { env, oneKey: true, retry: false, fetch }),
      };
    };

    it("is not refused at all when the model's window is known", async () => {
      for (const [options, short] of [
        [{}, 4_096],
        [{ modelSettings: { maxOutputTokens: 8_000 } }, 8_000],
      ] as const) {
        const { provider, seen } = through(PHI.spec, "true");
        expect(await run(provider, prose(14_000), options)).toBe("Seven.");
        expect(await run(provider, prose(500), options)).toBe("Seven.");
        expect(seen.caps).toEqual([1_024, short]);
      }
    });

    it("is not refused when every byte of the question is a token", async () => {
      const { provider, seen } = through(PHI.spec, "true", 1);
      expect(await run(provider, "7".repeat(13_000))).toBe("Seven.");
      expect(seen.refused).toBe(0);
      // It still gets what the window has left, not only 1,024.
      expect(seen.caps[0]).toBeGreaterThan(2_000);
    });

    it("is asked again only when the gateway says that the refused call was not sent on", async () => {
      // Omega states no window for this one.
      const model = "openrouter:anthropic/claude-opus-5.6";
      const unsent = through(model, "false");
      expect(await run(unsent.provider, prose(14_000))).toBe("Seven.");
      expect(unsent.seen.caps).toEqual([8_192, 1_024]);
      const sent = through(model, "true");
      await expect(run(sent.provider, prose(14_000))).rejects.toThrow("maximum context length");
      expect(sent.seen.caps).toEqual([8_192]);
    });
  });
});
