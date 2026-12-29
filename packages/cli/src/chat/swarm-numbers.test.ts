import { describe, expect, it } from "vitest";
import { agentsNamedIn } from "./agents-wished.js";
import { agentsWished } from "./approval-orchestration.js";
import {
  numbersOf,
  swarmAfter,
  swarmForModel,
  swarmTold,
  whyFewer,
  type SwarmNumbers,
} from "./swarm-numbers.js";
import { recordedTeam, cleaned, type RecordedTeam } from "./tui/team-recorded.test-helper.js";
import { SwarmOfChat, tellsOfAgents } from "./swarm-of-chat.js";
import { TeamBoards } from "./tui/team-boards.js";

describe("how many agents a person asks for", () => {
  it.each([
    ["use 200s of aghent to create fast", 200, "200"],
    ["use multi-society architecture to span this out to 1000s of agents", 1000, "1000"],
    ["I need you to fan out 1000s of agents", 1000, "1000"],
    ["Build it with 200 agents", 200, "200"],
    ["use 200 agents to build this fast", 200, "200"],
    ["please launch 1,000 sub-agents, one for each file", 1000, "1,000"],
    ["use 2k agents for this", 2000, "2k"],
    [
      "use multi-society architecture to span this out to thousands of agents",
      2000,
      "thousands of",
    ],
    ["spin up a hundred agents and compare them", 100, "a hundred"],
    ["Let two hundred agents work on it", 200, "two hundred"],
    ["use a swarm of 40 for this", 40, "40"],
    ["Use a 50-agent swarm", 50, "50"],
    ["use twenty parallel agents to look at the tests", 20, "twenty"],
    ["use a dozen helpers for that", 12, "a dozen"],
    ["start 12 agents beside this chat", 12, "12"],
    ["launch 3 swarms of 50 agents", 150, "150"],
    ["Look at the shop. Then use 12 agents, one for each page", 12, "12"],
    ["I want 20 agents, not 200 agents", 20, "20"],
    ["I want you to use 200 agents for this", 200, "200"],
    ["can you use 200 agents to build this?", 200, "200"],
    ["Use 5 or 6 agents", 5, "5"],
    ["split this between 20 agents", 20, "20"],
    ["200 agents on this please", 200, "200"],
    ["create the game using 200 agents", 200, "200"],
    ["ok, start 30 agents", 30, "30"],
  ])("%s", (message, count, words) => {
    expect(agentsWished(message)).toEqual({ count, words });
  });

  it.each([
    "use as many swarn as you can",
    "use agents for this",
    "The table lists 200 agents, sort it by name",
    "do not use 200 agents for this",
    "use the 200 agents table in the CRM",
    "use 3 travel agents as test data",
    "What are agents?",
    "fix the port, it should be 8200",
    "use $200 of agents",
    "run 200 tests",
    "make a page that lists 200 agents, use agents for it",
    "use agents to make the city simulation take 500 agents",
    "make a table with 200 agents",
    "build a city game with 200 agents in it",
    "let the CRM have 200 agents",
    "We have 300 agents working in support. Summarize the tickets.",
    "write a story about 12 agents who fight",
    "can you use 1,000 agents?",
    "Can you use 200 agents at the same time?",
    "how many agents can you run?",
    "Did you use 200 agents for that?",
    "why did you use 4 agents when I said use 200 agents?",
    "use up to 5 agents",
    "My app can start 200 agents, make it faster",
    "create 20 agents in the CRM",
    "add a button to start 200 agents",
  ])("no number: %s", (message) => {
    expect(agentsWished(message)).toBeUndefined();
  });

  it("finds each number of agents that an answer names", () => {
    expect(
      agentsNamedIn("I used a 200-agent society budget. Four agents read, and a team of 12 wrote."),
    ).toEqual(expect.arrayContaining([200, 4, 12]));
    expect(agentsNamedIn("200 tests pass, 3 files changed")).toEqual([]);
  });
});

