import { expect, it } from "vitest";
import {
  InMemoryTraceSink,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  type AgentSpec,
  type ModelStreamEvent,
  type RuntimeMiddleware,
} from "./index.js";
import type { OmegaRuntimeRunOptions } from "./runtime.js";
import { functionModel, type ScriptedReply } from "./testing/scripted-model.js";

/** What Omega's chat puts on one of its middleware: a look at the work before the run ends. */
const BEFORE_END = Symbol.for("omega.runtime.before-end");
const WRITE: ScriptedReply = {
  content: "",
  toolCalls: [{ id: "w1", name: "write", arguments: {} }],
};

function setUp(
  replies: readonly (ScriptedReply | string)[],
  look: (isShown: boolean) => Promise<string | undefined>,
  more: Record<string, unknown> = {},
  surface: { readonly options?: object; readonly holds?: boolean } = {},
) {
  let isDue = false;
  let looks = 0;
  const events: string[] = [];
  const middleware: RuntimeMiddleware = {
    name: "look",
    editsArguments: false,
    afterTool: () => {
      isDue = true;
    },
    [BEFORE_END]: () =>
      isDue
        ? Object.assign(
            async (_signal: AbortSignal | undefined, isShown: boolean) => {
              isDue = false;
              looks += 1;
              events.push(`look, ${isShown ? "shown" : "not shown"}`);
              return await look(isShown);
            },
            surface.holds === true ? { [Symbol.for("omega.runtime.holds-answer")]: true } : {},
          )
        : undefined,
  } as RuntimeMiddleware;
  const tools = new ToolRegistry({ validateInput: true });
  tools.register({
    name: "write",
    description: "Write the page.",
    inputSchema: { type: "object" },
    mutating: true,
    execute: () => ({ ok: true }),
    annotations: { approval: { mode: "never" } },
  });
  const model = functionModel({
    id: "scripted",
    respond: (_request, { call }) => replies[Math.min(call, replies.length) - 1]!,
  });
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(model),
    tools,
    trace: new InMemoryTraceSink(),
    maxTurns: 8,
    middleware: [middleware],
    ...more,
  } as ConstructorParameters<typeof OmegaRuntime>[0]);
  const agent: AgentSpec = {
    id: "a",
    name: "A",
    instructions: "Make pages.",
    model: model.id,
    tools: ["write"],
    sandbox: { mode: "none" },
  };
  let shown = "";
  return {
    model,
    shown: () => shown,
    events,
    looks: () => looks,
    run: (signal?: AbortSignal) =>
      runtime.run(agent, { input: "Make a page." }, {
        ...(signal === undefined ? {} : { signal }),
        ...surface.options,
        onModelStreamEvent: (event: ModelStreamEvent, at: { readonly provisional?: boolean }) => {
          if (event.kind === "model.stream.retracted")
            events.push(`taken back, ${String(event.metadata?.["reason"])}`);
          if (event.kind !== "model.stream.delta") return;
          shown += String(event.content);
          events.push(`${String(event.content)}${at.provisional === true ? " (unchecked)" : ""}`);
        },
      } as OmegaRuntimeRunOptions),
  };
}

it("keeps the last answer back for the look, and gives the model what was seen", async () => {
  const chat = setUp(
    [WRITE, "Done!", WRITE, "Done now!", "It opens."],
    async () => "FOUND: it is empty",
  );
  const output = await chat.run();
  expect(output.content).toBe("It opens.");
  expect(chat.looks()).toBe(2);
  expect(
    chat.model.requests[2]!.messages.slice(-2).map(({ role, content }) => [role, content]),
  ).toEqual([
    ["assistant", "Done!"],
    ["user", "FOUND: it is empty"],
  ]);
  expect(
    output.messages.filter(
      (message) => message.metadata?.runtimeContinuation === "pre_finish_verify",
    ),
  ).toHaveLength(2);
  expect(chat.shown()).toBe("It opens.");
});

const SHOWN = { options: { [Symbol.for("omega.runtime.shown-before-check")]: true } };

it("shows the answer while it is written where the surface shows it before its check, and takes it back after a find", async () => {
  const chat = setUp(
    [WRITE, "Done!", "It was empty. Repaired."],
    async () => "FOUND: it is empty",
    {},
    SHOWN,
  );
  expect((await chat.run()).content).toBe("It was empty. Repaired.");
  expect(chat.events).toEqual([
    "Done! (unchecked)",
    "look, shown",
    "taken back, pre_finish_verify",
    expect.stringMatching(/^It was empty\. Repaired\./u),
  ]);
});

it("shows it once and keeps it when there was nothing to see", async () => {
  const chat = setUp([WRITE, "Done!"], async () => undefined, {}, SHOWN);
  expect((await chat.run()).content).toBe("Done!");
  expect(chat.events).toEqual(["Done! (unchecked)", "look, shown"]);
});

it("holds the answer back for a look that always answers, and wherever the surface does not ask for it", async () => {
  for (const surface of [{ ...SHOWN, holds: true }, {}, { holds: true }]) {
    const chat = setUp([WRITE, "Blind.", "It opens."], async () => "SEEN: it opens", {}, surface);
    expect((await chat.run()).content).toBe("It opens.");
    expect(chat.events[0]).toBe("look, not shown");
    expect(chat.shown()).toBe("It opens.");
  }
});

it("ends with the answer when there was nothing to see", async () => {
  const chat = setUp([WRITE, "Done!"], async () => undefined);
  expect((await chat.run()).content).toBe("Done!");
  expect(chat.model.requests).toHaveLength(2);
  expect(chat.shown()).toBe("Done!");
});

it("does not ask when no turn is left to answer in", async () => {
  const chat = setUp([WRITE, "Done!"], async () => "FOUND", { maxTurns: 2 });
  expect((await chat.run()).content).toBe("Done!");
  expect(chat.looks()).toBe(0);
});

it("changes nothing in a run in which nothing is due", async () => {
  const chat = setUp(["Hello."], async () => "FOUND");
  expect((await chat.run()).content).toBe("Hello.");
  expect(chat.looks()).toBe(0);
  expect(chat.shown()).toBe("Hello.");
});

it("ends the run when the person stops during the look", async () => {
  const stop = new AbortController();
  const chat = setUp([WRITE, "Done!"], async () => {
    stop.abort(new Error("stopped"));
    return "FOUND";
  });
  await expect(chat.run(stop.signal)).rejects.toThrow("stopped");
  expect(chat.shown()).toBe("");
});
