import { expect, it } from "vitest";
import type { Message } from "@omega/core";
import {
  asksAPlanForMany,
  insteadOfAPlan,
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
];

it("knows a wish for many agents, also with the typing errors of a hurry", () => {
  for (const text of MANY) expect(wantsManyAgents(text), text).toBe(true);
  for (const text of NOT) expect(wantsManyAgents(text), text).toBe(false);
  expect(wantsManyAgents(`use 200 agents ${"x ".repeat(3_000)}`)).toBe(false);
});

it("lets the gate pass a call only when the tool then hands it back", () => {
  const call = { task: "Build all of it", maxMembers: 200 };
  expect(willBeHandedBack("call-1", { task: "Build it" })).toBe(false);
  expect(willBeHandedBack("call-1", call)).toBe(true);
  // Nobody was asked about it, so it starts nothing, also when one was handed back before in this message.
  const before = {
    role: "tool",
    content: "Nothing was started. A plan has 2 to 8 steps",
  } as Message;
  const messages = [{ role: "user", content: "go" } as Message, before];
  expect(insteadOfAPlan(call, { toolCallId: "call-1", messages })).toMatch(/^Nothing was started/u);
  // The same words once more: the person is asked, and the plan runs.
  expect(willBeHandedBack("call-2", call)).toBe(false);
  expect(insteadOfAPlan(call, { toolCallId: "call-2", messages })).toBeUndefined();
});

it("hands a plan back that was asked for many agents, and says the way that can do it", () => {
  const said = (content: string, ...more: Message[]) => ({
    messages: [{ role: "user", content }, ...more] as Message[],
  });
  expect(asksAPlanForMany({ task: "Build it", maxMembers: 200 })).toBe(true);
  expect(asksAPlanForMany({ task: "Build it", maxMembers: 6 })).toBe(false);
  expect(asksAPlanForMany({ task: "Use a task tree", maxMembers: 200 })).toBe(false);
  const back = insteadOfAPlan({ task: "Create the game" }, said(MANY[0]!));
  expect(back).toMatch(/^Nothing was started\./u);
  expect(back).toContain("`delegate_to_society`");
  expect(insteadOfAPlan({ task: "Create the game" }, said("create the game"))).toBeUndefined();
  // Once for a message: a model that calls it again gets its plan.
  const answer = { role: "tool", content: JSON.stringify({ ok: false, error: back }) } as Message;
  expect(insteadOfAPlan({ task: "Create the game" }, said(MANY[0]!, answer))).toBeUndefined();
  const next = said(MANY[0]!, answer, { role: "user", content: MANY[0]! });
  expect(insteadOfAPlan({ task: "Create the game" }, next)).toBe(back);
  // Words that Omega put beside the message are not the person's.
  const note = "create the game\n<system-reminder>200 agents may work</system-reminder>";
  expect(insteadOfAPlan({ task: "Create the game" }, said(note))).toBeUndefined();
  // With a route that was chosen before, the plan runs.
  expect(
    insteadOfAPlan({ task: "x", planningIntent: "organism_entry" }, said(MANY[0]!)),
  ).toBeUndefined();
});
