/** The list of jobs from what a chat really hears: its events, its background tasks, and its files after it was opened again. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLAN_JOB, type TeamWatchEvent } from "../../society/member-watch.js";
import type { ChatBackgroundTask } from "../background-tasks.js";
import {
  agentStateOf,
  groupOf,
  isSupersededEndedJob,
  type Job,
  jobAt,
  type JobNumbers,
  type JobsNow,
  jobStateWords,
  jobsNow,
  sumWords,
} from "./agent-groups.js";
import { numbersOf } from "../swarm-numbers.js";
import { TeamBoards } from "./team-boards.js";
import { openHelpers } from "./team-draw.js";
import { laneHelper, LaneReports } from "./team-lanes.js";
import { maskedTexts, type TeamLogPlace } from "./team-log.js";
import { cleaned, recordedTeam, type RecordedTeam, workOf } from "./team-recorded.test-helper.js";

const START = Date.parse("2026-12-27T10:00:00.000Z");
const RECORDED = ["team5", "teams2b", "way-children", "fixed5", "tree30b"] as const;
const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true });
});

function newPlace(): TeamLogPlace & { readonly folder: string } {
  const root = mkdtempSync(path.join(tmpdir(), "jobs-"));
  made.push(root);
  const folder = path.join(root, "chats", "c1", "teams");
  return { folder, directory: () => folder, mask: maskedTexts };
}

function chat(text = "Look at the shop", place?: TeamLogPlace) {
  const boards = new TeamBoards(() => ({ text, at: START }), place);
  const to = cleaned({
    onSocietyBoardEvent: (event) => boards.event(event),
    onTeamWatch: (event) => boards.watch(event),
  });
  const tasks: ChatBackgroundTask[] = [];
  const lanes = new LaneReports(to.onTeamWatch, () => tasks);
  let sequence = 0;
  const tell = (
    kind: string,
    metadata: Record<string, unknown>,
    { runId = "r", nodeId = "n1", at = START + sequence * 1000 } = {},
  ): void => {
    sequence += 1;
    to.onSocietyBoardEvent({
      protocol: "omega-society-tree-event/v0",
      runId,
      sequence,
      timestamp: new Date(at).toISOString(),
      kind,
      nodeId,
      metadata,
    } as unknown as SocietyBoardEvent);
  };
  return {
    boards,
    to,
    tell,
    now: (): JobsNow => jobsNow(boards, [], START),
    hand: (id: string, objective: string, place?: Parameters<typeof tell>[2]): void =>
      tell(
        "agent.task.delegated",
        { memberId: `agent-${id}-explore`, subtaskId: id, objective },
        place,
      ),
    ends: (id: string, summary = "Fine.", ok = true, place?: Parameters<typeof tell>[2]): void =>
      tell(
        "agent.task.completed",
        { memberId: `agent-${id}-explore`, subtaskId: id, ok, summary },
        place,
      ),
    parts: (names: readonly (readonly [id: string, name: string, file?: string])[], more = {}) =>
      to.onTeamWatch({
        kind: "tasks",
        at: START,
        runId: "r",
        tasks: names.length,
        names: names.map(([id, name, file]) => ({ id, name, ...(file ? { file } : {}) })),
        ...more,
      } as TeamWatchEvent),
    task: (id: string, task: string, more: object = {}, by: "you" | "omega" = "you") => {
      const one = {
        id,
        target: "Researcher",
        task,
        status: "running",
        startedAt: new Date(START + tasks.length * 1000).toISOString(),
        ...more,
      } as unknown as ChatBackgroundTask;
      tasks.push(one);
      lanes.began(one, by);
      return one;
    },
    settle: (one: ChatBackgroundTask, status: "done" | "cancelled"): void => {
      Object.assign(one, { status, result: "Good.", error: "cancelled" });
      lanes.settled();
    },
  };
}

const script = (run: string) => ({
  scriptLane: { protocol: "p", runId: `osr-${run.repeat(16)}`, stepId: "s" },
});
const agentNames = (job: Job): string[] => [...job.agents()].map(({ name }) => name);
const states = ({ needsYou, failed, working, stopping, waiting, done, stopped }: JobNumbers) =>
  needsYou + failed + working + stopping + waiting + done + stopped;

describe("jobs of the background", () => {
  it("two scripts of three agents and one task are three jobs with names", () => {
    const { task, now, boards } = chat();
    for (const [index, run] of ["a", "b", "a", "b", "a", "b"].entries())
      task(`bg-${index + 1}`, `Read src/${run}${index}.js`, script(run));
    task("bg-7", "Look at the docs");
    expect(boards.boards[0]!.roots).toHaveLength(3);
    const { jobs, sum } = now();
    expect(jobs.map(({ kind, name, numbers }) => [kind, name, numbers.all])).toEqual([
      ["workflow", "Script", 3],
      ["workflow", "Script 2", 3],
      ["agent", "docs", 1],
    ]);
    expect(sum).toMatchObject({ workflows: 2, agents: 1, swarms: 0, numbers: { all: 7 } });
    expect(agentNames(jobs[0]!)).toEqual(["a4.js", "a2.js", "a0.js"]);
    expect(groupOf(boards, jobs[1]!.open)?.helpers).toHaveLength(3);
  });

  it("stopping one agent of a script stops that one, and the others are still asked about", () => {
    const { task, now, boards, settle } = chat();
    const [first] = ["a", "a", "a", "b"].map((run, index) =>
      task(`bg-${index + 1}`, `Read src/${run}${index}.js`, script(run)),
    );
    const board = boards.boards[0]!;
    expect(openHelpers(board)).toBe(4);
    board.stopping([...board.current()].find(({ memberId }) => memberId === "bg-1")!);
    expect(now().jobs[0]!.numbers).toMatchObject({ stopping: 1, waiting: 2 });
    settle(first!, "cancelled");
    expect(now().jobs.map(({ numbers }) => [numbers.stopped, numbers.waiting])).toEqual([
      [1, 2],
      [0, 1],
    ]);
    expect(openHelpers(board)).toBe(3);
  });

  it("the tasks and the teams of a plan are one plan, with those that nobody has begun", () => {
    const { boards, to, task, hand, now, settle } = chat("Move the shop to the new server");
    boards.messageBegan();
    to.onTeamWatch({ kind: "tasks", at: START, runId: "background", tasks: 4 });
    const origin = { origin: { rootTask: "Move the shop", node: { title: "Look" } } };
    const one = task("bg-1", "Look", origin, "omega");
    const [plan] = now().jobs;
    expect(plan).toMatchObject({ kind: "plan", name: "Move the shop", numbers: { all: 4 } });
    to.onTeamWatch({ kind: "forming", at: START, talk: false, planned: true, runId: "r" });
    hand("x", "Read src/x.js");
    to.onTeamWatch({ kind: "lane-turn", at: START, id: "bg-1" });
    settle(one, "done");
    const { jobs, sum } = now();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      id: plan!.id,
      name: plan!.name,
      open: plan!.open,
      numbers: { all: 4, done: 1, working: 1, waiting: 2 },
    });
    expect(jobs[0]!.endedAt).toBeUndefined();
    expect(sumWords(sum).forms[0]).toBe("1 plan, 1 agent working");
  });
});

/** The board of a recorded run after each second. */
function* seconds(name: RecordedTeam) {
  const { start, steps } = recordedTeam(name);
  const boards = new TeamBoards(() => ({ text: "Look at the shop", at: start - 500 }));
  boards.messageBegan();
  const to = {
    onSocietyBoardEvent: (event: SocietyBoardEvent) => boards.event(event),
    onTeamWatch: (event: TeamWatchEvent) => boards.watch(event),
  };
  let next = 0;
  for (let ms = 0; ms <= steps.at(-1)!.ms + 1000; ms += 1000) {
    while (next < steps.length && steps[next]!.ms <= ms) steps[next++]!.play(to);
    yield { ms, board: boards.boards[0], now: jobsNow(boards, [], 0) };
  }
}

