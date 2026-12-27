/**
 * A helper inside a helper that has no journal of its own: when the inner one waits for a person, its wait is saved with the
 * outer one's, so the approval is used, no finished step runs again, and the app sets nothing for it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentTool } from "./agent-as-tool.js";
import { InMemoryOmegaDurableTaskJournalStore } from "./durable-task-journal-store.js";
import { createOmega, runAgent } from "./framework.js";
import { ToolSuspension, suspendableTool } from "./tool-suspension.js";
import type { RuntimePendingToolTurn } from "./runtime.js";
import type { JsonObject, Message, ModelProvider, ToolCall, ToolDefinition } from "./types.js";

type Reply = readonly (readonly [tool: string, item: string])[];
const PENDING = "Approval pending";

/** The world outside: what ran, what a person was asked and what they said. A new start of the program keeps only this. */
class World {
  readonly ran: string[] = [];
  readonly asked: string[] = [];
  readonly said = new Map<string, boolean>();
  /** What a person put in the place of the item they approved. */
  readonly changed = new Map<string, string>();
  readonly read = new Map<string, string[]>();

  readonly approveTool = (request: {
    readonly toolName: string;
    readonly arguments: JsonObject;
  }) => {
    const item = String(request.arguments.item);
    const said = this.said.get(item);
    if (said === undefined) {
      this.asked.push(item);
      throw new Error(PENDING);
    }
    if (!said) return { approved: false, reason: "Not this one." };
    const changed = this.changed.get(item);
    return { approved: true, ...(changed === undefined ? {} : { arguments: { item: changed } }) };
  };

  tool(name: string, waits: boolean): ToolDefinition {
    return {
      name,
      description: name,
      inputSchema: { type: "object" },
      annotations: { approval: { mode: waits ? "always" : "never" } },
      execute: ({ item }) => {
        this.ran.push(String(item));
        if (String(item).startsWith("bad")) throw new Error(`${String(item)} got lost`);
        return { done: String(item), time: this.ran.filter((ran) => ran === item).length };
      },
    };
  }

  /** A model that gives `replies` one after another by what the conversation holds, then ends. */
  model(who: string, replies: readonly Reply[]): ModelProvider {
    return {
      id: `${who}-model`,
      supports: ["text"],
      generate: async ({ messages }) => {
        const answers = messages.filter(({ role }) => role === "tool");
        let done = 0;
        for (const [turn, reply] of replies.entries()) {
          if (answers.length === done)
            return {
              content: "",
              toolCalls: reply.map(
                ([name, item], place): ToolCall => ({
                  id: `${who}-${turn}-${place}`,
                  name,
                  arguments: { item },
                }),
              ),
            };
          done += reply.length;
        }
        this.read.set(
          who,
          answers.map(({ content }: Message) => String(content)),
        );
        return { content: `${who} is done` };
      },
    };
  }

  helper(
    name: string,
    replies: readonly Reply[],
    more: readonly ToolDefinition[] = [],
    own = false,
    /** A text that a guardrail of the helper stops in the arguments of a call. */
    stops?: string,
  ) {
    return createAgentTool({
      name,
      description: name,
      agent: {
        id: name,
        name,
        model: `${name}-model`,
        instructions: "Work.",
        memory: false,
        tools: [this.tool("step", false), this.tool("gate", true), ...more],
        ...(stops === undefined
          ? {}
          : { guardrails: [{ id: "words", description: "words", severity: "block" as const }] }),
      },
      inputSchema: { type: "object", properties: { item: { type: "string" } } },
      mapInput: ({ item }) => String(item),
      selectOutput: ({ content }) => ({ said: String(content) }),
      annotations: { approval: { mode: "never" } },
      options: {
        providers: [this.model(name, replies)],
        autoTracing: false,
        approveTool: this.approveTool,
        ...(stops === undefined
          ? {}
          : {
              guardrailChecks: [
                {
                  id: "words",
                  stages: ["tool_call" as const],
                  check: (value: unknown) =>
                    JSON.stringify(value).includes(stops)
                      ? { action: "block" as const, reason: "not these words" }
                      : { action: "pass" as const },
                },
              ],
            }),
        ...(own
          ? { journal: { store: new InMemoryOmegaDurableTaskJournalStore(), runId: name } }
          : {}),
      },
    });
  }
}

