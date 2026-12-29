/** The automatic memory of the user's message holds what the person typed when the host says what that was (`typedInput`). */
import { describe, expect, it } from "vitest";
import {
  InMemoryMemoryStore,
  OmegaRuntime,
  ProviderRegistry,
  type AgentSpec,
  ToolRegistry,
  type GuardrailCheck,
  type Message,
  type ModelRequest,
  type OmegaRuntimeRunOptions,
  type RuntimePendingToolTurn,
} from "./index.js";

const TYPED = "When does the boat go into the water?";
const FACT = "The boat is called Swift.";
const INPUT = `Known facts:\n- ${FACT}\n\n${TYPED}`;
const agent: AgentSpec = {
  id: "assistant",
  name: "Assistant",
  instructions: "Answer.",
  model: "scripted",
  memory: { enabled: true, scopes: ["session"], writeUserMessages: true },
};

/** The notes one run leaves, and what the model was sent. */
async function notesOf(
  options?: OmegaRuntimeRunOptions,
  spec: AgentSpec = agent,
  guardrailChecks: readonly GuardrailCheck[] = [],
): Promise<{ notes: string[]; sent: ModelRequest[] }> {
  const memory = new InMemoryMemoryStore();
  const sent: ModelRequest[] = [];
  const runtime = new OmegaRuntime({
    memory,
    guardrailChecks,
    providers: new ProviderRegistry().register({
      id: "scripted",
      supports: ["text"],
      async generate(request) {
        sent.push(request);
        return { content: "In April." };
      },
    }),
  });
  await runtime.run(spec, { input: INPUT, sessionId: "s1" }, options);
  return { notes: (await memory.list()).map((record) => record.content), sent };
}

describe("the note of the user's message", () => {
  it("holds the typed text, and the model is still sent the whole input", async () => {
    const { notes, sent } = await notesOf({ typedInput: TYPED });
    expect(notes).toEqual([TYPED]);
    expect(sent[0]!.messages.find((message) => message.role === "user")?.content).toBe(INPUT);
  });
  it("holds the input when the host does not say what was typed", async () => {
    expect((await notesOf()).notes).toEqual([INPUT]);
  });
  it("is not made for an empty text", async () => {
    expect((await notesOf({ typedInput: "" })).notes).toEqual([]);
  });
  it("takes only an own data string", async () => {
    const inherited = Object.create({ typedInput: TYPED }) as OmegaRuntimeRunOptions;
    const accessor = Object.defineProperty({}, "typedInput", {
      enumerable: true,
      get: () => TYPED,
    }) as OmegaRuntimeRunOptions;
    const number = { typedInput: 7 } as unknown as OmegaRuntimeRunOptions;
    for (const options of [inherited, accessor, number])
      expect((await notesOf(options)).notes).toEqual([INPUT]);
  });
  it("is not made of a typed text when a check redacted the input, since it did not see that text", async () => {
    const guarded: AgentSpec = {
      ...agent,
      guardrails: [{ id: "names", description: "No names.", severity: "block" }],
    };
    const check: GuardrailCheck = {
      id: "names",
      check: ({ stage }) =>
        stage === "input" ? { action: "redact", text: "[checked]" } : { action: "pass" },
    };
    expect((await notesOf({ typedInput: TYPED }, guarded, [check])).notes).toEqual([]);
    expect((await notesOf(undefined, guarded, [check])).notes).toEqual(["[checked]"]);
  });
  it("is left out, with that of the answer, when the host says so once the answer is there", async () => {
    const answering = {
      ...agent,
      memory: { ...agent.memory, writeAssistantMessages: true },
    } as AgentSpec;
    let asked = 0;
    const answers: [unknown, string[]][] = [
      [() => ++asked > 0, [TYPED, "In April."]],
      [() => false, []],
      [
        () => {
          throw new Error("no");
        },
        [],
      ],
      ["no", [TYPED, "In April."]],
    ];
    for (const [saveTurnNotes, notes] of answers) {
      const options = { typedInput: TYPED, saveTurnNotes } as OmegaRuntimeRunOptions;
      expect((await notesOf(options, answering)).notes.sort()).toEqual([...notes].sort());
    }
    expect(asked).toBe(2);
  });
  it("never holds memory that the run recalled for the model", async () => {
    const memory = new InMemoryMemoryStore();
    await memory.put({ scope: "session", sessionId: "s1", content: FACT, tags: [], importance: 1 });
    const runtime = new OmegaRuntime({
      memory,
      providers: new ProviderRegistry().register({
        id: "scripted",
        supports: ["text"],
        generate: async () => ({ content: "In April." }),
      }),
    });
    await runtime.run(agent, { input: TYPED, sessionId: "s1" });
    expect((await memory.list()).map((record) => record.content).sort()).toEqual([FACT, TYPED]);
  });
});

describe("a run that goes on from a tool turn that waited for a person", () => {
  /** The notes the resumed run leaves. The host passes the same options both times. */
  const resumed = async (checked: boolean): Promise<string[]> => {
    const memory = new InMemoryMemoryStore();
    const check: GuardrailCheck = {
      id: "names",
      check: ({ stage }) =>
        stage === "input" ? { action: "redact", text: "[checked]" } : { action: "pass" },
    };
    const spec: AgentSpec = {
      ...agent,
      tools: ["look"],
      sandbox: { mode: "none" },
      ...(checked
        ? { guardrails: [{ id: "names", description: "No names.", severity: "block" as const }] }
        : {}),
    };
    const runtime = (approves: boolean): OmegaRuntime =>
      new OmegaRuntime({
        memory,
        guardrailChecks: checked ? [check] : [],
        approveTool: () => {
          if (!approves) throw new Error("WAIT");
          return { approved: true };
        },
        tools: new ToolRegistry().register({
          name: "look",
          description: "Looks.",
          inputSchema: { type: "object", properties: {} },
          annotations: { approval: { mode: "always" } },
          execute: () => "seen",
        }),
        providers: new ProviderRegistry().register({
          id: "scripted",
          supports: ["text"],
          async generate() {
            return approves
              ? { content: "In April." }
              : { content: "", toolCalls: [{ id: "look-1", name: "look", arguments: {} }] };
          },
        }),
      });
    let pendingToolTurn: RuntimePendingToolTurn | undefined;
    const input = { input: INPUT, sessionId: "s1" };
    const texts = { typedInput: TYPED };
    await expect(
      runtime(false).run(spec, input, {
        ...texts,
        onToolApprovalPending: (pending) => {
          pendingToolTurn = structuredClone(pending);
        },
      }),
    ).rejects.toThrow("WAIT");
    await runtime(true).run(spec, input, {
      ...texts,
      pendingToolTurn: pendingToolTurn!,
    });
    return (await memory.list()).map((record) => record.content);
  };
  it("makes no note of the typed text when the agent has checks, since it does not ask them again", async () => {
    const notes = await resumed(true);
    expect(notes.join()).not.toContain(TYPED);
  });
  it("makes it when the agent has no checks", async () => {
    const notes = await resumed(false);
    expect(notes).toEqual([TYPED]);
  });
});
