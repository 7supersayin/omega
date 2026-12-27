import type { ModelProvider, ModelRequest } from "@omega/core";
import { describe, expect, it } from "vitest";
import type { TeamWatchEvent } from "./member-watch.js";
import { type PlannedPart, watchedRun } from "./run-watch.js";

const request = (id: string, instructions: string, text = "go"): ModelRequest =>
  ({
    agent: { id, name: id, instructions, model: "claude-opus-5-6" },
    messages: [{ role: "user", content: text }],
    tools: [],
  }) as unknown as ModelRequest;

function run(answer: (request: ModelRequest) => string = () => "fine") {
  const events: TeamWatchEvent[] = [];
  const own: string[] = [];
  const plans: (readonly PlannedPart[])[] = [];
  const provider: ModelProvider = {
    id: "made-up",
    supports: ["text"],
    generate: async (asked) => {
      const content = answer(asked);
      if (content === "") throw new Error("no answer");
      return { content, usage: { inputTokens: 100, outputTokens: 20 } };
    },
  };
  const watched = watchedRun(provider, {
    watch: (event) => void events.push(event),
    own: (work, begins) => void own.push(`${work} ${begins ? "begins" : "ends"}`),
    partOf: (memberId) => (memberId === "agent-1-tax" ? "subtask-9" : undefined),
    onPlan: (parts) => void plans.push(parts),
  });
  return { watched, events, own, plans };
}