const NUMBERS: SwarmNumbers = {
  wished: { count: 200, words: "200" },
  agents: 4,
  atWork: 0,
  mostAtOnce: 1,
  tasks: 5,
  done: 3,
  couldNot: 0,
  noResult: 1,
  waitingForYou: 0,
  toCome: 0,
  notBegun: 1,
  isStopped: false,
  goesOn: false,
  saidNo: false,
  isPlan: false,
  planPays: false,
};

describe("what is said of the agents", () => {
  it("says what the owner's message really did", () => {
    expect(swarmTold(NUMBERS)).toBe(
      "4 agents worked on this, one after the other: 3 done, 1 gave no result, 1 task not begun. You asked for 200 agents: the work was split into 5 tasks.",
    );
  });

  it.each<[Partial<SwarmNumbers>, string]>([
    [
      { agents: 200, tasks: 200, mostAtOnce: 32, done: 200, noResult: 0, notBegun: 0 },
      "200 agents worked on this, at most 32 at the same time: all done.",
    ],
    [
      {
        agents: 36,
        atWork: 4,
        tasks: 200,
        mostAtOnce: 4,
        done: 32,
        noResult: 0,
        notBegun: 0,
        toCome: 164,
      },
      "36 agents have begun, at most 4 at the same time: 4 work now, 32 done, 164 tasks not begun yet.",
    ],
    [
      {
        wished: undefined,
        agents: 5,
        atWork: 5,
        tasks: 5,
        mostAtOnce: 5,
        done: 0,
        noResult: 0,
        notBegun: 0,
      },
      "5 agents have begun, all at the same time: 5 work now.",
    ],
    [
      {
        agents: 40,
        tasks: 200,
        mostAtOnce: 32,
        done: 8,
        noResult: 32,
        notBegun: 160,
        isStopped: true,
      },
      "40 agents worked on this, at most 32 at the same time: 8 done, 32 gave no result, 160 tasks not begun. You asked for 200 agents: you stopped it before the others began.",
    ],
    [{ agents: 0, tasks: 0, done: 0, noResult: 0, notBegun: 0 }, "No agent has worked on this."],
  ])("%o", (numbers, told) => {
    expect(swarmTold({ ...NUMBERS, ...numbers } as SwarmNumbers)).toBe(told);
  });

  it("gives the model the numbers it may say, and none of a limit", () => {
    const told = swarmForModel({ ...NUMBERS, usd: 1.204, tokens: 90_000 });
    expect(told).toMatchObject({
      askedFor: 200,
      worked: 4,
      atWorkNow: 0,
      mostAtTheSameTime: 1,
      tasks: 5,
      done: 3,
      noResult: 1,
      notBegun: 1,
    });
    expect(told["tellThePerson"]).toMatch(
      /^4 agents worked on this.*It has cost about \$1\.20 up to now\.$/u,
    );
    expect(JSON.stringify(told)).not.toMatch(/society|lane|elastic|orchestrat/iu);
    expect(JSON.stringify(swarmForModel({ ...NUMBERS, planPays: true }))).toContain(
      "Your plan pays for it.",
    );
  });

  it("names the person's own choice, not the work, where they let only the first ones start", () => {
    expect(whyFewer({ ...NUMBERS, tasks: 10, agents: 10, firstOf: 200 })).toBe(
      "You let the first 10 of 200 start",
    );
    // Later the others were allowed too.
    expect(whyFewer({ ...NUMBERS, tasks: 200, agents: 200, firstOf: 200 })).toBeUndefined();
  });

  it("gives no reason as the last word while Omega can still start others, and names a no", () => {
    expect(whyFewer({ ...NUMBERS, goesOn: true })).toBe(
      "You asked for 200 agents: up to now the work is split into 5 tasks",
    );
    expect(whyFewer({ ...NUMBERS, tasks: 1, agents: 1, goesOn: true })).toBe(
      "You asked for 200 agents: up to now the work is one task",
    );
    expect(whyFewer({ ...NUMBERS, goesOn: true, saidNo: true })).toBe(
      "You asked for 200 agents and said no to more",
    );
  });

  it("counts of a plan only the tasks for agents", () => {
    expect(whyFewer({ ...NUMBERS, tasks: 4, isPlan: true })).toBe(
      "You asked for 200 agents: the plan has 4 tasks for agents",
    );
  });

  it("says nothing of a wish that came true, or that is on its way", () => {
    expect(whyFewer({ ...NUMBERS, agents: 200, tasks: 200 })).toBeUndefined();
    expect(whyFewer({ ...NUMBERS, agents: 36, tasks: 200, toCome: 164 })).toBeUndefined();
  });
});

