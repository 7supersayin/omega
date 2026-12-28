/** The next agent of a team reads why the one before it was stopped; the graph and the answers stay as they are. */
import { describe, expect, it } from "vitest";
import {
  AgentWorkflowRunner,
  createAgentFlow,
  createOmega,
  defineTeam,
  type AgentSpec,
  type AgentWorkflow,
  type AgentWorkflowNode,
  type JsonObject,
  type ModelRequest,
} from "./index.js";
import { keepsLooking, watcher, watching } from "./no-progress.fixture.js";
import { functionModel } from "./testing.js";

const WHY =
  "Watcher did not finish. The run was stopped before it finished: the model made the same look call 16 times and learned nothing new from it.";
const writer: AgentSpec = { id: "writer", name: "Writer", instructions: "Write.", model: "writes" };
const ask = (content: unknown): string =>
  typeof content === "string" ? content : JSON.stringify(content);

/** A runtime whose first agent keeps looking, and what the agent after it reads. */
function twoAgents(say: string, calls = 1000) {
  const read: string[] = [];
  const writes = functionModel({
    id: "writes",
    respond: (request) => {
      read.push(ask(request.messages.filter((message) => message.role === "user").at(-1)!.content));
      return "The report.";
    },
  });
  const { runtime, contextManager } = watching(keepsLooking(calls, say), () => ({
    door: "closed",
  }));
  runtime.providers.register(writes);
  return { read, runtime, contextManager };
}

async function teamRun(
  handoff: "previous" | "input-and-previous" | "transcript",
  say: string,
  calls = 1000,
) {
  const { read, runtime } = twoAgents(say, calls);
  const team = defineTeam({ name: "Door report", agents: [watcher, writer], handoff });
  const graph = JSON.stringify(team);
  const run = await new AgentWorkflowRunner({ runtime, agents: [watcher, writer] }).run(team, {
    input: "Report on the door.",
  });
  expect(JSON.stringify(team)).toBe(graph);
  return { read, run };
}

describe("a team whose first agent was stopped", () => {
  it.each([
    ["previous", "", WHY],
    ["previous", "I am still looking.", `I am still looking.\n\n${WHY}`],
    [
      "input-and-previous",
      "I am still looking.",
      `Original request:\nReport on the door.\n\nWatcher answered:\nI am still looking.\n\n${WHY}`,
    ],
    ["transcript", "", `Original request:\nReport on the door.\n\nWatcher answered:\n\n\n${WHY}`],
  ] as const)("tells the next one why, handing on %s with %j", async (handoff, say, input) => {
    const { read, run } = await teamRun(handoff, say);
    expect(read).toEqual([input]);
    expect(run.status).toBe("succeeded");
    expect(ask(run.output)).toContain("The report.");
    const first = run.steps.find((step) => step.nodeId === "agent_1_watcher")!.output as JsonObject;
    expect(first.content).toBe(say);
    expect(first.noProgress).toMatchObject({ repeatedCall: { toolName: "look", times: 16 } });
  });

  it("adds nothing when the first one answers", async () => {
    const { read, run } = await teamRun("previous", "", 2);
    expect(read).toEqual(["Looked 2 times."]);
    expect(JSON.stringify(run)).not.toContain("noProgress");
  });
});

describe("a team whose first agent was asked for its last answer by the host, and gave none", () => {
  it("fails there with the reason, and the next one does not run", async () => {
    const looks = keepsLooking(1000, "I am still looking.");
    // Also when it has no tools any more.
    const model = {
      ...looks,
      generate: (request: ModelRequest) => looks.generate({ ...request, toolChoice: "auto" }),
    };
    const { runtime } = watching(model, () => ({ door: "closed" }));
    const read: string[] = [];
    runtime.providers.register(
      functionModel({ id: "writes", respond: (request) => (read.push(ask(request)), "A report.") }),
    );
    const run = runtime.run.bind(runtime);
    let steps = 0;
    const stop = { action: "finalize", reason: "no_progress" } as const;
    runtime.run = (agent, input, options) =>
      run(agent, input, {
        ...options,
        onToolResult: () => ((steps += 1) < 5 ? undefined : stop),
      });
    const team = defineTeam({ name: "Door report", agents: [watcher, writer] });
    const result = await new AgentWorkflowRunner({ runtime, agents: [watcher, writer] }).run(team, {
      input: "Report on the door.",
    });
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result)).toContain("the model made the same look call 5 times");
    expect(read).toEqual([]);
  });
});