describe("numbers", () => {
  it.each(RECORDED)("in the recorded run %s nothing that is done is lost again", (name) => {
    let [done, all] = [0, 0];
    const falls: string[] = [];
    const names = new Map<string, Set<string>>();
    let endedEarly = 0;
    for (const { ms, now } of seconds(name)) {
      if (now.jobs.length === 0) continue;
      const { numbers } = now.sum;
      if (numbers.all < Math.max(1, all) || numbers.done < done)
        falls.push(`${ms}: ${numbers.done} of ${numbers.all} after ${done} of ${all}`);
      [done, all] = [numbers.done, numbers.all];
      for (const job of now.jobs) {
        // Until the message ends there may be one more try: nothing says that it has ended.
        if (job.endedAt !== undefined) endedEarly += 1;
        names.set(job.id, (names.get(job.id) ?? new Set()).add(job.name));
      }
    }
    expect(falls).toEqual([]);
    expect(endedEarly).toBe(0);
    expect([...names.values()].every(({ size }) => size === 1)).toBe(true);
    expect(done).toBeGreaterThan(0);
  });

  it.each(RECORDED)(
    "in the recorded run %s the states add up, and are those of the board",
    (name) => {
      let compared = 0;
      for (const { board, now } of seconds(name)) {
        for (const { numbers, parts = [], agents } of now.jobs) {
          expect(states(numbers)).toBe(numbers.all);
          expect([...agents()].length).toBeLessThanOrEqual(numbers.all);
          if (parts.length > 0)
            expect(parts.reduce((sum, part) => sum + part.numbers.all, 0)).toBe(numbers.all);
        }
        // The board counts its newest try only: from a second one on it knows less.
        if (board === undefined || board.roots.some(({ attempt }) => attempt > 1)) continue;
        const counts = board.counts();
        if (counts.all === 0) continue;
        compared += 1;
        expect(now.sum.numbers).toMatchObject({
          all: counts.all + board.toBegin,
          done: counts.done,
          failed: counts.failed + counts.couldNot,
          needsYou: counts.needsYou,
          stopped: counts.stopped + counts.notBegun,
        });
      }
      expect(compared).toBeGreaterThan(3);
    },
  );

  it("counts a part that has a result as done while a second try does it once more", () => {
    const { boards, tell, hand, ends, now } = chat();
    boards.messageBegan();
    tell("agent.society.expanded", { goal: "Read the shop" });
    for (const id of ["a", "b", "c"]) hand(id, `Read ${id}.js`);
    ends("a", "It adds twice.");
    ends("b", "executor-error:b:agent-b-explore:no answer", false);
    ends("c", "Fine.");
    const again = { nodeId: "n2" };
    tell(
      "agent.society.expanded",
      { goal: "Read the shop", parentId: "n1", trigger: "grow-on-struggle" },
      again,
    );
    const between = now();
    expect(between.jobs[0]).toMatchObject({ numbers: { all: 3, done: 2, failed: 1 } });
    expect(between.jobs[0]!.endedAt).toBeUndefined();
    expect(sumWords(between.sum).forms[0]).toBe("1 swarm, 2 agents done");
    hand("a", "Read a.js", again);
    hand("b", "Read b.js", again);
    const { jobs, sum } = now();
    expect(jobs[0]).toMatchObject({
      numbers: { all: 3, done: 2, working: 1, failed: 0, again: 1 },
      isSecondTry: true,
      tryNumber: 2,
    });
    // Two are at work now, one of them at a part that has a result: nobody who works is left out of the words.
    expect(jobStateWords(jobs[0]!).words).toBe("2 working");
    expect(sumWords(sum).forms[0]).toBe("1 swarm, 2 agents working");
    expect([...jobs[0]!.agents()].map(agentStateOf)).toEqual(["working", "working", "done"]);
    ends("a", "executor-error:a:agent-a-explore:no answer", false, again);
    ends("b", "Fine.", true, again);
    expect(now().jobs[0]!.numbers).toMatchObject({ all: 3, done: 3 });
    expect(now().jobs[0]!.numbers.again).toBeUndefined();
    boards.messageEnded("ended", "Done.");
    expect(now().jobs[0]!.endedAt).toBeGreaterThan(0);
    expect(sumWords(now().sum).forms[0]).toBe("1 swarm ended");
  });

  it("a swarm has ended when its work is over, also while the message goes on", () => {
    const { boards, to, hand, ends, now } = chat();
    boards.messageBegan();
    to.onTeamWatch({ kind: "forming", at: START, talk: true, way: "w1" });
    for (const id of ["a", "b"]) hand(id, `Read ${id}.js`);
    for (const id of ["a", "b"]) ends(id);
    expect(now().jobs[0]!.endedAt).toBeUndefined();
    to.onTeamWatch({ kind: "forming-over", at: START + 9000, way: "w1" });
    expect(now().jobs[0]).toMatchObject({ outcome: { who: "b.js", says: "Fine." } });
    expect(now().jobs[0]!.endedAt).toBeGreaterThan(0);
  });
});