describe("what stands below an answer in a chat without rows", () => {
  it("is final: of agents that go on only how many there are", () => {
    const on = { ...NUMBERS, wished: undefined, notBegun: 0, noResult: 0 };
    expect(swarmAfter({ ...on, agents: 3, atWork: 3, tasks: 12, done: 0, toCome: 9 })).toBe(
      "12 agents go on beside this chat.",
    );
    expect(swarmAfter({ ...on, agents: 5, atWork: 1, tasks: 5, done: 4 })).toBe(
      "5 agents were given a task, and one goes on beside this chat.",
    );
    expect(swarmAfter({ ...on, agents: 5, tasks: 5, done: 5, mostAtOnce: 3 })).toBe(
      "5 agents worked on this, at most 3 at the same time: all done.",
    );
  });

  it.each([
    "I used 200 agents for it.",
    "All 200 agents are done and the game is ready.",
    "200 agents built the game for you.",
    "A swarm of 200 completed the page.",
  ])("nobody worked after a no: %s", (answer) => {
    expect(tellsOfAgents(answer)).toBe(true);
  });

  it.each([
    "You said no, so 200 agents were not started.",
    "I can start 10 agents instead.",
    "You asked for 200 agents.",
    "The page is ready.",
    '{"note":"I launched 200 agents"}',
    "```\nused 200 agents\n```\nThis is the log.",
  ])("says nothing untrue: %s", (answer) => {
    expect(tellsOfAgents(answer)).toBe(false);
  });
});

describe("one count for the screen and for the model", () => {
  it("goes through the agents once for each state of the team, however often it is asked", () => {
    const boards = new TeamBoards(() => ({ text: "use 200 agents for this", at: 0 }));
    boards.messageBegan();
    for (const { play } of recordedTeam("team5").steps.slice(0, 20))
      play(
        cleaned({
          onSocietyBoardEvent: (event) => boards.event(event),
          onTeamWatch: (event) => boards.watch(event),
        }),
      );
    const board = boards.message!;
    const first = numbersOf(board);
    expect(numbersOf(board)).toBe(first);
    boards.watch({ kind: "tasks", at: 1, runId: "more", tasks: 7 });
    expect(numbersOf(board).tasks).toBe(first.tasks + 7);
  });

  it.each<RecordedTeam>(["team5", "teams2b", "way-children", "fixed5", "tree30b"])(
    "%s: both say the same after each report",
    (name) => {
      const { steps } = recordedTeam(name);
      const screen = new TeamBoards(() => ({ text: "use 200 agents for this", at: 0 }));
      screen.messageBegan();
      const swarm = new SwarmOfChat();
      swarm.messageBegan("use 200 agents for this");
      const to = cleaned(
        swarm.hears({
          onSocietyBoardEvent: (event) => screen.event(event),
          onTeamWatch: (event) => screen.watch(event),
        }),
      );
      let most = 0;
      for (const step of steps) {
        step.play(to);
        const board = screen.message;
        if (board?.exists !== true) continue;
        const shown = numbersOf(board);
        expect(swarm.numbers).toEqual(shown);
        const counts = board.counts();
        expect(shown.atWork).toBe(counts.working);
        most = Math.max(most, counts.working + counts.needsYou);
      }
      expect(swarm.numbers!.mostAtOnce).toBeGreaterThanOrEqual(most);
      expect(swarm.numbers!.agents).toBeGreaterThan(0);
    },
  );
});
