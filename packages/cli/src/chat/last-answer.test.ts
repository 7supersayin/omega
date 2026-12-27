import {
  defineTool,
  InMemoryTraceSink,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  OmegaRuntime,
  ProviderRegistry,
  RuntimeContextManager,
  type RuntimeModelResponseHandler,
  type RuntimeToolResultHandler,
  ToolRegistry,
} from "@omega/core";
import { describe, expect, it } from "vitest";
import { createNoProgressWatch, noProgressQuestion, noProgressStop } from "./no-progress.js";
import { answerOf, endWithAnAnswer, notFinished } from "./last-answer.js";

const agent = {
  id: "a",
  name: "A",
  instructions: "Do it.",
  model: "m",
  tools: ["look"],
  sandbox: { mode: "none" as const },
};
/** Two equal steps are a fresh start, the second time the manager gives up. */
const thresholds = {
  compactAtTokenFraction: 0.99,
  consolidateAtEpisodicPressure: 1_000_000,
  stuckRepeatCount: 2,
  stallTurns: 1_000_000,
  maxFreshStarts: 1,
};

const LINE =
  "Not finished: the last steps brought nothing new, so Omega stopped. The same step came 5 times: using Look.";

/** A model that asks for the same step for as long as it has tools, `steps` times at most. */
function chat(steps = 1_000) {
  const requests: ModelRequest[] = [];
  let looks = 0;
  const model: ModelProvider = {
    id: "m",
    supports: ["text", "tool_calling"] as never,
    async generate(request): Promise<ModelResponse> {
      requests.push(request);
      if (request.toolChoice === "none") return { content: "Not finished: the door is locked." };
      if (looks >= steps) return { content: "It is open." };
      looks += 1;
      return {
        content: "",
        toolCalls: [{ id: `look-${String(looks)}`, name: "look", arguments: { at: "door" } }],
      };
    },
  };
  const look = defineTool({
    name: "look",
    description: "Looks.",
    inputSchema: { type: "object", properties: { at: { type: "string" } } },
    execute: async () => ({ door: "locked" }),
  });
  const trace = new InMemoryTraceSink();
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(model),
    tools: new ToolRegistry().register(look),
    trace,
    contextManager: new RuntimeContextManager({ thresholds, windowMax: 100_000 }),
  });
  const run = (onToolResult?: RuntimeToolResultHandler) =>
    runtime.run(
      agent,
      { input: "open the door" },
      onToolResult === undefined ? undefined : { onToolResult },
    );
  return { runtime, run, requests, trace, looks: () => looks };
}