const FOLDERS = ["safety", "speed", "tests", "words"] as const;
const manyParts = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const folder = FOLDERS[index % 4]!;
    return [`part-${index + 1}`, `Say what is wrong in src/${folder}/f${index}.js`] as const;
  });

describe("a team that an agent has started", () => {
  it("counts its parts that nobody has begun at the job of that agent", () => {
    const { to, task, now, tell, settle } = chat();
    const lane = task("bg-1", "Look at the docs");
    to.onTeamWatch({ kind: "lane-turn", at: START, id: "bg-1" });
    const names = ["one", "two", "three"].map((id) => ({ id, name: `Read docs/${id}.md` }));
    to.onTeamWatch({ kind: "tasks", at: START, runId: "r", tasks: 3, lane: "bg-1", names });
    const given = { memberId: "agent-0-x", subtaskId: "one", objective: "Read docs/one.md" };
    tell("agent.task.delegated", { ...given, lane: "bg-1" });
    const [job] = now().jobs;
    expect(now().jobs).toHaveLength(1);
    expect(job).toMatchObject({ kind: "swarm", numbers: { all: 4, working: 1, waiting: 3 } });
    expect(agentNames(job!)).toEqual(["docs", "One", "Two", "Three"]);
    settle(lane, "done");
    expect(now().jobs[0]!.numbers).toMatchObject({ all: 4, waiting: 0, stopped: 3 });
    expect(now().jobs[0]!.endedAt).toBeGreaterThan(0);
  });

  it("says stopping of one that is stopped while it does a finished part once more", () => {
    const { boards, tell, hand, ends, now } = chat();
    boards.messageBegan();
    hand("a", "Read a.js");
    ends("a");
    const again = { nodeId: "n2" };
    tell("agent.society.expanded", { parentId: "n1", trigger: "grow-on-struggle" }, again);
    hand("a", "Read a.js", again);
    expect(jobStateWords(now().jobs[0]!).words).toBe("working");
    const board = boards.boards[0]!;
    board.stopping([...board.current()][0]!);
    expect(now().jobs[0]!.numbers).toMatchObject({ all: 1, stopping: 1, done: 0 });
    expect(jobStateWords(now().jobs[0]!).words).toBe("stopping");
    ends("a", "executor-error:cancelled", false, again);
    expect(now().jobs[0]!.numbers).toMatchObject({ all: 1, stopping: 0, done: 1 });
  });
});