const INNER: Reply = [
  ["step", "c"],
  ["gate", "k"],
  ["step", "d"],
];

/** Runs `go` until it ends; at each wait `decide` gives the next answers and every part of the program is made anew. */
async function untilItEnds(
  world: World,
  go: (
    store: InMemoryOmegaDurableTaskJournalStore,
    turn: RuntimePendingToolTurn | undefined,
    onPending: (turn: RuntimePendingToolTurn) => void,
  ) => Promise<unknown>,
  decide: readonly Readonly<Record<string, boolean>>[],
  between: (store: InMemoryOmegaDurableTaskJournalStore) => Promise<void> = async () => {},
): Promise<number> {
  const store = new InMemoryOmegaDurableTaskJournalStore();
  let saved: RuntimePendingToolTurn | undefined;
  for (let waits = 0; ; waits += 1) {
    try {
      await go(store, saved, (turn) => {
        saved = JSON.parse(
          JSON.stringify({ index: turn.index, messages: turn.messages }),
        ) as RuntimePendingToolTurn;
      });
      return waits;
    } catch (error) {
      if (!(error as Error).message.includes(PENDING) || decide[waits] === undefined) throw error;
      for (const [item, yes] of Object.entries(decide[waits]!)) world.said.set(item, yes);
      await between(store);
    }
  }
}

/** A run that calls one tool, `outer`, made anew at each start. */
const calls = (world: World, outer: () => ToolDefinition, times = 1) =>
  ((store, turn, onPending) =>
    runAgent(
      {
        id: "front",
        name: "Front",
        model: "front-model",
        instructions: "Call.",
        memory: false,
        tools: [outer()],
      },
      { input: "go", sessionId: "s" },
      {
        providers: [
          world.model("front", [
            Array.from({ length: times }, (_, place) => ["outer", `go ${place}`] as const),
          ]),
        ],
        autoTracing: false,
        run: {
          journal: { store, runId: "front" },
          onToolApprovalPending: onPending,
          ...(turn === undefined ? {} : { pendingToolTurn: turn }),
        },
      },
    )) satisfies Parameters<typeof untilItEnds>[1];

/** Writes what the front run saved again, as `change` leaves it. */
const rewrite = async (
  store: InMemoryOmegaDurableTaskJournalStore,
  change: (metadata: JsonObject) => JsonObject,
): Promise<void> => {
  const records = await store.list({ taskId: "front" });
  await store.prune({ taskId: "front", terminalOnly: false }); // a store takes no second end of a step
  for (const { fingerprint: _old, metadata, ...record } of records)
    await store.save({ ...record, metadata: change(structuredClone(metadata ?? {})) });
};

/** The waits in the store, as a version before this one saved them: without the log of the turn. */
const asSavedBefore = (store: InMemoryOmegaDurableTaskJournalStore): Promise<void> => {
  const forget = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Object.hasOwn(value, "pendingToolTurn")) delete (value as JsonObject).calls;
    Object.values(value).forEach(forget);
  };
  return rewrite(store, (metadata) => {
    forget(metadata);
    return metadata;
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** An app whose agent `front` asks `back`, and whose agent `asker` asks it too. */
const askingApp = (
  world: World,
  back: { readonly replies: readonly Reply[]; readonly tools?: readonly ToolDefinition[] },
) => {
  const front: Reply = [["ask_agent", ""]];
  const asking = (provider: ModelProvider): ModelProvider => ({
    ...provider,
    generate: async (request) => {
      const reply = await provider.generate(request);
      return {
        ...reply,
        ...(reply.toolCalls === undefined
          ? {}
          : {
              toolCalls: reply.toolCalls.map((call) =>
                call.name === "ask_agent"
                  ? { ...call, arguments: { agent: "back", request: "go" } }
                  : call,
              ),
            }),
      };
    },
  });
  return createOmega({
    autoTracing: false,
    approveTool: world.approveTool,
    providers: [
      asking(world.model("front", [front])),
      asking(world.model("back", back.replies)),
      asking(
        world.model("asker", [
          [
            ["step", "p"],
            ["ask_agent", ""],
            ["gate", "g"],
          ],
        ]),
      ),
    ],
    tools: [world.tool("step", false), world.tool("gate", true), ...(back.tools ?? [])],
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
        tools: ["step", "gate", ...(back.tools ?? []).map(({ name }) => name)],
      },
      {
        id: "asker",
        name: "Asker",
        model: "asker-model",
        instructions: "Ask.",
        memory: false,
        tools: ["step", "gate"],
      },
    ],
  });
};

