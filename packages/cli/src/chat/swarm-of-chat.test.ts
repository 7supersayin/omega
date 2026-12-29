/** A team of the chat's own tool, with a made-up model that counts who asks it at the same time. */
import { functionModel } from "@omega/core/testing";
import type { JsonObject, ToolDefinition } from "@omega/core";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { afterEach, expect, it, vi } from "vitest";
import {
  createCooperativeDelegateSocietyTool,
  createDelegateSocietyWiring,
} from "./delegate-society-wiring.js";
import { SwarmOfChat } from "./swarm-of-chat.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

const part = (name: string) => ({
  id: name,
  goal: `Look at the page ${name} and say what is on it.`,
  role: "explore",
  independent: true,
  scope: [name],
  successCriterion: `exactly "${name}"`,
});

/** One message with a team of `parts`, `width` at the same time. */
async function team(message: string, parts: number, width?: number, hasLimit = false) {
  if (width !== undefined) vi.stubEnv("OMEGA_SOCIETY_FAN_OUT_CONCURRENCY", String(width));
  let now = 0;
  let most = 0;
  let asked = 0;
  const swarm = new SwarmOfChat();
  const during: (number | undefined)[] = [];
  const provider = functionModel({
    id: "fixture",
    async respond() {
      now += 1;
      asked += 1;
      most = Math.max(most, now);
      await new Promise((done) => setTimeout(done, 15));
      during.push(swarm.numbers?.atWork);
      now -= 1;
      return "There is a page.";
    },
  });
  const wiring = createDelegateSocietyWiring();
  wiring.attachSocietyStreamSink((event) => swarm.event(event as unknown as SocietyBoardEvent));
  wiring.attachTeamWatchSink((event) => swarm.watch(event));
  wiring.attachMoneyLimit(() => hasLimit);
  swarm.hasMoneyLimit = () => wiring.hasMoneyLimit();
  const [tool] = swarm.tellsIn([
    createCooperativeDelegateSocietyTool({ provider, wiring }) as ToolDefinition,
  ]);
  swarm.messageBegan(message);
  const names = Array.from({ length: parts }, (_, index) => `page-${index + 1}`);
  const call = { task: "Look at every page of the site", children: names.map(part) } as JsonObject;
  const result = (await tool!.execute!(call, {} as never)) as JsonObject;
  return { result, most, asked, during, swarm, call };
}

it("the result of the tool names the agents that worked, as the model's side counted them", async () => {
  const { result, most, asked, during } = await team("use 200 agents for this", 12, 4);
  expect(most).toBe(4);
  expect(asked).toBe(12);
  expect(Object.keys(result)[0]).toBe("agents");
  expect(result["agents"]).toMatchObject({
    askedFor: 200,
    worked: 12,
    atWorkNow: 0,
    mostAtTheSameTime: most,
    tasks: 12,
    notBegun: 0,
    tellThePerson: expect.stringContaining(
      "12 agents worked on this, at most 4 at the same time: all done. You asked for 200 agents: up to now the work is split into 12 tasks.",
    ) as string,
  });
  // While they work nobody who waits for a place is said to work.
  expect(Math.max(...during.map((count) => count ?? 0))).toBeLessThanOrEqual(4);
}, 30_000);

it("all at the same time is said only where it is true", async () => {
  const { result, most } = await team("use 6 agents for this", 6, 6);
  expect(most).toBe(6);
  expect((result["agents"] as JsonObject)["tellThePerson"]).toBe(
    "6 agents worked on this, all at the same time: all done.",
  );
}, 30_000);

it.each([false, true])(
  "the question says the width that the team then has (a limit of money: %s)",
  async (hasLimit) => {
    const { swarm, call } = await team("use 200 agents for this", 12, undefined, hasLimit);
    expect(swarm.numbers!.allowedAtOnce).toBe(Math.min(swarm.widthOf(12, call), 12));
    expect(swarm.numbers!.mostAtOnce).toBe(hasLimit ? 4 : 12);
  },
  30_000,
);

it("a new message begins at nothing, and what a call left behind does not count", async () => {
  const { swarm } = await team("use 6 agents for this", 6, 6);
  expect(swarm.withMore(3)).toBe(9);
  swarm.starts("call-1", 10);
  expect(swarm.withMore(3)).toBe(19);
  expect(swarm.withMore(3, "call-1")).toBe(9);
  // It still waits for a yes: nobody of it has begun.
  expect(swarm.begun).toBe(6);
  swarm.messageBegan("and now the tests");
  expect(swarm.withMore(3)).toBe(3);
  expect(swarm.numbers).toBeUndefined();
}, 30_000);