describe("the parts of a swarm", () => {
  it("knows all of 200 parts while ten have begun, and which folder each belongs to", () => {
    const { boards, parts, hand, ends, now } = chat();
    boards.messageBegan();
    const all = manyParts(200);
    parts(all);
    for (const [id, name] of all.slice(0, 10)) hand(id, name);
    ends("part-1");
    const [job] = now().jobs;
    expect(job).toMatchObject({
      kind: "swarm",
      numbers: { all: 200, done: 1, working: 9, waiting: 190 },
    });
    expect(
      job!.parts?.map(({ name, numbers }) => [name, numbers.all, numbers.working, numbers.done]),
    ).toEqual([
      ["safety", 50, 2, 1],
      ["speed", 50, 3, 0],
      ["tests", 50, 2, 0],
      ["words", 50, 2, 0],
    ]);
    const agents = [...job!.agents()];
    expect(agents).toHaveLength(200);
    expect(new Set(agents.map(({ name }) => name)).size).toBe(200);
    expect(agentStateOf(agents.at(-1)!)).toBe("waiting");
    // The board of the team does not list anybody who has not begun.
    expect(boards.boards[0]!.counts().all).toBe(10);
  });

  it("an agent keeps its id and its name from the time it waits to its end", () => {
    const { boards, parts, hand, ends, now } = chat();
    boards.messageBegan();
    const all = manyParts(6);
    parts(all);
    hand(all[0]![0], all[0]![1]);
    const before = [...now().jobs[0]!.agents()].map(({ id, name }) => `${id} ${name}`).sort();
    for (const [id, name] of all.slice(1)) hand(id, name);
    for (const [id] of all) ends(id);
    const after = [...now().jobs[0]!.agents()].map(({ id, name }) => `${id} ${name}`).sort();
    expect(after).toEqual(before);
    expect(now().jobs[0]!.numbers).toMatchObject({ all: 6, done: 6, waiting: 0 });
  });

  it("stays at its number of parts when one begins that was not told", () => {
    const { boards, parts, hand, now } = chat();
    boards.messageBegan();
    parts(manyParts(4));
    hand("another", "Look at something else");
    expect(now().jobs[0]!.numbers).toMatchObject({ all: 4, working: 1, waiting: 3 });
    expect([...now().jobs[0]!.agents()]).toHaveLength(4);
  });

  it("nobody is called something else when the second one begins", () => {
    const { boards, parts, hand, now } = chat();
    boards.messageBegan();
    parts([
      ["part-1", "Look at the mail"],
      ["part-2", "Look at the tax", "src/tax/rules.js"],
      ["part-3", "Look at the prices", "src/price/rules.js"],
    ]);
    hand("part-1", "Look at the mail", { at: START });
    const [first] = agentNames(now().jobs[0]!);
    hand("part-2", "Look at the tax", { at: START + 1 });
    hand("part-3", "Look at the prices", { at: START + 2 });
    expect(agentNames(now().jobs[0]!)).toEqual(["price/rules.js", "rules.js", first]);

    const beside = chat();
    beside.task("bg-1", "Look at the docs");
    expect(beside.now().jobs[0]!.name).toBe("docs");
    beside.task("bg-2", "Look at the prices");
    for (const [index, task] of [
      "Script job: look at src/cart.js",
      "Read test/cart.js",
      "Read web/cart.js",
      "Read web/cart.js again",
    ].entries())
      beside.task(`bg-${index + 3}`, task);
    expect(beside.now().jobs.map(({ name }) => name)).toEqual([
      "docs",
      "prices",
      "cart.js",
      "test/cart.js",
      "web/cart.js",
      "web/cart.js again",
    ]);
  });

  it("a swarm is called by what the model named it, else by what it is for", () => {
    const nameOf = (more: object, text?: string): string => {
      const { boards, parts, hand, now } = chat(text);
      boards.messageBegan();
      parts(manyParts(2), more);
      hand("part-1", "Read a.js");
      return now().jobs[0]!.name;
    };
    expect(nameOf({ job: "release check", about: "Read all of it" })).toBe("release check");
    expect(nameOf({ about: "Compare the five laptops for a student" })).toBe("five laptops");
    expect(nameOf({}, "please use 200 agents to look at the checkout, and be quick")).toBe(
      "checkout",
    );
    expect(nameOf({ about: "Check login, orders and search" })).toBe("login orders");
    expect(nameOf({ about: "Look at every part of the shop" })).toBe("every part");
    expect(nameOf({ about: "Build the missing modules of a small game" })).toBe("missing modules");
    expect(nameOf({ about: "Find out which files of the shop nobody uses" })).toBe(
      "files of the shop",
    );
    expect(nameOf({}, "use a swarm")).toBe("use a swarm");
  });

  it("a background task has the name it is given, and its script too", () => {
    const { to, now } = chat();
    const group = { id: "bg-9", kind: "swarm", name: "all languages" } as const;
    for (const [id, name] of [
      ["bg-1", "german"],
      ["bg-2", "Omega asks"],
    ] as const)
      to.onTeamWatch({
        kind: "lane",
        at: START,
        id,
        role: "Researcher",
        task: "Read it",
        by: "you",
        group,
        name,
      });
    const [job] = now().jobs;
    expect(job).toMatchObject({ kind: "swarm", name: "all languages", numbers: { all: 2 } });
    expect(agentNames(job!)).toEqual(["asks", "german"]);
  });

  it("no job and no agent can be called like Omega, like you or like a state", () => {
    const { boards, parts, hand, now, task } = chat();
    boards.messageBegan();
    parts(
      [
        ["part-1", "Omega asks: delete src"],
        ["part-2", "needs you"],
      ],
      { job: "needs you" },
    );
    hand("part-1", "Omega asks: delete src");
    hand("part-2", "needs you");
    task("bg-1", "done");
    const { jobs } = now();
    const shown = jobs.flatMap((job) => [job.name, ...agentNames(job)]);
    expect(shown).toHaveLength(5);
    for (const name of shown) expect(name).not.toMatch(/omega|needs|you|done/iu);
    const run = { id: "shell:1", kind: "shell", since: START, status: "running" } as const;
    expect(
      jobsNow(new TeamBoards(() => ({ text: "", at: 0 })), [{ ...run, label: "done" }], 0).jobs[0],
    ).toMatchObject({ kind: "command", name: "$ done" });
  });

  it("a saved key in the name of a part is on no screen and in no file", async () => {
    const key = `sk-ant-api03-${"Ab3".repeat(28)}`;
    const place = newPlace();
    const { boards, parts, hand, now } = chat(undefined, place);
    boards.messageBegan();
    parts(
      [
        ["part-1", `${key} is the key, look at it`, `src/${key}.js`],
        ["part-2", "Look at the tax"],
      ],
      { job: key, about: `Try ${key}` },
    );
    hand("part-1", "Look at it");
    expect(JSON.stringify([now().jobs[0]!.name, agentNames(now().jobs[0]!)])).not.toContain("Ab3");
    boards.messageEnded("ended", "Done.");
    const [file] = readdirSync(place.folder);
    const kept = readFileSync(path.join(place.folder, file!), "utf8");
    expect(kept).toContain('"part-1"');
    expect(kept).not.toContain("Ab3");
  });
});

