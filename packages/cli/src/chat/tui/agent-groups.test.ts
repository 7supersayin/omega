import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { describe, expect, it } from "vitest";
import {
  type AgentState,
  agentNow,
  factsOf,
  jobsOf,
  agentStateOf,
  groupOf,
  type Job,
  type JobNumbers,
  type JobPage,
  jobAt,
  jobFar,
  jobKindWords,
  jobsNow,
  jobStateWords,
  MADE_UP_AT,
  madeUpJobs,
  shortName,
  sumOf,
  sumWords,
} from "./agent-groups.js";
import type { TrayEntry } from "./background-tray.js";
import { TeamBoards } from "./team-boards.js";
import { recordedTeam, type RecordedTeam, workOf } from "./team-recorded.test-helper.js";
import type { TeamHelper } from "./team-rows.js";

const START = Date.parse("2026-12-27T10:00:00.000Z");
const SCENES = ["two swarms", "300", "plan", "all done"] as const;

const addsUp = (one: JobNumbers): boolean =>
  one.needsYou + one.failed + one.working + one.stopping + one.waiting + one.done + one.stopped ===
  one.all;

function statesOf(agents: Iterable<TeamHelper>): Record<AgentState, number> {
  const states: Record<AgentState, number> = {
    "needs you": 0,
    failed: 0,
    working: 0,
    stopping: 0,
    waiting: 0,
    done: 0,
    stopped: 0,
  };
  for (const agent of agents) states[agentStateOf(agent)] += 1;
  return states;
}

const jobNamed = (jobs: readonly Job[], name: string): Job =>
  jobs.find((job) => job.name === name)!;

/** One row as the pictures of the plan have it, without the columns. */
function rowOf(job: Job, below = false): string {
  const { done, rest, failed } = jobFar(job, MADE_UP_AT);
  const now = job.now === undefined ? "" : `${job.now.who}: ${job.now.does}`;
  const far = `${done === undefined ? "" : `${done} `}${rest}${failed === undefined ? "" : `, ${failed}`}`;
  return [job.name, jobKindWords(job), jobStateWords(job, below).words, now, far].join(" | ");
}