/** A run of `front`, made anew at each start. */
const asks = (world: World, back: Parameters<typeof askingApp>[1]) =>
  ((store, turn, onPending) =>
    askingApp(world, back).run(
      "front",
      { input: "go", sessionId: "s" },
      {
        journal: { store, runId: "front" },
        onToolApprovalPending: onPending,
        ...(turn === undefined ? {} : { pendingToolTurn: turn }),
      },
    )) satisfies Parameters<typeof untilItEnds>[1];

describe("a helper inside a helper without a journal", () => {
  const nested = (world: World, replies: readonly Reply[], inner: readonly Reply[] = [INNER]) =>
    calls(world, () => world.helper("outer", replies, [world.helper("inner", inner)]));

  it.each<[string, readonly Reply[], readonly Readonly<Record<string, boolean>>[], string[]]>([
    [
      "asks alone",
      [
        [
          ["step", "a"],
          ["inner", "go"],
          ["step", "b"],
        ],
      ],
      [{ k: true }],
      ["a", "c", "k", "d", "b"],
    ],
    [
      "asks beside the outer one, both answers at once",
      [
        [
          ["step", "a"],
          ["inner", "go"],
          ["gate", "g"],
        ],
      ],
      [{ k: true, g: true }],
      ["a", "c", "k", "d", "g"],
    ],
    [
      "asks beside the outer one, one answer after the other",
      [
        [
          ["step", "a"],
          ["inner", "go"],
          ["gate", "g"],
        ],
      ],
      [{ k: true }, { g: true }],
      ["a", "c", "k", "d", "g"],
    ],
    [
      "asks behind the outer one",
      [
        [
          ["step", "a"],
          ["gate", "g"],
          ["inner", "go"],
        ],
      ],
      [{ g: true }, { k: true }],
      ["a", "g", "c", "k", "d"],
    ],
    [
      "asks in a later reply",
      [
        [
          ["step", "a"],
          ["gate", "g"],
        ],
        [
          ["inner", "go"],
          ["step", "b"],
        ],
      ],
      [{ g: true }, { k: true }],
      ["a", "g", "c", "k", "d", "b"],
    ],
  ])("%s: each step runs once, and the approval is used", async (_name, replies, decide, ran) => {
    const world = new World();
    expect(await untilItEnds(world, nested(world, replies), decide)).toBe(decide.length);
    expect(world.ran).toEqual(ran);
    expect(world.read.get("outer")!.join()).toContain('{"said":"inner is done"}');
    expect(world.read.get("inner")).toEqual([
      '{"done":"c","time":1}',
      '{"done":"k","time":1}',
      '{"done":"d","time":1}',
    ]);
  });

  it("reads a no, and goes on behind it", async () => {
    const world = new World();
    await untilItEnds(
      world,
      nested(world, [
        [
          ["step", "a"],
          ["inner", "go"],
          ["gate", "g"],
        ],
      ]),
      [{ k: false, g: true }],
    );
    expect(world.ran).toEqual(["a", "c", "d", "g"]);
    expect(world.read.get("inner")![1]).toContain("Not this one.");
    expect(world.read.get("outer")![1]).toBe('{"said":"inner is done"}');
  });

  it("waits again at its second question, with what it had done", async () => {
    const world = new World();
    const twice: Reply = [
      ["step", "c"],
      ["gate", "k"],
      ["step", "d"],
      ["gate", "l"],
    ];
    const waits = await untilItEnds(
      world,
      nested(
        world,
        [
          [
            ["step", "a"],
            ["inner", "go"],
          ],
        ],
        [twice],
      ),
      [{ k: true }, { l: true }],
    );
    expect([waits, ...world.ran]).toEqual([2, "a", "c", "k", "d", "l"]);
  });

  it("keeps two calls of the same helper apart", async () => {
    const world = new World();
    await untilItEnds(
      world,
      calls(
        world,
        () =>
          world.helper(
            "outer",
            [
              [
                ["inner", "go"],
                ["inner", "go"],
                ["gate", "g"],
              ],
            ],
            [world.helper("inner", [INNER])],
          ),
        2,
      ),
      [{ k: true }, { g: true }],
    );
    // Four runs of the inner helper, each with its own steps, and two of the outer one.
    expect(world.ran.toSorted().join("")).toBe("ccccddddggkkkk");
  });

  it("waits three helpers deep", async () => {
    const world = new World();
    const deep = calls(world, () =>
      world.helper(
        "outer",
        [
          [
            ["step", "a"],
            ["middle", "go"],
            ["step", "b"],
          ],
        ],
        [
          world.helper(
            "middle",
            [
              [
                ["step", "m"],
                ["inner", "go"],
                ["step", "n"],
              ],
            ],
            [world.helper("inner", [INNER])],
          ),
        ],
      ),
    );
    await untilItEnds(world, deep, [{ k: true }]);
    expect(world.ran.join("")).toBe("amckdnb");
  });

  it("lets a tool of the app that pauses the run go on where it was", async () => {
    const world = new World();
    const form = suspendableTool<ToolDefinition>({
      name: "form",
      description: "form",
      inputSchema: { type: "object" },
      annotations: { approval: { mode: "never" } },
      execute: (_input, context) => {
        world.ran.push(
          context.suspended === undefined
            ? "opened"
            : `sent page ${String(context.suspended.page)}`,
        );
        if (context.suspended === undefined)
          throw new ToolSuspension({ page: 2 }, new Error(PENDING));
        return { sent: true };
      },
    });
    await untilItEnds(
      world,
      calls(world, () =>
        world.helper(
          "outer",
          [
            [
              ["step", "a"],
              ["form", "x"],
            ],
          ],
          [form],
        ),
      ),
      [{}],
    );
    expect(world.ran).toEqual(["a", "opened", "sent page 2"]);
  });

  it("does not start over when the saved wait does not fit its call any more", async () => {
    const world = new World();
    const changed = (store: InMemoryOmegaDurableTaskJournalStore): Promise<void> =>
      rewrite(store, (metadata) => {
        const { calls } = metadata.toolSuspension as unknown as {
          readonly calls: { waiting?: { argumentsDigest: string } }[];
        };
        for (const { waiting } of calls)
          if (waiting !== undefined) waiting.argumentsDigest = "sha256:0";
        return metadata;
      });
    await untilItEnds(
      world,
      nested(world, [
        [
          ["step", "a"],
          ["inner", "go"],
          ["step", "b"],
        ],
      ]),
      [{ k: true }],
      changed,
    );
    expect(world.ran).toEqual(["a", "c", "b"]);
    expect(world.read.get("outer")![1]).toContain("inner was not run again");
  });

  describe("saved by an earlier version", () => {
    const told = () => vi.spyOn(process.stderr, "write").mockReturnValue(true);

    /** Runs `go` with an inner helper as that version left it: its call failed when it asked, and so does not wait. */
    const asLeft = async (
      world: World,
      inner: readonly Reply[],
      go: (inner: ToolDefinition) => Parameters<typeof untilItEnds>[1],
      decide: Parameters<typeof untilItEnds>[2],
    ): Promise<number> => {
      let before = true;
      return await untilItEnds(
        world,
        (...run) => {
          const now = world.helper("inner", inner);
          // A context without the runtime's mark that a call can wait.
          const then: ToolDefinition = {
            ...now,
            execute: (input, context) =>
              now.execute(input, Object.fromEntries(Object.entries(context)) as typeof context),
          };
          return go(before ? then : now)(...run);
        },
        decide,
        async (store) => {
          if (before) await asSavedBefore(store);
          before = false;
        },
      );
    };
    const around: Reply = [
      ["step", "a"],
      ["inner", "go"],
      ["step", "b"],
      ["gate", "g"],
    ];
    const inHelper = (world: World, replies: readonly Reply[]) => (inner: ToolDefinition) =>
      calls(world, () => world.helper("outer", replies, [inner]));
    const inAskedAgent = (world: World, replies: readonly Reply[]) => (inner: ToolDefinition) =>
      asks(world, { replies, tools: [inner] });
    const LOOK_FIRST =
      /inner was not run again: the agent behind it may already have done some of its steps .* Check what it changed before you repeat anything/u;

    describe.each([
      ["a helper", inHelper],
      ["an asked agent", inAskedAgent],
    ])("in %s", (_name, within) => {
      it.each<[string, readonly Reply[], boolean, string]>([
        ["had asked a person", [INNER], false, "acbg"],
        ["had finished and asked nobody", [[["step", "c"]]], false, "acbg"],
        ["had done its approved step", [INNER], true, "ackdbg"],
      ])("does not start an inner helper over that %s", async (_state, inner, approved, ran) => {
        const world = new World(),
          log = told();
        if (approved) world.said.set("k", true);
        await asLeft(world, inner, within(world, [around]), [{ k: true, g: true }]);
        expect(world.ran.join("")).toBe(ran);
        const read = world.read.get("outer") ?? world.read.get("back")!;
        expect(read[1]).toMatch(LOOK_FIRST);
        expect(log.mock.calls.map(([line]) => String(line))).toEqual([
          expect.stringMatching(
            /^Omega: inner was not started again\. .*earlier version.* you have to be asked for it again\.\n$/u,
          ),
        ]);
      });

      it("asks again when the model calls the inner helper anew, and then does the step", async () => {
        const world = new World();
        told();
        const replies: readonly Reply[] = [around, [["inner", "go"]]];
        const waits = await asLeft(world, [INNER], within(world, replies), [
          { g: true },
          { k: true },
        ]);
        expect(waits).toBe(2);
        expect(world.ran.join("")).toBe("acbgckd");
        expect(world.asked.filter((item) => item === "k").length).toBeGreaterThan(1);
        const read = world.read.get("outer") ?? world.read.get("back")!;
        expect(read[4]).toBe('{"said":"inner is done"}');
      });
    });

    it("does not run it again when the outer helper has a journal of its own", async () => {
      const world = new World(),
        log = told();
      const outer = new Map<string, ToolDefinition>();
      const kept = () =>
        outer.get("outer") ??
        outer
          .set(
            "outer",
            world.helper(
              "outer",
              [
                [
                  ["step", "a"],
                  ["inner", "go"],
                  ["gate", "g"],
                ],
              ],
              [world.helper("inner", [INNER], [], true)],
              true,
            ),
          )
          .get("outer")!;
      await untilItEnds(world, calls(world, kept), [{ k: true }, { g: true }], asSavedBefore);
      expect(world.ran.join("")).toBe("ackdg");
      expect(log).not.toHaveBeenCalled();
    });
  });
});