describe("a run that goes round in a circle", () => {
  it("has no answer without this, which is what a person read before", async () => {
    const { run } = chat();
    const output = await run();
    expect(output.content).toBe("");
    // Core says that it went round in a circle; the answer is still empty.
    expect(notFinished(output)).toContain("The same step came 4 times");
  });

  it("ends one step later with a last answer without tools, and is known as not finished", async () => {
    const one = chat();
    endWithAnAnswer(one.runtime);
    const output = await one.run();
    expect(output.content).toBe("Not finished: the door is locked.");
    expect(notFinished(output)).toBe(LINE);
    // Two looks, the fresh start, two looks, and the one more.
    expect(one.looks()).toBe(5);
    expect(JSON.stringify(one.requests.at(-1)!.messages)).toContain(
      "[no progress] Your last steps brought nothing new",
    );
    expect(one.trace.events.filter(({ kind }) => kind === "context.escalated")).toEqual([]);
  });

  it("goes on as if nothing were when the model finds the answer in that step", async () => {
    const one = chat(4);
    endWithAnAnswer(one.runtime);
    const output = await one.run();
    expect(output.content).toBe("It is open.");
    expect(notFinished(output)).toBeUndefined();
  });

  it("does so in every run anew, and in two runs at the same time", async () => {
    const one = chat();
    endWithAnAnswer(one.runtime);
    for (const output of [await one.run(), ...(await Promise.all([one.run(), one.run()]))]) {
      expect(output.content).toBe("Not finished: the door is locked.");
      expect(notFinished(output)).toBe(LINE);
    }
  });

  it("keeps what the surface says after a step", async () => {
    const said: Message = { role: "user", content: "The person writes: try the window." };
    for (const told of [
      said,
      [said],
      { action: "continue" as const, messages: said },
      { action: "continue" as const, messages: [said] },
    ]) {
      const one = chat();
      endWithAnAnswer(one.runtime);
      let steps = 0;
      const output = await one.run(() => ((steps += 1) === 5 ? told : undefined));
      expect(output.content).toBe("Not finished: the door is locked.");
      expect(JSON.stringify(one.requests.at(-1)!.messages)).toContain("try the window");
    }
  });

  it("stops a run each time that it is given up, and once for all the results of one step", async () => {
    const review = async () => ({ decision: { action: "escalate", reason: "again" } });
    const told: unknown[] = [];
    const runtime = {
      contextManager: { reviewTurn: review },
      run: async (
        _agent: unknown,
        _input: unknown,
        options: { onToolResult: RuntimeToolResultHandler },
      ) => {
        for (const step of [1, 2]) {
          const { decision } = await runtime.contextManager.reviewTurn({ sandboxId: "run-1" });
          expect(decision.action, `step ${String(step)}`).toBe("continue");
          for (const _result of ["one", "two"])
            told.push(await options.onToolResult({} as never, { runId: "run-1" } as never));
        }
        return { id: "run-1" };
      },
    } as never as OmegaRuntime & {
      contextManager: { reviewTurn(input: object): ReturnType<typeof review> };
    };
    endWithAnAnswer(runtime);
    await runtime.run(agent, { input: "open the door" });
    expect(told).toMatchObject([
      { action: "finalize" },
      undefined,
      { action: "finalize" },
      undefined,
    ]);
  });

  /** A run whose model makes `steps` calls of a tool; `finds` says for which there is a hit. `says` stands beside each call. */
  async function searching(
    steps: number,
    finds: (step: number) => boolean,
    says = "",
    toolName = "grep",
  ) {
    const requests: ModelRequest[] = [];
    let step = 0;
    const model: ModelProvider = {
      id: "m",
      supports: ["text", "tool_calling"] as never,
      async generate(request): Promise<ModelResponse> {
        requests.push(request);
        if (request.toolChoice === "none")
          return { content: "Not found; the old modules are left." };
        if (step >= steps) return { content: "All done." };
        step += 1;
        return {
          content: says,
          toolCalls: [{ id: `s-${step}`, name: toolName, arguments: { at: `word ${step}` } }],
        };
      },
    };
    const tool = defineTool({
      name: toolName,
      description: "Searches.",
      inputSchema: { type: "object", properties: { at: { type: "string" } } },
      execute: async () =>
        finds(step) ? { matchCount: 1, matches: `hit ${step}` } : { matchCount: 0 },
    });
    const runtime = new OmegaRuntime({
      providers: new ProviderRegistry().register(model),
      tools: new ToolRegistry().register(tool),
      maxTurns: 5_000,
      contextManager: new RuntimeContextManager({
        // Those of the chat (HARNESS_MONITOR_THRESHOLDS).
        thresholds: { ...thresholds, stuckRepeatCount: 4, stallTurns: 6, maxFreshStarts: 3 },
        windowMax: 10_000_000,
      }),
    });
    endWithAnAnswer(runtime);
    const output = await runtime.run({ ...agent, tools: [toolName] }, { input: "find it" });
    const asked = requests.filter(({ messages }) =>
      JSON.stringify(messages.at(-1)).includes("steps found nothing. Say in one sentence"),
    );
    return {
      answer: output.content,
      step,
      asked: asked.length,
      stopped: notFinished(output) !== undefined,
      line: notFinished(output),
    };
  }

  it("asks once and then ends a run without a watch of its own whose new steps find nothing", async () => {
    expect(await searching(400, () => false)).toMatchObject({
      answer: "Not found; the old modules are left.",
      step: 66,
      asked: 1,
      stopped: true,
    });
  });

  it("lets it go on when its model says what it looks for", async () => {
    const run = await searching(400, () => false, "It must be in one of the old modules.");
    expect(run).toMatchObject({ answer: "All done.", step: 400, asked: 2, stopped: false });
  });

  it("says how many steps found nothing", async () => {
    const { line } = await searching(400, () => false);
    expect(line).toBe(
      "Not finished: the last steps brought nothing new, so Omega stopped. The last 66 steps found nothing.",
    );
  });

  it("does not come near a run of a thousand steps that finds something now and then", async () => {
    const run = await searching(1_000, (step) => step % 30 === 0);
    expect(run).toMatchObject({ answer: "All done.", step: 1_000, asked: 0, stopped: false });
  }, 60_000);

  it("does not end a run of a thousand steps that do their work without a word", async () => {
    const run = await searching(1_000, () => false, "", "save_row");
    expect(run).toMatchObject({ answer: "All done.", step: 1_000, asked: 1, stopped: false });
  }, 60_000);

  it("lets the words of the model reach the watch of its run, also without a context manager", async () => {
    const watch = createNoProgressWatch();
    const search = (word: number): void => {
      const call = { name: "grep", arguments: { pattern: `w${String(word)}` } };
      noProgressStop(watch, call, { ok: true, content: { matchCount: 0 } }, 0, "lean-1");
    };
    for (let word = 0; word < 50; word += 1) search(word);
    expect(noProgressQuestion(watch)).toHaveLength(1);
    const runtime = {
      run: async (
        _agent: unknown,
        _input: unknown,
        options: { onModelResponse: RuntimeModelResponseHandler },
      ) => {
        const said = { content: "It must be in one of the old modules." };
        await options.onModelResponse(said as never, { runId: "lean-1" } as never);
        return { id: "lean-1" };
      },
    } as never as OmegaRuntime;
    endWithAnAnswer(runtime);
    await runtime.run(agent, { input: "find it" });
    for (let word = 50; word < 200; word += 1) search(word);
    expect(watch.stopped()).toBe(false);
  });
});