describe("the made-up jobs", () => {
  it.each(SCENES)("adds up in “%s”: every job, every part, every agent, and the sum", (scene) => {
    const { jobs, sum } = madeUpJobs(scene);
    expect(addsUp(sum.numbers)).toBe(true);
    for (const { kind, numbers, parts = [], agents } of jobs) {
      expect(addsUp(numbers)).toBe(true);
      if (kind === "command") continue;
      const { "needs you": needsYou, ...states } = statesOf(agents());
      expect(numbers).toMatchObject({ needsYou, ...states });
      if (parts.length > 0)
        expect(parts.reduce((all, part) => all + part.numbers.all, 0)).toBe(numbers.all);
      for (const part of parts) {
        expect(addsUp(part.numbers)).toBe(true);
        expect([...part.agents!()]).toHaveLength(part.numbers.all);
      }
    }
    // The check itself sees a wrong number.
    expect(addsUp({ ...sum.numbers, working: sum.numbers.working + 1 })).toBe(false);
  });

  it("says what the pictures say: two swarms, a workflow and a command", () => {
    const { jobs, sum } = madeUpJobs("two swarms");
    expect(jobs.map((job) => rowOf(job))).toEqual([
      "checkout | swarm of 5 | 4 working | mail: Reading src/mail.js | 1 of 5 done",
      "languages | swarm of 12 | 8 working | german: Reading src/text/de.json | 1 of 12 done",
      "release check | workflow | 1 working | tests: Running npm test | 2 of 5 steps done",
      "npm start | command | running | npm start: localhost:3000 | 35m 00s",
    ]);
    expect(sumWords(sum)).toEqual({
      kinds: "2 swarms, 1 workflow",
      agents: "13 agents working",
      forms: [
        "2 swarms, 1 workflow, 13 agents working",
        "2 swarms, 1 workflow, 13 working",
        "13 agents working",
        "13 working",
      ],
      commands: "1 command",
    });
    expect(jobNamed(jobs, "checkout").usd).toBeCloseTo(0.44);
  });

  it("says what the pictures say: 300 agents, a plan, and all done", () => {
    const { jobs, sum } = madeUpJobs("300");
    const shop = jobNamed(jobs, "whole shop");
    expect(rowOf(shop, true)).toBe(
      "whole shop | swarm of 300 | 31 working | menu: Reading src/menu.js | 187 of 300 done, 3 failed",
    );
    expect(jobStateWords(shop)).toEqual({ is: "needs you", words: "1 needs you" });
    expect(shop.numbers).toMatchObject({ waiting: 78, asked: 300, atOnce: 32 });
    expect(
      shop.parts?.map(({ name, numbers }) => [name, numbers.done, numbers.all, numbers.working]),
    ).toEqual([
      ["safety", 58, 80, 9],
      ["speed", 45, 70, 8],
      ["tests", 34, 60, 6],
      ["words", 24, 40, 4],
      ["links", 17, 30, 2],
      ["prices", 9, 20, 2],
    ]);
    expect([...shop.agents()].slice(0, 4).map(({ name }) => name)).toEqual([
      "menu",
      "coupons",
      "stores",
      "login",
    ]);
    const rates = [...shop.agents()].find(({ name }) => name === "rates")!;
    expect(agentNow(rates)).toBe("Wants to open ecb.europa.eu/rates");
    expect(sumWords(sum)).toMatchObject({
      needsYou: "1 needs you",
      forms: expect.arrayContaining(["1 swarm, 31 agents working"]),
    });
    expect(shop.usd).toBeCloseTo(24.1);

    const plan = madeUpJobs("plan");
    expect(rowOf(plan.jobs[0]!)).toBe(
      "create the game | plan | 1 working | Write the game: Reading src/map.js | 2 of 5 steps done",
    );
    expect(sumWords(plan.sum).forms[0]).toBe("1 plan, 1 agent working");

    const over = madeUpJobs("all done");
    expect(over.jobs.map((job) => [jobStateWords(job).words, job.outcome, rowOf(job)])).toEqual([
      [
        "done",
        { who: "tax", says: "The table never changes, so one read is enough" },
        "checkout | swarm of 5 | done |  | 5 of 5 done",
      ],
      [
        "1 failed",
        { who: "greek", says: "No answer from Anthropic" },
        "languages | swarm of 12 | 1 failed |  | 11 of 12 done",
      ],
      [
        "done",
        { who: "publish", says: "Version 2.4.0 is ready" },
        "release check | workflow | done |  | 5 of 5 steps done",
      ],
    ]);
    expect(sumWords(over.sum)).toEqual({
      kinds: "2 swarms, 1 workflow",
      agents: "ended",
      forms: ["2 swarms, 1 workflow ended"],
      failed: "1 failed",
    });
  });

  it("gives every job and every agent an id, a name and a page of its own", () => {
    for (const scene of SCENES) {
      const { jobs } = madeUpJobs(scene);
      for (const pick of [
        (job: Job) => job.id,
        (job: Job) => job.name,
        (job: Job) => JSON.stringify(job.open),
      ])
        expect(new Set(jobs.map(pick)).size).toBe(jobs.length);
      for (const job of jobs) {
        const agents = [...job.agents()];
        expect(new Set(agents.map(({ id }) => id)).size).toBe(agents.length);
        expect(new Set(agents.map(({ name }) => name)).size).toBe(agents.length);
        expect(jobAt({ jobs }, job.open)).toBe(job);
        for (const { agent } of job.steps ?? [])
          if (agent !== undefined) expect(agents.map(({ id }) => id)).toContain(agent);
        const [first] = agents;
        if (first !== undefined)
          expect(jobAt({ jobs }, { ...(job.open as object), agent: first.id } as JobPage)).toBe(
            job,
          );
      }
    }
  });
});