describe("ask_agent and helpers together, without a journal of their own", () => {
  it("an asked agent waits for the helper it calls, and uses the approval", async () => {
    const world = new World();
    const back = () => ({
      replies: [
        [
          ["step", "a"],
          ["inner", "go"],
          ["gate", "g"],
        ],
      ] satisfies Reply[],
      tools: [world.helper("inner", [INNER])],
    });
    const waits = await untilItEnds(world, (...run) => asks(world, back())(...run), [
      { k: true },
      { g: true },
    ]);
    expect([waits, ...world.ran]).toEqual([2, "a", "c", "k", "d", "g"]);
    expect(world.read.get("back")![1]).toBe('{"said":"inner is done"}');
  });

  it("a helper waits for the agent it asks, and uses the approval", async () => {
    const world = new World();
    const make = (): ToolDefinition => {
      const inside = askingApp(world, { replies: [INNER] });
      return createAgentTool({
        name: "outer",
        description: "outer",
        app: inside,
        agentId: "asker",
        inputSchema: { type: "object" },
        mapInput: () => "go",
        selectOutput: ({ content }) => ({ said: String(content) }),
        annotations: { approval: { mode: "never" } },
      });
    };
    const waits = await untilItEnds(world, calls(world, make), [{ k: true }, { g: true }]);
    expect([waits, ...world.ran]).toEqual([2, "p", "c", "k", "d", "g"]);
    expect(world.read.get("asker")![1]).toContain("back is done");
  });

  it("an asked agent goes on as before when its caller cannot wait", async () => {
    const world = new World();
    const inside = askingApp(world, {
      replies: [
        [
          ["step", "a"],
          ["inner", "go"],
          ["step", "b"],
        ],
      ],
      tools: [world.helper("inner", [INNER])],
    });
    await inside.run("front", { input: "go", sessionId: "s" });
    expect(world.ran.join("")).toBe("acb");
    expect(world.read.get("back")![1]).toContain("Agent tool failed.");
  });
});

