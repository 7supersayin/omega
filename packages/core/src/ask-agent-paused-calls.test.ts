// An asked agent that waits for a person goes on after the approval without doing a finished step again. The agents of
// this app have no journal of their own; the asking run has one, which holds the state of the ask.
import { describe, expect, it } from "vitest";
import {
  createOmega,
  InMemoryOmegaDurableTaskJournalStore,
  patternCheck,
  type RuntimePendingToolTurn,
} from "./index.js";
import { functionModel } from "./testing/scripted-model.js";
import type { JsonObject, Message, ToolAnnotations, ToolDefinition } from "./types.js";

const PENDING = "Approval pending: shell";
const results = (messages: readonly Message[]): string[] =>
  messages.filter((message) => message.role === "tool").map((message) => String(message.content));

const LIMIT = 256 * 1024;

/**
 * `size`: of the write's result. `text`: what the asked agent says beside its calls. `reads`: small calls before the write.
 * `redacts`: a guardrail redacts this in what the asked agent's tools give. `artifact`: the size of one that a hook adds to
 * the result of each call. `memory`: the size of one that each call writes.
 */
function askedAgent(size = 1, text = "", reads = 0, redacts?: string, artifact = 0, memory = 0) {
  const effects: string[] = [],
    read: string[][] = [],
    store = new InMemoryOmegaDurableTaskJournalStore();
  let approved = false,
    turn: RuntimePendingToolTurn | undefined;
  const tool = (name: string, annotations: ToolAnnotations): ToolDefinition => ({
    name,
    description: name,
    inputSchema: { type: "object" },
    annotations,
    execute: async (_input, context) => {
      effects.push(name);
      if (memory > 0)
        await context.remember({
          agentId: context.agent.id,
          scope: "agent",
          content: "z".repeat(memory),
          tags: [],
          importance: 0.5,
        });
      return `${name} ${effects.length}${"x".repeat(name === "file_write" ? size : 0)}`;
    },
  });
  // Built anew for each run, as after a restart: only the store and the saved turn live on.
  const run = async (): Promise<string> => {
    const app = createOmega({
      autoTracing: false,
      ...(artifact === 0
        ? {}
        : {
            middleware: [
              {
                name: "files",
                afterTool: (result) => ({
                  ...result,
                  artifacts: [
                    { id: `of ${result.name}`, kind: "text", content: "y".repeat(artifact) },
                  ],
                }),
              },
            ],
          }),
      ...(redacts === undefined
        ? {}
        : {
            guardrailChecks: [
              {
                id: "words",
                stages: ["tool_result" as const],
                check: patternCheck(redacts, { action: "redact", replacement: "[gone]" }),
              },
            ],
          }),
      approveTool: () => {
        if (!approved) throw new Error(PENDING);
        return { approved: true };
      },
      tools: [
        tool("file_read", { readOnly: true }),
        tool("file_write", { approval: { mode: "never" } }),
        tool("shell", { approval: { mode: "always" } }),
      ],
      providers: [
        functionModel({
          id: "front-model",
          respond: ({ messages }) =>
            results(messages).length === 0
              ? {
                  toolCalls: [
                    {
                      id: "ask",
                      name: "ask_agent",
                      arguments: { agent: "back", request: "Do it." },
                    },
                  ],
                }
              : "front finished",
        }),
        functionModel({
          id: "back-model",
          respond: ({ messages }) => {
            if (results(messages).length === 0)
              return {
                content: text,
                toolCalls: [
                  ...Array.from({ length: reads }, (_, n) => ({
                    id: `read-${n}`,
                    name: "file_read",
                    arguments: { n },
                  })),
                  { id: "write", name: "file_write", arguments: {} },
                  { id: "shell", name: "shell", arguments: {} },
                ],
              };
            read.push(results(messages));
            return "back finished";
          },
        }),
      ],
      agents: [
        {
          id: "front",
          name: "Front",
          model: "front-model",
          instructions: "Ask.",
          memory: false,
          tools: [],
        },
        {
          id: "back",
          name: "Back",
          model: "back-model",
          instructions: "Work.",
          memory: false,
          ...(redacts === undefined
            ? {}
            : { guardrails: [{ id: "words", description: "words", severity: "block" as const }] }),
          tools: ["file_read", "file_write", "shell"],
        },
      ],
    });
    try {
      const output = await app.run(
        "front",
        { input: "Start.", sessionId: "front-session" },
        {
          journal: { store, runId: "front-run" },
          onToolApprovalPending: ({ index, messages }) => {
            turn = JSON.parse(JSON.stringify({ index, messages })) as RuntimePendingToolTurn;
          },
          ...(turn === undefined ? {} : { pendingToolTurn: turn }),
        },
      );
      return String(output.content);
    } catch (error) {
      return (error as Error).message;
    }
  };
  /** The state of the ask reads as 1.9.0 saved it: without what the calls gave. */
  const savedBy190 = (): void => {
    const get = store.get.bind(store);
    store.get = async (key) => {
      const record = structuredClone(await get(key));
      const state = (record?.metadata as { toolSuspension?: { run?: JsonObject } } | undefined)
        ?.toolSuspension?.run;
      if (state !== undefined) delete state.calls;
      return record;
    };
  };
  /** The size of the saved state without its list of calls: what 1.9.0 would have saved. */
  const savedSize = async (): Promise<number> => {
    const [record] = await store.list();
    const state = structuredClone(record!.metadata!.toolSuspension) as { run: JsonObject };
    delete state.run.calls;
    return Buffer.byteLength(JSON.stringify(state), "utf8");
  };
  return {
    effects,
    savedSize,
    saved: async (): Promise<string> => JSON.stringify(await store.list()),
    read,
    run,
    savedBy190,
    approve: () => {
      approved = true;
    },
  };
}