describe("words", () => {
  const job = madeUpJobs("two swarms").jobs[0]!;
  const stands = (numbers: Partial<JobNumbers>, more: Partial<Job> = {}, below = false): string =>
    jobStateWords(
      {
        ...job,
        numbers: { ...sumOf([]).numbers, all: 5, ...numbers },
        ...more,
      },
      below,
    ).words;

  it("names the most urgent true thing", () => {
    expect(stands({ needsYou: 2, working: 3 })).toBe("2 need you");
    expect(stands({ needsYou: 1, working: 4 }, {}, true)).toBe("4 working");
    expect(stands({ needsYou: 1, done: 4 }, {}, true)).toBe("1 needs you");
    expect(stands({ working: 1, failed: 4 })).toBe("1 working");
    expect(stands({ stopping: 5 })).toBe("5 stopping");
    expect(stands({ waiting: 5 })).toBe("waiting");
    expect(stands({ stopped: 3, done: 2 })).toBe("3 stopped");
    expect(stands({ stopped: 1, done: 2 }, { kind: "workflow" })).toBe("stopped");
    expect(stands({ done: 5 })).toBe("done");
    expect(stands({ all: 1, needsYou: 1 }, { kind: "agent" })).toBe("needs you");
    expect(stands({ all: 1, failed: 1 }, { kind: "command" })).toBe("failed");
  });

  it("takes the state of a plan from its steps while no agent is there", () => {
    const steps = [{ id: "a", name: "Look", state: "working" as const }];
    expect(stands({ all: 0 }, { kind: "plan", steps })).toBe("working");
  });

  it("has a sum for single agents, for those that only wait, and for nothing", () => {
    const none = sumOf([]);
    const of = (numbers: Partial<JobNumbers>, more = {}) =>
      sumWords({ ...none, ...more, numbers: { ...none.numbers, ...numbers } }).forms[0];
    expect(of({})).toBeUndefined();
    expect(of({ all: 3, working: 3 }, { agents: 3 })).toBe("3 agents working");
    expect(of({ all: 12, waiting: 12 }, { swarms: 1 })).toBe("1 swarm, 12 agents waiting");
    expect(of({ all: 1, done: 1 }, { agents: 1 })).toBe("1 agent ended");
    expect(of({ all: 1200, working: 1000, done: 200 }, { swarms: 1 })).toBe(
      "1 swarm, 1,000 agents working",
    );
  });

  it("makes a name of whole words", () => {
    expect(shortName("make the checkout fast and safe")).toBe("make the checkout");
    expect(shortName("make the checkout fast and safe", 15)).toBe("make");
    expect(shortName("look for the words")).toBe("look for the words");
    expect(shortName("  two   words ")).toBe("two words");
    expect(shortName("Antidisestablishmentarianism first")).toBe("Antidisestablishme…");
  });
});

/** The board of a recorded run after `until` ms. */
function played(name: RecordedTeam, until = Number.POSITIVE_INFINITY): TeamBoards {
  const { start, steps } = recordedTeam(name);
  const boards = new TeamBoards(() => ({ text: "Look at the shop", at: start - 500 }));
  boards.messageBegan();
  for (const step of steps)
    if (step.ms <= until)
      step.play({
        onSocietyBoardEvent: (event) => boards.event(event),
        onTeamWatch: (event) => boards.watch(event),
      });
  return boards;
}

const command: TrayEntry = {
  id: "shell:1",
  kind: "shell",
  label: "npm start",
  detail: "up\nlocalhost:3000\n",
  since: START - 60_000,
  status: "running",
};

describe("the agent groups index wiring", () => {
  it("memoizes facts for a stable 50-agent collection and handles a thousand rows", () => {
    const source = [...madeUpJobs("300").jobs[0]!.agents()];
    const rows = Array.from({ length: 1_000 }, (_, index) => ({
      ...source[index % source.length]!,
      id: `memo-${index}`,
      name: `memo agent ${index}`,
      memberId: `memo-member-${index}`,
    }));
    const fifty = rows.slice(0, 50);
    expect(factsOf(fifty).numbers.all).toBe(50);
    expect(factsOf(fifty)).toBe(factsOf(fifty));
    const started = performance.now();
    const thousand = factsOf(rows);
    const elapsed = performance.now() - started;
    expect(thousand.numbers).toMatchObject({ all: 1_000 });
    expect(elapsed).toBeLessThan(250);
  });

  it("returns the same jobs snapshot for an unchanged board", () => {
    const board = played("tree30b").boards[0]!;
    expect(jobsOf(board)).toBe(jobsOf(board));
  });
});

