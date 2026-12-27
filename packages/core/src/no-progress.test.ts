import { describe, expect, it, vi } from "vitest";
import {
  defineTool,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "./index.js";
import { RuntimeCuriosity } from "./runtime-curiosity.js";
import { RuntimeForaging } from "./runtime-foraging.js";
import { RuntimePressure } from "./war-pressure.js";
import { keepsLooking, watcher, watching } from "./no-progress.fixture.js";
import { StandingStill } from "./no-progress.js";

const run = async (say: string, look: (call: number) => string) => {
  const model = keepsLooking(1000, say);
  const { runtime } = watching(model, (call) => ({ door: look(call) }));
  return runtime.run(watcher, { input: "Watch the door.", sessionId: "circle" });
};

describe("RunOutput.noProgress", () => {
  it.each(["", "I am still looking."])(
    "says why a run in circles ended, and keeps its content %j",
    async (say) => {
      const output = await run(say, () => "closed");
      expect(output.content).toBe(say);
      expect(output.stopReason).toBeUndefined();
      expect(output.noProgress).toEqual({
        message:
          "The run was stopped before it finished: the model made the same look call 16 times and learned nothing new from it.",
        repeatedCall: { toolName: "look", times: 16 },
      });
    },
  );

  /** What `omega chat` and `omega web` do (cli chat/last-answer.ts): the end becomes one more step and an answer. */
  const lastAnswer = async (calls: number, reason = "no_progress") => {
    const model = keepsLooking(calls);
    const { runtime, contextManager } = watching(model, () => ({ door: "closed" }));
    const review = contextManager.reviewTurn.bind(contextManager);
    let givenUp = false;
    contextManager.reviewTurn = async (input) => {
      const reviewed = await review(input);
      if (reviewed.decision.action !== "escalate") return reviewed;
      givenUp = true;
      return { ...reviewed, decision: { ...reviewed.decision, action: "continue" } };
    };
    const output = await runtime.run(
      watcher,
      { input: "Watch the door.", sessionId: "answer" },
      {
        onToolResult: () =>
          givenUp
            ? {
                action: "finalize",
                reason,
                messages: [{ role: "user", content: "Say what is done and what is missing." }],
              }
            : undefined,
      },
    );
    return { output, requests: model.requests };
  };

  it("says it too when the host asks for a last answer instead", async () => {
    const { output, requests } = await lastAnswer(1000);
    expect(requests.at(-1)!.toolChoice).toBe("none");
    expect(output.content).toBe("Looked 17 times.");
    expect(output.noProgress).toEqual({
      message:
        "The run was stopped before it finished: the model made the same look call 17 times and learned nothing new from it.",
      repeatedCall: { toolName: "look", times: 17 },
    });
  });

  it("is absent when the model answers in the step it still had", async () => {
    const { output } = await lastAnswer(16);
    expect(output.content).toBe("Looked 16 times.");
    expect(Object.hasOwn(output, "noProgress")).toBe(false);
  });

  it.each<[string, ModelResponse]>([
    ["stays empty", { content: "" }],
    [
      "is one more call",
      {
        content: "I am still looking.",
        toolCalls: [{ id: "more", name: "look", arguments: { at: "door" } }],
      },
    ],
  ])("returns with its reason and no answer when the last answer %s", async (_what, last) => {
    const looks = keepsLooking(1000);
    const model = {
      ...looks,
      generate: async (request: ModelRequest) =>
        request.toolChoice === "none" ? last : looks.generate(request),
    };
    const { runtime } = watching(model, () => ({ door: "closed" }));
    let steps = 0;
    const stop = { action: "finalize", reason: "no_progress" } as const;
    const output = await runtime.run(
      watcher,
      { input: "Watch the door.", sessionId: "none" },
      { onToolResult: () => ((steps += 1) < 8 ? undefined : stop) },
    );
    expect(output.content).toBe("");
    expect(output.noProgress?.repeatedCall).toMatchObject({ toolName: "look" });
  });

  it("takes the words of a host that has its own", async () => {
    const { runtime } = watching(keepsLooking(1000), (call) => ({ door: `closed ${call}` }));
    let steps = 0;
    const noProgress = {
      message: "The run was stopped before it finished: its last 5 steps found nothing.",
    };
    const output = await runtime.run(
      watcher,
      { input: "Watch the door.", sessionId: "own" },
      {
        onToolResult: () => {
          steps += 1;
          return steps < 5
            ? undefined
            : { action: "finalize" as const, reason: "no_progress", messages: [], noProgress };
        },
      },
    );
    expect(output.noProgress).toEqual(noProgress);
  });

  it("is absent when the host ends the run for a reason of its own", async () => {
    const { output } = await lastAnswer(1000, "budget");
    expect(Object.hasOwn(output, "noProgress")).toBe(false);
  });

  it("says that the answers changed when they did, and got the run no further", async () => {
    const { runtime } = watching(
      keepsLooking(5000),
      (call) => {
        throw new Error(`no door number ${call}`);
      },
      { maxTurns: 5000 },
    );
    const output = await runtime.run(watcher, { input: "Watch the door.", sessionId: "fails" });
    expect(output.noProgress?.repeatedCall).toMatchObject({
      toolName: "look",
      answersChanged: true,
    });
    expect(output.noProgress?.message).toMatch(
      /made the same look call \d+ times in a row, and its changing answers got the run no further\.$/u,
    );
  });

  it("is absent on a run that answers", async () => {
    const model = keepsLooking(3);
    const { runtime } = watching(model, () => ({ door: "closed" }));
    const output = await runtime.run(watcher, { input: "Look 3 times.", sessionId: "answers" });
    expect(Object.hasOwn(output, "noProgress")).toBe(false);
  });

  it("is absent on a run that ended for low confidence: its call did bring something new", async () => {
    const model = keepsLooking(1000, "Page 1 is done.");
    const { runtime } = watching(model, (page) => ({ page }), { unsure: true });
    const output = await runtime.run(watcher, { input: "Read the pages.", sessionId: "unsure" });
    expect(model.requests).toHaveLength(1);
    expect(output.content).toBe("Page 1 is done.");
    expect(Object.hasOwn(output, "noProgress")).toBe(false);
  });
});

describe("StandingStill", () => {
  const call = (name: string) => ({ id: "c", name, arguments: {} });
  type Brought = Parameters<StandingStill["observe"]>[2];
  const after = (...rounds: readonly (readonly [string, Brought, ...string[]])[]) => {
    const still = new StandingStill();
    for (const [key, brought, ...names] of rounds)
      still.observe((names.length === 0 ? ["look"] : names).map(call), key, brought);
    return still.stop();
  };
  const STOPPED = "The run was stopped before it finished:";

  it("names the calls of one round once, as one short line", () => {
    const names = ["look", "look", "\u001b]0;TITLE\u0007list\nfiles", ""];
    const round = ["x", "nothing", ...names] as const;
    expect(after(round, round).repeatedCall?.toolName).toBe("look and listfiles and unnamed");
    const long = ["x", "nothing", "x".repeat(500)] as const;
    expect(after(long, long).message.length).toBeLessThan(250);
  });

  it("does not blame one call when the last rounds were different ones", () => {
    const rounds = (count: number) =>
      after(...Array.from({ length: count }, (_, at) => [`look ${at}`, "nothing"] as const));
    expect(rounds(6)).toEqual({
      message: `${STOPPED} its last 6 rounds of tool calls brought nothing new.`,
    });
    expect(rounds(1).message).toBe(`${STOPPED} its last round of tool calls brought nothing new.`);
    // A manager that ends the run although its last call did bring something, or before any.
    expect(after(["look", "progress"]).message).toBe(
      `${STOPPED} its last steps got it no further.`,
    );
    expect(after().message).toBe(`${STOPPED} its last steps got it no further.`);
  });

  it("does not say that nothing was new when a failure had new words", () => {
    expect(after(["a", "nothing"], ["b", "something"], ["c", "nothing"]).message).toBe(
      `${STOPPED} its last 3 rounds of tool calls brought nothing that helped.`,
    );
  });

  it("starts again at another call, and says when the answers of the same one changed", () => {
    const same = ["door", "nothing"] as const;
    expect(after(["window", "progress"], same, same, same).repeatedCall).toEqual({
      toolName: "look",
      times: 3,
    });
    // Its first answer is new to everybody.
    expect(after(["door", "progress"], same, same).repeatedCall).toEqual({
      toolName: "look",
      times: 3,
    });
    expect(after(same, ["door", "progress"], ["door", "progress"])).toEqual({
      message: `${STOPPED} the model made the same look call 3 times in a row, and its changing answers got the run no further.`,
      repeatedCall: { toolName: "look", times: 3, answersChanged: true },
    });
  });
});

describe("a run without a context manager", () => {
  const looking = (steps: readonly string[]) => {
    let calls = 0;
    const model: ModelProvider = {
      id: "script",
      supports: ["text"],
      generate: async ({ toolChoice }) => {
        const at = toolChoice === "none" ? undefined : steps[calls++];
        return at === undefined
          ? { content: "Done." }
          : { content: "", toolCalls: [{ id: `c-${calls}`, name: "look", arguments: { at } }] };
      },
    };
    const look = defineTool({
      name: "look",
      description: "Look at something.",
      inputSchema: { type: "object", properties: { at: { type: "string" } } },
      execute: async () => "Nobody there.",
    });
    return {
      providers: new ProviderRegistry().register(model),
      tools: new ToolRegistry().register(look),
      maxTurns: 30,
    };
  };

  it("names the call that came again when its host ends it", async () => {
    const runtime = new OmegaRuntime(looking(Array<string>(20).fill("door")));
    let steps = 0;
    const stop = { action: "finalize", reason: "no_progress" } as const;
    const { noProgress } = await runtime.run(
      watcher,
      { input: "Watch the door." },
      { onToolResult: () => ((steps += 1) < 9 ? undefined : stop) },
    );
    expect(noProgress?.repeatedCall).toEqual({ toolName: "look", times: 9 });
  });

  it("makes progress for curiosity, foraging and pressure with each new step, also when the answers are equal", async () => {
    const curiosity = new RuntimeCuriosity({ baseSeed: 7 });
    const foraging = new RuntimeForaging({ searchPort: { id: "none", search: async () => [] } });
    const pressure = new RuntimePressure();
    const observed = vi.spyOn(curiosity, "observeTurn");
    const foraged = vi.spyOn(foraging, "forageIfNeeded");
    const pressed = vi.spyOn(pressure, "observeTurn");
    const runtime = new OmegaRuntime({
      ...looking(["door", "window", "gate", "gate"]),
      curiosity,
      foraging,
      pressure,
    });
    await runtime.run(watcher, { input: "Look at the door, the window and the gate." });
    expect(observed.mock.calls.map(([turn]) => turn.progressed)).toEqual([true, true, true, false]);
    expect(foraged.mock.calls.map(([turn]) => turn.fok)).toEqual([0.7, 0.7, 0.7, 0.2]);
    expect(pressed.mock.calls.map(([turn]) => turn.progressDelta)).toEqual([0.6, 0.6, 0.6, 0]);
  });
});