it("says below an answer what ran, whatever the answer says, and never as a part of it", async () => {
  const { swarm } = await team("use 200 agents for this", 5, 2);
  expect(swarm.afterAnswer("The page is ready.", false)).toBe(
    "5 agents worked on this, at most 2 at the same time: all done. You asked for 200 agents: the work was split into 5 tasks.",
  );
  // The next message has none of its own, also when it speaks of them.
  for (const [message, answer] of [
    ["can you use 1,000 agents?", "1,000 agents can work on this."],
    [
      "I asked you to use 200 agents. How many did you use?",
      "I used 5 agents, one after the other.",
    ],
    ["what did Acme do?", "Acme deployed 200 agents in its call centre in 2025."],
    ["use 200 agents for this", "I launched 200 agents for it."],
  ] as const) {
    swarm.messageBegan(message);
    expect(swarm.afterAnswer(answer, false), message).toBeUndefined();
  }
  const other = { name: "file_read" } as unknown as ToolDefinition;
  expect(swarm.tellsIn([other])[0]).toBe(other);
}, 30_000);

it("leaves it to the row of the team where there is one", async () => {
  const { swarm } = await team("use 200 agents for this", 5, 2);
  expect(swarm.afterAnswer("I used 200 agents for it.", true)).toBeUndefined();
}, 30_000);

it("after a no it says that nobody worked, only where the answer tells something else", () => {
  const swarm = new SwarmOfChat();
  swarm.messageBegan("use 200 agents for this");
  swarm.refuse();
  expect(swarm.afterAnswer("I used 200 agents for it.", true)).toBe("No agent has worked on this.");
  swarm.messageBegan("use 200 agents for this");
  swarm.refuse();
  expect(swarm.afterAnswer("I wrote the page myself.", true)).toBeUndefined();
});

it("agents beside the chat are no untrue number below the answer, and count in Omega's own next turn", () => {
  const swarm = new SwarmOfChat();
  swarm.messageBegan("start 12 agents beside this chat");
  for (let index = 0; index < 12; index += 1)
    swarm.watch({
      kind: "lane",
      at: index,
      id: `bg-${index}`,
      role: "researcher",
      task: `Look at page ${index}`,
      by: "omega",
    });
  for (const id of ["bg-0", "bg-1", "bg-2"]) swarm.watch({ kind: "lane-turn", at: 20, id });
  expect(swarm.afterAnswer("12 agents work beside this chat.", false)).toBe(
    "12 agents go on beside this chat.",
  );
  swarm.messageBegan("");
  expect(swarm.withMore(1)).toBe(13);
  swarm.messageBegan("and now?");
  expect(swarm.withMore(1)).toBe(1);
});

it("a team that works beside another call is counted once", async () => {
  const { swarm } = await team("use 6 agents for this", 6, 6);
  swarm.starts("team-2", 5, true);
  expect(swarm.withMore(1)).toBe(12);
  // One of its agents reports, then the next call comes.
  swarm.watch({ kind: "lane", at: 1, id: "bg-1", role: "researcher", task: "Look", by: "omega" });
  expect(swarm.withMore(1)).toBe(12);
}, 30_000);

it("resets read/write allowances and refusal state when switching chats, while keeping refusal across self-turns", () => {
  const swarm = new SwarmOfChat();
  swarm.messageBegan("start agents", "chat-1");
  swarm.allow(20, false);
  swarm.allow(15, true);
  swarm.refuse();
  expect(swarm.isAllowed(20, false)).toBe(true);
  expect(swarm.isAllowed(15, true)).toBe(true);
  expect(swarm.saidNo).toBe(true);
  // Self-turn keeps refusal and allowances
  swarm.messageBegan("", "chat-1");
  expect(swarm.saidNo).toBe(true);
  expect(swarm.isAllowed(15, true)).toBe(true);
  // Switching to another chat clears read/write allowances and refusal
  swarm.messageBegan("", "chat-2");
  expect(swarm.saidNo).toBe(false);
  expect(swarm.isAllowed(1, false)).toBe(false);
  expect(swarm.isAllowed(1, true)).toBe(false);
});

it("a call that only starts its agents does not put the number of its parts in the place of the numbers", async () => {
  const swarm = new SwarmOfChat();
  swarm.messageBegan("use 200 agents for this");
  const started = { ok: true, started: true, id: "bg-1", agents: 12, note: "They work." };
  const [tool] = swarm.tellsIn([
    { name: "delegate_to_society", execute: async () => started } as unknown as ToolDefinition,
  ]);
  const result = (await tool!.execute!({}, {} as never)) as JsonObject;
  expect(Object.keys(result)[0]).toBe("agents");
  expect(result).toMatchObject({
    agents: { askedFor: 200, worked: 0 },
    parts: 12,
    started: true,
    id: "bg-1",
  });
});