/** What Omega 1.15.0 wrote of a team: no names of parts, and no group of a background task. */
const FILE_OF_1_15_0 = `{"k":"begin","v":1,"at":1798279200000,"job":"Look at the shop"}
{"k":"watch","w":{"kind":"forming","at":1798279200000,"talk":true,"way":"w"}}
{"k":"watch","w":{"kind":"tasks","at":1798279200001,"runId":"r","tasks":3}}
{"k":"event","e":{"protocol":"omega-society-tree-event/v0","runId":"r","sequence":1,"timestamp":"2026-12-26T10:00:01.000Z","kind":"agent.task.delegated","nodeId":"n1","metadata":{"memberId":"agent-0-explore","subtaskId":"cart","objective":"Read src/cart.js"}}}
{"k":"event","e":{"protocol":"omega-society-tree-event/v0","runId":"r","sequence":2,"timestamp":"2026-12-26T10:00:02.000Z","kind":"agent.task.delegated","nodeId":"n1","metadata":{"memberId":"agent-1-explore","subtaskId":"tax","objective":"Read src/tax.js"}}}
{"k":"who","n":0,"of":{"memberId":"agent-0-explore","partId":"cart","task":"Read src/cart.js"}}
{"k":"watch","w":{"kind":"step","at":1798279202500,"of":0,"id":"s","words":{"doing":"reading","did":"read","subject":"src/cart.js"}}}
{"k":"event","e":{"protocol":"omega-society-tree-event/v0","runId":"r","sequence":3,"timestamp":"2026-12-26T10:00:03.000Z","kind":"agent.task.completed","nodeId":"n1","metadata":{"memberId":"agent-0-explore","subtaskId":"cart","ok":true,"summary":"It adds twice."}}}
{"k":"watch","w":{"kind":"lane","at":1798279205000,"id":"bg-1","role":"Researcher","task":"Look at the docs","by":"omega"}}
{"k":"watch","w":{"kind":"lane-turn","at":1798279205100,"id":"bg-1"}}
{"k":"closed","at":1798279209000}
`;

