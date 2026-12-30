import { expect, it } from "vitest";
import type { JsonObject, Message } from "@omega/core";
import {
  asksAPlanForMany,
  insteadOfAPlan,
  isHandedBack,
  judgePlans,
  planHasRun,
  planRuns,
  wantsManyAgents,
  willBeHandedBack,
} from "./many-agents-wish.js";

const MANY = [
  "use 200s of aghent to create fast",
  "use multi-society architecture to span this out to thousands of agents",
  "use as many swarn as you can",
  "use 200 agents to build this fast",
  "Build what is missing in TODO.md. use 200 agents to create this fast",
  "spin up 50 sub-agents and check every file",
  "a swarm of 1,000 agents please",
  "swarm this",
  "launch dozens of independent agents",
  "twenty agents, one per chapter",
  "nimm 100 Agenten und prüfe jede Datei",
  "usa 30 agentes para esto",
  "用50个智能体检查",
  "use ten agents",
  "use fifteen agents for this",
  "use many agents",
  "use a lot of agents",
  "use 200 AI's",
  "I have a plan: use 200 agents to build it",
  "use 200 agents to build what is in PLAN.md",
  "build it with 40 agents",
  "Look for bugs. Use a swarm",
  "make a realistic 3D game using a swarm of 100s of agents",
  "use a swarm of hundreds of agents to build a realistic 3D game",
  "build it with a swarm of 100 sub-agents",
  "only 8? add 100 more agents to the swarm",
  "add another 50 agents",
];
const NOT = [
  "use three agents",
  "use 5 agents to compare these",
  "build the login page and test it",
  "use a task tree with 20 agents for this",
  "make a plan for 200 agents and show it to me",
  "add 200 users to the agency table",
  "our agency has 40 people",
  "run the 12 migrations",
  "what is an agent?",
  "the agent table has 9 columns",
  "fix the 404 on the agenda page",
  "There are 25 agents in agents.csv. Add a phone column, write the import and test it",
  "We have 200 workers in our plant, make the shift table",
  "our app shows 300 helpers, fix the list",
  "add 20 workers to the pool in config.ts",
  "build a job queue with 16 workers and tests",
  "use docker swarm to run the three services",
  "deploy with swarm",
  "set up a docker swarm",
  "write a support desk app for 40 agents",
  "start a swarm of drones in the game",
  "render a swarm of hundreds of drones",
  "add 3 more agents",
  "add 200 more users to the table",
  "add 50 more workers to the pool in config.ts",
  "add a level with a swarm of 100s of bees",
  "delete the 50 oldest agents in the db",
  "kill the 10 stuck worker processes",
];

it("knows a wish for many agents, also with the typing errors of a hurry", () => {
  for (const text of MANY) expect(wantsManyAgents(text), text).toBe(true);
  for (const text of NOT) expect(wantsManyAgents(text), text).toBe(false);
  expect(wantsManyAgents(`use 200 agents ${"x ".repeat(3_000)}`)).toBe(false);
});

const said = (content: string, ...more: Message[]): Message[] => [
  { role: "user", content },
  ...more,
];
/** Judges one call of a plan, and gives what the tool then answers. */
const answer = (messages: Message[], args: JsonObject = { task: "Create the game" }, id = "c1") => {
  judgePlans(messages, [{ id, name: "run_task_tree", arguments: args }]);
  return { atTheGate: willBeHandedBack(id), back: insteadOfAPlan(id) };
};

it("hands a plan back once for a message, as a choice, and the gate knows it before", () => {
  const { atTheGate, back } = answer(said(MANY[0]!));
  expect(atTheGate).toBe(true);
  expect(isHandedBack(JSON.stringify(back))).toBe(true);
  // A result that says "error" or "ok: false" is noted as a tool that tends to fail.
  expect(back).toMatchObject({ started: false });
  expect(back).not.toHaveProperty("error");
  expect(String((back as JsonObject)["choice"])).toMatch(
    /`delegate_to_society` once.*`run_task_tree` again: then it runs/su,
  );
  expect(insteadOfAPlan("c1"), "read once").toBeUndefined();

  const calls: Message = {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "c1", name: "run_task_tree", arguments: { task: "Create the game" } }],
  };
  const result: Message = {
    role: "tool",
    name: "run_task_tree",
    toolCallId: "c1",
    content: JSON.stringify(back),
  };
  expect(planHasRun([calls, result])).toBe(false);
  expect(planHasRun([calls])).toBe(true);
  expect(planHasRun([calls, { ...result, content: '{"ok":true}' }])).toBe(true);
  // The second call of the message runs, with the same id too. In the next message it is asked once more.
  expect(answer(said(MANY[0]!, calls, result)).back).toBeUndefined();
  expect(
    answer(said(MANY[0]!, calls, result, { role: "user", content: MANY[0]! })).back,
  ).toBeDefined();
});

it("takes the number in the call too, and lets a plan run that was wished for", () => {
  expect(asksAPlanForMany({ task: "Build it", maxMembers: 200 })).toBe(true);
  expect(asksAPlanForMany({ task: "Build it", maxMembers: 6 })).toBe(false);
  expect(asksAPlanForMany({ task: "Use a task tree", maxMembers: 200 })).toBe(false);
  expect(answer(said("yes, do it"), { task: "Build it", maxMembers: 200 }).back).toBeDefined();
  expect(
    answer(said("make a plan and work through it"), { task: "Build it", maxMembers: 12 }).back,
  ).toBeUndefined();
  expect(answer(said("create the game")).back).toBeUndefined();
  // Words that Omega put beside the message are not the person's.
  const note = "create the game\n<system-reminder>use 200 agents</system-reminder>";
  expect(answer(said(note)).back).toBeUndefined();
  // With a route that was chosen before, the plan runs.
  expect(
    answer(said(MANY[0]!), { task: "x", planningIntent: "organism_entry" }).back,
  ).toBeUndefined();
});

it("never hands a call back that the gate asked about, nor another one with the same id", () => {
  judgePlans(said(MANY[0]!), [{ id: "tool_0", name: "run_task_tree", arguments: {} }]);
  expect(planRuns("tool_0")).toBe(false);
  expect(insteadOfAPlan("tool_0")).toBeUndefined();
  // Handed back and never read, because the person stopped it. Then the same id comes for a plan that is wished for.
  answer(said(MANY[0]!), {}, "tool_1");
  judgePlans(said(MANY[0]!), [{ id: "tool_1", name: "run_task_tree", arguments: {} }]);
  expect(answer(said("work through the parts"), {}, "tool_1").back).toBeUndefined();
});