describe("what the calls of a society run tell", () => {
  it("knows when Omega plans and when it puts the answers together", async () => {
    const plan = JSON.stringify({
      mode: "society",
      subtasks: [
        { id: "1", owner: "agent-0-bugs", objective: "Look", dependsOn: [] },
        { id: "2", owner: "agent-1-tax", objective: "Join", dependsOn: ["1", 7] },
        {},
      ],
    });
    const { watched, events, own, plans } = run(({ agent }) =>
      agent.id === "society-goal-planner" ? `Here:\n${plan}` : "fine",
    );
    await watched.generate(request("society-roster-planner", "You staff a team"));
    await watched.generate(request("society-goal-planner", "You are the planner"));
    await watched.generate(request("society-synthesizer", "You merge"));
    expect(own).toEqual([
      "plans begins",
      "plans ends",
      "plans begins",
      "plans ends",
      "joins begins",
      "joins ends",
    ]);
    expect(plans).toEqual([
      [
        { id: "1", owner: "agent-0-bugs", task: "Look", after: [] },
        { id: "2", owner: "agent-1-tax", task: "Join", after: ["1"] },
        { id: "", owner: "", task: "", after: [] },
      ],
    ]);
    expect(events.map(({ kind }) => kind)).toEqual(["usage", "usage", "usage"]);
    expect(events.every((event) => event.kind === "usage" && event.of === undefined)).toBe(true);
  });

  it("gives the tokens to the member and to the part it asked for", async () => {
    const { watched, events, own } = run();
    await watched.generate(
      request(
        "worker-agent-0-bugs",
        "You are agent agent-0-bugs. Complete subtask subtask-2: look.",
      ),
    );
    await watched.generate(request("worker-agent-1-tax", "You are agent agent-1-tax."));
    expect(own).toEqual([]);
    const usage = events.filter((event) => event.kind === "usage");
    expect(usage.map(({ of }) => of)).toEqual([
      { memberId: "agent-0-bugs", partId: "subtask-2", task: "" },
      { memberId: "agent-1-tax", partId: "subtask-9", task: "" },
    ]);
    expect(usage[0]).toMatchObject({
      inputTokens: 100,
      outputTokens: 20,
      model: "claude-opus-5-6",
    });
    expect(events.filter((event) => event.kind === "asks").map(({ is }) => is)).toEqual([
      "sent",
      "over",
      "sent",
      "over",
    ]);
  });

  it.each([
    [
      "I traced these by hand and did not run any code.\n\n**1. `total()`** drops the percent.",
      "**1. `total()`** drops the percent.",
    ],
    ["From reading the code only; nothing was run. Line 33 is wrong.", "Line 33 is wrong."],
    [
      "## Shipping\n\nI traced these by hand and did not run any code. There are two defects.",
      "There are two defects.",
    ],
    ["## Shipping\n\nIt is wrong.", "## Shipping\n\nIt is wrong."],
    [
      "## Lines\n\nFrom reading the code only; nothing was run.\n\n| Function | Verdict |\n|---|---|\n| `addLine()` | wrong |\n\n### Definite defects\n\n**1. `addLine()` changes its input**\n\nMerging itself is right.",
      "`addLine()` changes its input\n\nMerging itself is right.",
    ],
    [
      "Not run, only read.\n\n### 2) The total is too low\n\nIt leaves out the percent.",
      "The total is too low\n\nIt leaves out the percent.",
    ],
    ["I did not run it.\n\n## Defects\n\nThe total is low.", "The total is low."],
    ["| a | b |\n|---|---|\n| 1 | 2 |", "| a | b |\n|---|---|\n| 1 | 2 |"],
    ["Line 33 is wrong. I did not run it.", "Line 33 is wrong. I did not run it."],
    ["I did not run any code.", "I did not run any code."],
    [
      "The tests were not run because npm is missing",
      "The tests were not run because npm is missing",
    ],
  ])("hands over the result of a member and not how it worked: %s", async (answer, result) => {
    const { watched, events } = run(() => answer);
    await watched.generate(request("worker-agent-0-bugs", "Complete subtask subtask-2: look."));
    await watched.generate(request("society-synthesizer", "You merge"));
    expect(events.filter((event) => event.kind === "result")).toMatchObject([
      { of: { memberId: "agent-0-bugs", partId: "subtask-2" }, text: result },
    ]);
  });

  it("tells who asks whom, and what", async () => {
    const { watched, events } = run(() => "Yes, before.");
    await watched.generate(
      request(
        "worker-agent-1-tax",
        "You are agent agent-1-tax, the tax of this society. Member agent-0-bugs is working on subtask subtask-2: look. agent-0-bugs asks you a question. Answer it directly from your expertise and your work in this society; say plainly what you do not know.",
        "QUESTION FROM agent-0-bugs:\nBefore or after?\n\nCONTEXT FROM agent-0-bugs:\na file",
      ),
    );
    const talk = events.filter((event) => event.kind === "ask" || event.kind === "ask-end");
    expect(talk).toMatchObject([
      {
        kind: "ask",
        of: { memberId: "agent-0-bugs" },
        to: "agent-1-tax",
        question: "Before or after?",
      },
      { kind: "ask-end", of: { memberId: "agent-0-bugs" }, ok: true, reply: "Yes, before." },
    ]);
  });

  it("closes what a failed call had begun, and leaves the error as it is", async () => {
    const { watched, own, events } = run(() => "");
    await expect(watched.generate(request("society-synthesizer", "You merge"))).rejects.toThrow(
      "no answer",
    );
    await expect(watched.generate(request("worker-agent-0-bugs", "x"))).rejects.toThrow(
      "no answer",
    );
    expect(own).toEqual(["joins begins", "joins ends"]);
    expect(events.filter((event) => event.kind === "asks").map(({ is }) => is)).toEqual([
      "sent",
      "over",
    ]);
  });

  it("changes nothing when the screen breaks", async () => {
    const broken = (): never => {
      throw new Error("the screen is gone");
    };
    const provider: ModelProvider = {
      id: "made-up",
      supports: ["text"],
      generate: async () => ({ content: "fine" }),
    };
    const watched = watchedRun(provider, {
      watch: broken,
      own: broken,
      partOf: broken,
      onPlan: broken,
    });
    await expect(watched.generate(request("worker-agent-0-bugs", "x"))).resolves.toMatchObject({
      content: "fine",
    });
  });
});