it("saves no arguments that a person changed and a guardrail then stopped", async () => {
  const world = new World();
  world.changed.set("k", "words that are blocked");
  const replies: readonly Reply[] = [
    [
      ["gate", "k"],
      ["gate", "l"],
    ],
  ];
  const saved: string[] = [];
  await untilItEnds(
    world,
    calls(world, () => world.helper("outer", replies, [], false, "that are blocked")),
    [{ k: true }, { l: true }],
    async (store) => {
      saved.push(JSON.stringify(await store.list({ taskId: "front" })));
    },
  );
  expect(world.ran).toEqual(["l"]);
  expect(world.read.get("outer")![0]).toContain("not these words");
  expect(saved).toHaveLength(2);
  expect(saved[1]).toContain("not these words"); // the wait after the stopped call
  expect(saved.join()).not.toContain("that are blocked");
});

describe("steps that failed before a wait that an earlier version saved", () => {
  // 1.12 keeps such a step in the agent's journal as failed, with what the model read.
  const replies: readonly Reply[] = [
    [
      ["step", "bad a"],
      ["gate", "k"],
      ["step", "bad b"],
      ["gate", "l"],
    ],
  ];
  const kept = (world: World, own: boolean) => {
    const outer = world.helper("outer", replies, [], own);
    return calls(world, () => outer);
  };

  it.each<[string, string, (world: World) => Parameters<typeof untilItEnds>[1]]>([
    ["a helper", "its own", (world) => kept(world, true)],
    ["a helper", "the default", (world) => kept(world, false)],
    ["an asked agent", "the default", (world) => asks(world, { replies })],
  ])("%s with %s journal reads them as they were and goes on", async (_who, journal, go) => {
    const folder = mkdtempSync(path.join(tmpdir(), "omega-nested-wait-"));
    if (journal === "the default") vi.stubEnv("OMEGA_TOOL_JOURNAL_DIR", folder);
    try {
      const world = new World();
      const waits = await untilItEnds(world, go(world), [{ k: true }, { l: true }], asSavedBefore);
      expect([waits, ...world.ran]).toEqual([2, "bad a", "k", "bad b", "l"]);
      const [read] = [world.read.get("outer") ?? world.read.get("back")!];
      expect(read[0]).toContain("bad a got lost");
      expect(read[1]).toBe('{"done":"k","time":1}');
      expect(read[2]).toContain("bad b got lost");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