describe("what is said of such a run", () => {
  const LAST = "Not finished: the last steps brought nothing new, so Omega stopped.";
  const stopped = (toolName: string, times: number, more = {}) => ({
    noProgress: { message: "The run was stopped.", repeatedCall: { toolName, times, ...more } },
  });

  it.each([
    [stopped("file_read", 17), `${LAST} The same step came 17 times: reading 1 file.`],
    [
      stopped("file_read and grep", 17),
      `${LAST} The same step came 17 times: reading 1 file · searching the code.`,
    ],
    [
      stopped("shell", 320, { answersChanged: true }),
      `${LAST} The same step came 320 times: running 1 command.`,
    ],
    [
      {
        noProgress: {
          message: "The run was stopped before it finished: its last 66 steps found nothing.",
        },
      },
      `${LAST} The last 66 steps found nothing.`,
    ],
    // No one step came again: the line of before says it all.
    [{ noProgress: { message: "Its last 6 rounds brought nothing new." } }, LAST],
    [{}, undefined],
  ])("names the step in words of the screen (%j)", (run, line) => {
    expect(notFinished(run)).toBe(line);
  });

  it("stands below the answer for whoever reads the run as a result", () => {
    const { noProgress } = stopped("file_read", 17);
    const line = notFinished({ noProgress });
    expect(answerOf({ content: "The door is locked.\n", noProgress })).toBe(
      `The door is locked.\n\n${line}`,
    );
    expect(answerOf({ content: "", noProgress })).toBe(line);
    expect(answerOf({ content: " It is open. " })).toBe(" It is open. ");
  });
});