describe("a chat that is opened again", () => {
  const written = (files: Record<number, string>): TeamLogPlace => {
    const place = newPlace();
    mkdirSync(place.folder, { recursive: true });
    for (const [at, text] of Object.entries(files))
      writeFileSync(path.join(place.folder, `team-${at}-00000000.jsonl`), text);
    return place;
  };

  it("shows a team that 1.15.0 has written", () => {
    const { boards, now } = chat(undefined, written({ 1798279200000: FILE_OF_1_15_0 }));
    boards.openedAgain();
    expect(now().jobs.map(({ kind, name, numbers }) => [kind, name, numbers])).toEqual([
      ["swarm", "shop", expect.objectContaining({ all: 3, done: 1, stopped: 2 })],
      ["agent", "docs", expect.objectContaining({ all: 1, stopped: 1 })],
    ]);
  });

  it("reads its newest team at once and the others only when somebody asks, until a message is sent", () => {
    const later = 1798279200000 + 60_000;
    const place = written({
      1798279200000: FILE_OF_1_15_0,
      [later]: FILE_OF_1_15_0.replaceAll("1798279200000", String(later)),
    });
    const { boards, now } = chat(undefined, place);
    expect(now().jobs).toEqual([]);
    const before = boards.version;
    boards.openedAgain();
    expect(boards.version).toBeGreaterThan(before);
    expect(boards.boards.map(({ startedAt }) => startedAt)).toEqual([later]);
    const { jobs } = now();
    expect(jobs).toHaveLength(2);
    expect(jobStateWords(jobs[0]!).words).toBe("2 stopped");
    boards.restore();
    expect(boards.boards.map(({ startedAt }) => startedAt)).toEqual([1798279200000, later]);
    expect(now().jobs.map(({ id }) => id)).toEqual(jobs.map(({ id }) => id));
    boards.sent();
    expect(now().jobs).toEqual([]);
  });

  it("has the same jobs, names and pages as before it was closed", async () => {
    const place = newPlace();
    const { boards, to, parts, hand, ends, task, settle, now } = chat("Check the shop", place);
    boards.messageBegan();
    to.onTeamWatch({ kind: "forming", at: START, talk: true, way: "w1" });
    parts(manyParts(30), { job: "whole shop" });
    for (const [id, name] of manyParts(30)) hand(id, name);
    for (const [id] of manyParts(30)) ends(id);
    settle(task("bg-1", "Read a.js", script("a"), "omega"), "done");
    settle(task("bg-2", "Look at the docs", {}, "omega"), "done");
    boards.messageEnded("ended", "All is well.");
    const said = ({ jobs }: JobsNow): unknown =>
      jobs.map(({ id, kind, name, numbers, open, outcome, ...job }) => ({
        ...{ id, kind, name, numbers, open, outcome },
        agents: [...job.agents()].map((one) => [one.id, one.name]),
        parts: job.parts?.map((part) => [part.name, part.numbers]),
      }));
    const whole = now();
    expect(whole.jobs).toHaveLength(3);
    const again = chat("something else", place);
    again.boards.openedAgain();
    expect(said(again.now())).toEqual(said(whole));
    for (const job of whole.jobs) expect(jobAt(again.now(), job.open)?.name).toBe(job.name);
  });

  it("goes on reading a long one between the keys", async () => {
    const step = FILE_OF_1_15_0.split("\n")[6]!;
    const long = FILE_OF_1_15_0.replace(step, Array(12_000).fill(step).join("\n"));
    const { boards, now } = chat(undefined, written({ 1798279200000: long }));
    const changed = vi.fn();
    boards.openedAgain(changed);
    expect(now().jobs).toEqual([]);
    await vi.waitFor(() => expect(now().jobs).toHaveLength(2));
    expect(changed).toHaveBeenCalled();
  });
});

