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
      "12 agents worked on this, at most 4 at the same time: all done. You asked for 200 agents: the work was split into 12 tasks.",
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
  swarm.messageBegan("and now the tests");
  expect(swarm.withMore(3)).toBe(3);
  expect(swarm.numbers).toBeUndefined();
}, 30_000);

it("puts the true line under an answer, and leaves other answers and tools alone", async () => {
  const { swarm } = await team("use 200 agents for this", 5, 2);
  expect(swarm.withTrueLine({ content: "I used 200 agents for it." }).content).toBe(
    "I used 200 agents for it.\n\nWhat really ran: 5 agents worked on this, at most 2 at the same time: all done. You asked for 200 agents: the work was split into 5 tasks.",
  );
  swarm.messageBegan("use 200 agents for this");
  expect(swarm.withTrueLine({ content: "I launched 200 agents for it." }).content).toBe(
    "I launched 200 agents for it.\n\nWhat really ran: No agent has worked on this.",
  );
  expect(swarm.withTrueLine({ content: '{"note":"I launched 200 agents"}' }).content).toBe(
    '{"note":"I launched 200 agents"}',
  );
  const quiet = { content: "The page is ready." };
  expect(swarm.withTrueLine(quiet)).toBe(quiet);
  const other = { name: "file_read" } as unknown as ToolDefinition;
  expect(swarm.tellsIn([other])[0]).toBe(other);
}, 30_000);