describe("an agent flow whose first agent was stopped", () => {
  const other: AgentSpec = { ...writer, id: "other", name: "Other" };
  const flowRun = async (flow: string, say: string) => {
    const { read, runtime, contextManager } = twoAgents(say);
    const app = createOmega({
      providers: runtime.providers,
      tools: runtime.tools,
      agents: [watcher, writer, other],
      contextManager,
      maxTurns: 100,
    });
    const result = await createAgentFlow({ app, flow }).run({ input: "Report on the door." });
    return { read, result };
  };

  it.each([
    ["", `watcher${WHY.slice("Watcher".length)}`],
    ["I am still looking.", `I am still looking.\n\nwatcher${WHY.slice("Watcher".length)}`],
  ])("tells the next step why, after %j", async (say, input) => {
    const { read, result } = await flowRun("watcher -> writer", say);
    expect(read).toEqual([input]);
    expect(result.status).toBe("succeeded");
  });

  it("tells the step after a parallel one which of its agents was stopped", async () => {
    const { read } = await flowRun("watcher, other -> writer", "I am still looking.");
    expect(read).toHaveLength(2);
    expect(read[1]).toContain('"I am still looking."');
    expect(read[1]).toContain('"The report."');
    expect(read[1]!.endsWith(`\n\nwatcher${WHY.slice("Watcher".length)}`)).toBe(true);
    expect(read[1]!.split("did not finish")).toHaveLength(2);
  });
});