describe("the jobs of a chat", () => {
  it("counts a thousand agents in one short pass, and not again while nothing changed", () => {
    const shop = madeUpJobs("300").jobs[0]!;
    const boards = new TeamBoards(() => ({ text: "Look at the shop", at: START }));
    boards.messageBegan();
    boards.watch({ kind: "forming", at: START, talk: false });
    for (let index = 0; index < 1000; index += 1)
      boards.event({
        protocol: "omega-society-tree-event/v0",
        runId: "r",
        sequence: index,
        timestamp: new Date(START + index).toISOString(),
        kind: "agent.task.delegated",
        nodeId: "one",
        metadata: {
          memberId: `agent-${index}-reader`,
          subtaskId: `s${index}`,
          objective: `Read ${index}.js`,
        },
      } as unknown as SocietyBoardEvent);
    const now = jobsNow(boards, [], 0);
    expect(jobKindWords(now.jobs[0]!)).toBe(jobKindWords(shop).replace("300", "1,000"));
    expect(jobsNow(boards, [], 1)).toBe(now);
    const again = workOf(() => {
      for (let round = 0; round < 100; round += 1)
        jobsNow(boards, [{ ...command, since: round }], 0);
    });
    // 100 counts of a thousand; a busy machine gets room.
    expect(again).toBeLessThan(1000);
  });

  it.each(["team5", "teams2b", "way-children", "fixed5", "tree30b"] as const)(
    "counts everybody once in the recorded run %s",
    (name) => {
      const end = recordedTeam(name).steps.at(-1)!.ms;
      for (let ms = 0; ms <= end + 1000; ms += 1000) {
        const boards = played(name, ms);
        const board = boards.boards[0];
        const { jobs, sum } = jobsNow(boards, [], 0);
        if (board?.exists !== true) {
          expect(jobs).toEqual([]);
          continue;
        }
        // A swarm of nobody is none: before the first agent of a second try those of the first stand there.
        for (const { numbers } of jobs) expect(numbers.all).toBeGreaterThan(0);
        // The board counts its newest try only (agent-groups-live.test.ts has what a second one does).
        if (board.counts().all === 0 || board.roots.some(({ attempt }) => attempt > 1)) continue;
        const counts = board.counts();
        expect(jobs.every(({ numbers }) => addsUp(numbers))).toBe(true);
        // Tasks that are told before the first agent came have no job yet.
        if (jobs.length > 0) expect(sum.numbers.all).toBe(counts.all + board.toBegin);
        expect(sum.numbers).toMatchObject({
          needsYou: counts.needsYou,
          done: counts.done,
          failed: counts.failed + counts.couldNot,
          stopped: counts.stopped + counts.notBegun,
        });
        for (const job of jobs) {
          const agents = [...job.agents()];
          expect(new Set(agents).size).toBe(agents.length);
          expect(board.roots).toContain(groupOf(boards, job.open));
        }
      }
    },
  );

  it("gives a new number only when something changed, and puts commands behind the agents", () => {
    const boards = played("team5", 4_000);
    const first = jobsNow(boards, [command], 0);
    expect(jobsNow(boards, [{ ...command }], 9)).toBe(first);
    expect(first.jobs.map(({ kind, name, now }) => [kind, name, now?.does])).toEqual([
      ["swarm", expect.any(String), undefined],
      ["command", "npm start", "localhost:3000"],
    ]);
    expect(first.sum.commands).toBe(1);
    expect(first.sum.numbers.all).toBe(first.jobs[0]!.numbers.all);
    const ended = jobsNow(boards, [{ ...command, status: "failed", endedAt: START }], 0);
    expect(ended.version).toBe(first.version + 1);
    expect(jobStateWords(ended.jobs[1]!).words).toBe("failed");
    expect(ended.sum.commands).toBe(0);
    const [helper] = first.jobs[0]!.agents();
    boards.asking([
      {
        id: "a1",
        what: "npm test",
        by: { memberId: helper!.memberId, partId: helper!.partId!, task: "" },
      },
    ]);
    expect(jobsNow(boards, [], 0).version).toBe(ended.version + 1);
  });

  it("keeps the id of a job in its second try", () => {
    const boards = new TeamBoards(() => ({ text: "Look at the shop", at: START }));
    boards.messageBegan();
    let sequence = 0;
    const tell = (kind: string, nodeId: string, metadata: Record<string, unknown>): void => {
      sequence += 1;
      boards.event({
        protocol: "omega-society-tree-event/v0",
        runId: "r",
        sequence,
        timestamp: new Date(START + sequence * 1000).toISOString(),
        kind,
        nodeId,
        metadata,
      } as unknown as SocietyBoardEvent);
    };
    const hand = (nodeId: string): void =>
      tell("agent.task.delegated", nodeId, {
        memberId: "agent-1-reader",
        subtaskId: "s1",
        objective: "Read a.js",
      });
    tell("agent.society.expanded", "one", { goal: "Read the shop" });
    hand("one");
    const [before] = jobsNow(boards, [], 0).jobs;
    tell("agent.society.expanded", "two", {
      goal: "Read the shop",
      parentId: "one",
      trigger: "grow-on-struggle",
    });
    expect(jobsNow(boards, [], 0).jobs[0]?.numbers.all).toBe(1);
    hand("two");
    const [after] = jobsNow(boards, [], 0).jobs;
    expect(before).toMatchObject({ tryNumber: 1 });
    expect(after).toMatchObject({
      id: before!.id,
      open: before!.open,
      tryNumber: 2,
      isSecondTry: true,
    });
    expect(groupOf(boards, before!.open)?.nodeId).toBe("two");
  });

  it("does not count an agent that waits for its own agents, or that you have stopped, as working", () => {
    const boards = new TeamBoards(() => ({ text: "Look at the shop", at: START }));
    boards.watch({
      kind: "lane",
      at: START,
      id: "one",
      role: "reader",
      task: "Read a.js",
      by: "you",
    });
    const agent = (): TeamHelper => [...jobsNow(boards, [], 0).jobs[0]!.agents()][0]!;
    expect(agentStateOf(agent())).toBe("waiting");
    boards.watch({ kind: "lane-turn", at: START + 1000, id: "one" });
    expect(agentStateOf(agent())).toBe("working");
    expect(jobsNow(boards, [], 0).jobs[0]).toMatchObject({ kind: "agent", about: "Read a.js" });
    expect(agentStateOf({ ...agent(), teams: [{ ...agent().team, helpers: [agent()] }] })).toBe(
      "waiting",
    );
    const ends = [
      "done",
      "unconfirmed",
      "could not",
      "failed",
      "stopped",
      "no end",
      "not begun",
    ] as const;
    expect(ends.map((end) => agentStateOf({ ...agent(), end }))).toEqual([
      "done",
      "done",
      "failed",
      "failed",
      "stopped",
      "stopped",
      "stopped",
    ]);
    boards.boards[0]!.stopping(agent());
    expect(agentStateOf(agent())).toBe("stopping");
    boards.watch({ kind: "lane-end", at: START + 2000, id: "one", how: "stopped", text: "" });
    expect(agentStateOf(agent())).toBe("stopped");
  });

  it("memoizes jobsNow and caches ordered agents per board version", () => {
    const boards = new TeamBoards(() => ({ text: "go", at: START }));
    boards.watch({
      kind: "lane",
      at: START,
      id: "a",
      role: "builder",
      task: "build",
      by: "omega",
      group: { id: "g1", name: "alpha", kind: "swarm" },
    });
    boards.watch({
      kind: "lane",
      at: START + 50,
      id: "b",
      role: "tester",
      task: "test",
      by: "omega",
      group: { id: "g1", name: "alpha", kind: "swarm" },
    });
    const first = jobsNow(boards, [], START);
    const second = jobsNow(boards, [], START);
    expect(second).toBe(first);
    expect(first.jobs[0]!.agents()).toBe(first.jobs[0]!.agents());
    boards.watch({ kind: "lane-end", at: START + 100, id: "a", how: "done", text: "ok" });
    const after = jobsNow(boards, [], START + 100);
    expect(after).not.toBe(first);
    expect(after.jobs[0]!.numbers.done).toBe(1);
  });
});