describe("an asked agent that waits for a person", () => {
  it("does a finished step once, and its model reads the first result", async () => {
    const { effects, read, run, approve } = askedAgent();
    expect(await run()).toBe(PENDING);
    expect(effects).toEqual(["file_write"]);
    approve();
    expect(await run()).toBe("front finished");
    expect(effects).toEqual(["file_write", "shell"]);
    expect(read).toEqual([
      [expect.stringContaining("file_write 1x"), expect.stringContaining("shell 2")],
    ]);
  });

  it("saves what a guardrail redacted as the model read it", async () => {
    const { effects, read, run, saved, approve } = askedAgent(1, "", 0, "file_write 1x");
    await run();
    expect(await saved()).toContain("[gone]");
    expect(await saved()).not.toContain("file_write 1x");
    approve();
    expect(await run()).toBe("front finished");
    expect(effects).toEqual(["file_write", "shell"]);
    expect(read[0]![0]).toContain("[gone]");
    expect(await saved()).not.toContain("file_write 1x");
  });

  it("that waits since 1.9.0 goes on: the step whose result was not kept is named and not run again", async () => {
    const { effects, read, run, savedBy190, approve } = askedAgent();
    await run();
    savedBy190();
    approve();
    expect(await run()).toBe("front finished");
    expect(effects).toEqual(["file_write", "shell"]);
    expect(read[0]![0]).toContain("file_write was not run again");
  });

  it("keeps a result of 100 KiB with the wait", async () => {
    const { effects, read, run, approve } = askedAgent(100 * 1024);
    await run();
    approve();
    expect(await run()).toBe("front finished");
    expect(effects).toEqual(["file_write", "shell"]);
    expect(read[0]![0]).toContain("file_write 1x");
  });

  it("still waits when a result is too large to keep: that step is named and not run again", async () => {
    const { effects, read, run, approve } = askedAgent(300 * 1024);
    expect(await run()).toBe(PENDING);
    approve();
    expect(await run()).toBe("front finished");
    expect(effects).toEqual(["file_write", "shell"]);
    expect(read[0]![0]).toContain("file_write was not run again");
  });

  it("keeps an artifact with the wait, and leaves artifacts out before a result", async () => {
    const small = askedAgent(1, "", 0, undefined, 1024);
    await small.run();
    expect(await small.saved()).toContain("of file_write");
    const { effects, read, run, saved, approve } = askedAgent(1, "", 1, undefined, 150 * 1024);
    expect(await run()).toBe(PENDING);
    const both = await saved();
    expect(both.split('"artifacts"')).toHaveLength(2); // one of the two fits
    expect(both.split('"secretsMasked":true')).toHaveLength(2);
    approve();
    expect(await run()).toBe("front finished");
    expect(effects).toEqual(["file_read", "file_write", "shell"]);
    expect(read[0]!.slice(0, 2)).toEqual([
      expect.stringContaining("file_read 1"),
      expect.stringContaining("file_write 2x"),
    ]);
  });

  it("leaves out the text of a memory before a result", async () => {
    const { effects, read, run, saved, approve } = askedAgent(1, "", 1, undefined, 0, 150 * 1024);
    expect(await run()).toBe(PENDING);
    const both = await saved();
    expect(both.split("z".repeat(150 * 1024))).toHaveLength(2); // one of the two fits
    expect(both.split('"memoriesWritten":[{')).toHaveLength(3);
    expect(both.split('"secretsMasked":true')).toHaveLength(2);
    approve();
    expect(await run()).toBe("front finished");
    expect(effects).toEqual(["file_read", "file_write", "shell"]);
    expect(read[0]!.slice(0, 2)).toEqual([
      expect.stringContaining("file_read 1"),
      expect.stringContaining("file_write 2x"),
    ]);
  });

  it("leaves out only the result that is too large, not the small ones beside it", async () => {
    const { effects, read, run, approve } = askedAgent(300 * 1024, "", 2);
    await run();
    approve();
    expect(await run()).toBe("front finished");
    expect(effects).toEqual(["file_read", "file_read", "file_write", "shell"]);
    expect(read[0]!.slice(0, 2)).toEqual([
      expect.stringContaining("file_read 1"),
      expect.stringContaining("file_read 2"),
    ]);
    expect(read[0]![2]).toContain("file_write was not run again");
  });

  it.each([0, 300])("still waits with a state %i bytes under the limit", async (under) => {
    const small = askedAgent(1, "x", 40);
    await small.run();
    const text = "x".repeat(LIMIT - under - (await small.savedSize()));
    const { effects, run, approve, savedSize } = askedAgent(1, text, 40);
    expect(await run()).toBe(PENDING);
    expect(await savedSize()).toBeGreaterThan(LIMIT - under - 8);
    approve();
    expect(await run()).toBe("front finished");
    expect(effects.filter((name) => name !== "file_read")).toEqual(["file_write", "shell"]);
    expect(effects).toHaveLength(42);
  });
});