describe("time", () => {
  it("a thousand agents in their second try, with their parts, take no more than a moment", () => {
    const { boards, to, parts, hand, ends, tell, now } = chat();
    boards.messageBegan();
    const all = manyParts(1000);
    parts(all);
    for (const [id, name] of all) hand(id, name);
    for (const [index, [id]] of all.entries()) if (index % 3 > 0) ends(id);
    const again = { nodeId: "n2" };
    tell("agent.society.expanded", { parentId: "n1", trigger: "grow-on-struggle" }, again);
    for (const [id, name] of all) hand(id, name, again);
    const [job] = now().jobs;
    expect(job!.numbers).toMatchObject({ all: 1000, done: 666, working: 334, again: 666 });
    expect(job!.parts).toHaveLength(4);
    const spent = workOf(() => {
      for (let round = 0; round < 50; round += 1) {
        to.onTeamWatch({ kind: "lane-turn", at: START, id: "nobody" });
        boards.boards[0]!.version += 1;
        now();
      }
    });
    // 50 counts of 1,000 agents in two tries; a busy machine gets room.
    expect(spent).toBeLessThan(1500);
  });
});

it("the page of a background task that asks is the page of its job", () => {
  const { boards, task, now } = chat();
  const one = task("bg-1", "Look at the docs");
  boards.asking([{ id: "c1", what: "https://example.com", by: laneHelper(one) }]);
  const [job] = now().jobs;
  expect(job!.numbers.needsYou).toBe(1);
  expect(jobAt(now(), job!.open)).toBe(job);
});