describe("a workflow whose first agent was stopped", () => {
  const first: AgentWorkflowNode = {
    id: "first",
    kind: "agent",
    label: "Watcher",
    config: { agentId: "watcher" },
  };
  const second = (more: object): AgentWorkflowNode => ({
    id: "second",
    kind: "agent",
    ...more,
    config: { agentId: "writer", ...(more as AgentWorkflowNode).config },
  });
  const between = (
    config: JsonObject,
    id = "between",
    kind: AgentWorkflowNode["kind"] = "output",
  ): AgentWorkflowNode => ({ id, kind, config });
  const workflowRun = async (nodes: AgentWorkflowNode[], say = "I am still looking.") => {
    const { read, runtime } = twoAgents(say);
    const workflow: AgentWorkflow = {
      id: "door",
      name: "Door",
      version: "1",
      entryNodeIds: ["first"],
      nodes,
      edges: nodes
        .slice(1)
        .map((node, index) => ({ id: `edge_${index}`, source: nodes[index]!.id, target: node.id })),
    };
    const run = await new AgentWorkflowRunner({ runtime, agents: [watcher, writer] }).run(
      workflow,
      { input: "Report on the door." },
    );
    expect(run.status).toBe("succeeded");
    return { read, run };
  };
  const told = `I am still looking.\n\n${WHY}`;

  it.each<[string, AgentWorkflowNode[], string]>([
    [
      "a template",
      [first, second({ config: { input: "Answer: {{nodes.first.content}}" } })],
      `Answer: ${told}`,
    ],
    [
      "a field of the answer it should have given",
      [first, second({ config: { input: "Door: {{nodes.first.content.state}}" } })],
      `Door: \n\n${WHY}`,
    ],
    ["a path", [first, second({ config: { inputFrom: "$.nodes.first.content" } })], told],
    [
      "an output step's template",
      [
        first,
        between({ input: "{{nodes.first.content}}" }),
        second({ config: { inputFrom: "nodes.between" } }),
      ],
      told,
    ],
    [
      "an output step's edge",
      [first, between({ inputFrom: "nodes.first.content" }), second({})],
      told,
    ],
    [
      "two output steps",
      [
        first,
        between({ input: { said: "{{nodes.first.content}}" } }),
        between({ inputFrom: "nodes.between" }, "again"),
        second({ config: { input: "{{nodes.again.said}}" } }),
      ],
      told,
    ],
    [
      "a decision step's edge",
      [
        first,
        between({ inputFrom: "nodes.first.content" }),
        between({}, "choose", "decision"),
        second({}),
      ],
      told,
    ],
    [
      "two output steps, both with the same text",
      [
        first,
        between({ inputFrom: "nodes.first.content" }),
        between({ inputFrom: "nodes.first.content" }, "again"),
        second({ config: { input: "{{nodes.between}} {{nodes.again}}" } }),
      ],
      `I am still looking. ${told}`,
    ],
    [
      "the text of an output step that hands on the record",
      [first, between({}), second({ config: { inputFrom: "nodes.between.content" } })],
      told,
    ],
    [
      "an output step it asks for another field first",
      [
        first,
        between({}),
        second({ config: { input: "{{nodes.between.missing}}: {{nodes.between.content}}" } }),
      ],
      `: ${told}`,
    ],
  ])("tells the agent that reads it through %s", async (_through, nodes, input) => {
    const { read, run } = await workflowRun(nodes);
    expect(read).toEqual([input]);
    expect((run.steps.find((step) => step.nodeId === "first")!.output as JsonObject).content).toBe(
      "I am still looking.",
    );
  });

  it.each<[string, AgentWorkflowNode[]]>([
    ["itself", [second({ config: { input: "{{nodes.first.content}} {{nodes.third.content}}" } })]],
    [
      "through one output step",
      [
        between({ input: "{{nodes.first.content}} {{nodes.third.content}}" }),
        second({ config: { inputFrom: "nodes.between" } }),
      ],
    ],
  ])("names two stopped agents in the order it reads them %s", async (_how, readers) => {
    const { read } = await workflowRun([
      first,
      { ...first, id: "third", label: "Guard" },
      ...readers,
    ]);
    const reasons = read[0]!.split("\n\n").slice(1);
    expect(reasons.map((reason) => reason.split(" ", 1)[0])).toEqual(["Watcher", "Guard"]);
  });

  it("follows a very long row of steps back to the agent", async () => {
    // Nothing takes the edges to the row, as running it would take a minute: only its settings are read.
    const id = (index: number) => (index === 0 ? "first" : `row_${index}`);
    const row = Array.from({ length: 5000 }, (_, index) =>
      between({ inputFrom: `nodes.${id(index)}.content` }, id(index + 1)),
    );
    const { read, runtime } = twoAgents("I am still looking.");
    const nodes = [
      first,
      second({ config: { inputFrom: `nodes.${id(row.length)}.content` } }),
      ...row,
    ];
    const workflow: AgentWorkflow = {
      id: "door",
      name: "Door",
      version: "1",
      entryNodeIds: ["first"],
      nodes,
      edges: nodes.slice(1).map((node) => ({
        id: `to_${node.id}`,
        source: "first",
        target: node.id,
        ...(node.id === "second" ? {} : { condition: { equals: "never" } }),
      })),
    };
    const run = await new AgentWorkflowRunner({ runtime, agents: [watcher, writer] }).run(
      workflow,
      { input: "Report on the door." },
    );
    expect(run.status).toBe("succeeded");
    expect(read).toEqual([WHY]);
  });

  it("keeps the content parts of the input and adds the reason as one more", async () => {
    const input = [
      { type: "text", text: "It said:" },
      { type: "text", text: "{{nodes.first.content}}" },
    ];
    const { read } = await workflowRun([first, second({ config: { input } })]);
    expect(JSON.parse(read[0]!)).toEqual([
      { type: "text", text: "It said:" },
      { type: "text", text: "I am still looking." },
      { type: "text", text: WHY },
    ]);
  });

  it("tells it through a reducer of the texts", async () => {
    const { read } = await workflowRun([first, second({ reduce: { content: "last" } })]);
    expect(read).toEqual([`${JSON.stringify({ content: "I am still looking." })}\n\n${WHY}`]);
  });

  it("says it once when the agent reads the whole record, which has the reason in it", async () => {
    const { read } = await workflowRun([first, second({})]);
    expect(read[0]!.split("made the same look call 16 times")).toHaveLength(2);
    expect(read[0]).not.toContain("did not finish");
  });

  it("adds nothing for a way to the agent that was not taken", async () => {
    const { runtime, read } = twoAgents("I am still looking.");
    const workflow: AgentWorkflow = {
      id: "ways",
      name: "Ways",
      version: "1",
      entryNodeIds: ["first"],
      nodes: [
        first,
        between({ inputFrom: "nodes.first.content" }, "quotes"),
        between({ input: "Go on." }, "moves_on"),
        second({}),
      ],
      edges: [
        { id: "a", source: "first", target: "quotes" },
        { id: "b", source: "first", target: "moves_on" },
        { id: "c", source: "quotes", target: "second", condition: { equals: "never" } },
        { id: "d", source: "moves_on", target: "second" },
      ],
    };
    const run = await new AgentWorkflowRunner({ runtime, agents: [watcher, writer] }).run(
      workflow,
      { input: "Report on the door." },
    );
    expect(run.status).toBe("succeeded");
    expect(read).toEqual(["Go on."]);
  });

  it("leaves a step alone whose own output has an empty field of that name", async () => {
    const { runtime, read } = twoAgents("", 2);
    const workflow: AgentWorkflow = {
      id: "own",
      name: "Own",
      version: "1",
      entryNodeIds: ["first"],
      nodes: [
        { id: "first", kind: "input", config: { input: { content: "Hi.", noProgress: null } } },
        second({ config: { inputFrom: "nodes.first.content" } }),
      ],
      edges: [{ id: "edge", source: "first", target: "second" }],
    };
    const run = await new AgentWorkflowRunner({ runtime, agents: [writer] }).run(workflow, {
      input: "x",
    });
    expect(run.status).toBe("succeeded");
    expect(read).toEqual(["Hi."]);
  });
});