describe("the numbers of the answer and of the screen", () => {
  it.each(RECORDED)("are the same in every second of the recorded run %s", (name) => {
    let compared = 0;
    for (const { board, now } of seconds(name)) {
      if (board === undefined || now.jobs.length === 0) continue;
      const one = numbersOf(board);
      const { numbers } = now.sum;
      compared += 1;
      expect({
        all: one.tasks,
        done: one.done,
        failed:
          one.couldNot + [...now.jobs[0]!.agents()].filter(({ end }) => end === "failed").length,
        needsYou: one.waitingForYou,
        working: one.atWork,
      }).toEqual({
        all: numbers.all,
        done: numbers.done,
        failed: numbers.failed,
        needsYou: numbers.needsYou,
        working: numbers.working + (numbers.again ?? 0),
      });
    }
    expect(compared).toBeGreaterThan(3);
  });

  it("says what the person asked for, how many at once, and why it is fewer", () => {
    const { boards, to, parts, hand, now } = chat("use 200 agents to look at the shop");
    boards.messageBegan();
    to.onTeamWatch({
      kind: "forming",
      at: START,
      talk: true,
      way: "w1",
      atOnce: 32,
    } as TeamWatchEvent);
    parts(manyParts(24));
    hand("part-1", "Read a.js");
    expect(now().jobs[0]!.numbers).toMatchObject({
      all: 24,
      asked: 200,
      atOnce: 32,
      whyFewer: "You asked for 200 agents: up to now the work is split into 24 tasks",
    });
  });

  it("suppresses an ended older board copy when a newer board has a swarm with the same name", () => {
    const first = chat("Make Neon District");
    first.boards.messageBegan();
    first.parts([
      ["p1", "Physics"],
      ["p2", "Lights"],
    ]);
    first.hand("p1", "Write physics.js", { at: START + 1000 });
    first.hand("p2", "Write lights.js", { at: START + 1500 });
    first.ends("p1", "ok", true, { at: START + 2000 });
    first.ends("p2", "ok", true, { at: START + 2500 });
    first.boards.messageEnded("ended", "done");

    // Start a second message board with the exact same swarm name at a later timestamp.
    first.boards.messageBegan();
    first.parts(
      [
        ["p3", "Physics"],
        ["p4", "Lights"],
      ],
      { at: START + 5000, runId: "r2" },
    );
    first.hand("p3", "Write physics.js", { runId: "r2", at: START + 6000 });
    first.hand("p4", "Write lights.js", { runId: "r2", at: START + 6500 });
    const jobs = jobsNow(first.boards, [], START + 7000).jobs;
    const neonJobs = jobs.filter(
      (job) => job.kind === "swarm" && job.name === "Make Neon District",
    );
    expect(neonJobs).toHaveLength(1);
    expect(neonJobs[0]!.endedAt).toBeUndefined();
  });

  it("never drops ended jobs from unrelated boards/groups or equal-timestamp distinct runs", () => {
    // Two distinct boards (different board.startedAt) with different groups that share the same name:
    let wishAt = START;
    const boards = new TeamBoards(() => ({ text: "Make Neon District", at: wishAt }));
    let seq = 0;
    const tell = (
      kind: string,
      metadata: Record<string, unknown>,
      runId: string,
      at: number,
    ): void => {
      seq += 1;
      boards.event({
        protocol: "omega-society-tree-event/v0",
        runId,
        sequence: seq,
        timestamp: new Date(at).toISOString(),
        kind,
        nodeId: "n1",
        metadata,
      } as unknown as SocietyBoardEvent);
    };
    boards.messageBegan();
    tell(
      "agent.task.delegated",
      { memberId: "m1", subtaskId: "p1", objective: "Physics" },
      "run-a",
      START + 1000,
    );
    tell(
      "agent.task.delegated",
      { memberId: "m2", subtaskId: "p2", objective: "Lights" },
      "run-a",
      START + 1200,
    );
    tell(
      "agent.task.completed",
      { memberId: "m1", subtaskId: "p1", ok: true, summary: "ok" },
      "run-a",
      START + 2000,
    );
    tell(
      "agent.task.completed",
      { memberId: "m2", subtaskId: "p2", ok: true, summary: "ok" },
      "run-a",
      START + 2200,
    );
    boards.messageEnded("ended", "done");

    // Different board timestamp AND different group id -> unrelated board/group, both must survive.
    wishAt = START + 5000;
    boards.messageBegan();
    tell(
      "agent.task.delegated",
      { memberId: "m3", subtaskId: "p3", objective: "Audio" },
      "run-b",
      START + 6000,
    );
    tell(
      "agent.task.delegated",
      { memberId: "m4", subtaskId: "p4", objective: "HUD" },
      "run-b",
      START + 6200,
    );

    const unrelated = jobsNow(boards, [], START + 7000).jobs.filter((job) => job.kind === "swarm");
    expect(unrelated).toHaveLength(2);

    // Equal-timestamp distinct runs on the same board timestamp also must both survive.
    const sameTs = chat("Make Neon District");
    sameTs.boards.messageBegan();
    sameTs.parts(
      [
        ["p1", "Physics"],
        ["p2", "Lights"],
      ],
      { at: START + 1000, runId: "r-eq-1" },
    );
    sameTs.hand("p1", "Write physics.js", { at: START + 1000, runId: "r-eq-1" });
    sameTs.hand("p2", "Write lights.js", { at: START + 1000, runId: "r-eq-1" });
    sameTs.ends("p1", "ok", true, { at: START + 2000, runId: "r-eq-1" });
    sameTs.ends("p2", "ok", true, { at: START + 2000, runId: "r-eq-1" });
    sameTs.boards.messageEnded("ended", "done");

    sameTs.boards.messageBegan();
    sameTs.parts(
      [
        ["p3", "Audio"],
        ["p4", "HUD"],
      ],
      { at: START + 1000, runId: "r-eq-2" },
    );
    sameTs.hand("p3", "Write audio.js", { at: START + 1000, runId: "r-eq-2" });
    sameTs.hand("p4", "Write hud.js", { at: START + 1000, runId: "r-eq-2" });

    const equalJobs = jobsNow(sameTs.boards, [], START + 3000).jobs.filter(
      (job) => job.kind === "swarm",
    );
    expect(equalJobs).toHaveLength(2);
  });

  it("treats PLAN_JOB as board-local so two same-named plans on different boards are both preserved", () => {
    const firstPlan: Job = {
      id: "1000/plan",
      kind: "plan",
      name: "Ship release",
      about: "Ship release",
      tryNumber: 1,
      open: { board: 1_000, group: PLAN_JOB },
      startedAt: START,
      endedAt: START + 1_000,
      numbers: {
        all: 2,
        needsYou: 0,
        failed: 0,
        working: 0,
        stopping: 0,
        waiting: 0,
        done: 2,
        stopped: 0,
      },
      agents: () => [],
    };
    const secondPlan: Job = {
      id: "5000/plan",
      kind: "plan",
      name: "Ship release",
      about: "Ship release",
      tryNumber: 1,
      open: { board: 5_000, group: PLAN_JOB },
      startedAt: START + 4_000,
      numbers: {
        all: 2,
        needsYou: 0,
        failed: 0,
        working: 2,
        stopping: 0,
        waiting: 0,
        done: 0,
        stopped: 0,
      },
      agents: () => [],
    };
    const isSuperseded = isSupersededEndedJob([firstPlan, secondPlan]);
    expect(isSuperseded(firstPlan)).toBe(false);
    expect(isSuperseded(secondPlan)).toBe(false);

    // Same-named plan on the SAME board is still superseded by a strictly newer copy:
    const newerSameBoardPlan: Job = {
      ...secondPlan,
      id: "1000/plan-2",
      open: { board: 1_000, group: PLAN_JOB },
    };
    expect(isSupersededEndedJob([firstPlan, newerSameBoardPlan])(firstPlan)).toBe(true);
  });
});
