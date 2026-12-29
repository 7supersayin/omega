/** A plan of Omega on the real controller: its steps stand on the screen by name, from the plan to the answer. */
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TeamWatchEvent, ToldStep } from "../../society/member-watch.js";
import type { ChatBackgroundTask } from "../background-tasks.js";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { tellPlanJob } from "../workflow-job.js";
import {
  type Job,
  jobFar,
  jobKindWords,
  type JobsNow,
  jobsNow,
  jobStateWords,
  sumWords,
} from "./agent-groups.js";
import { createLiveTuiController } from "./live-controller.js";
import { TeamBoards } from "./team-boards.js";
import { LaneReports } from "./team-lanes.js";
import { playedLog } from "./team-recorded.test-helper.js";
import type { ChatTuiController } from "./types.js";

const node = (
  id: string,
  title: string,
  lane: string,
  role: string,
  dependsOn: readonly string[],
) => ({
  id,
  title,
  objective: `Objective of ${id}: ${title}.`,
  lane,
  role,
  dependsOn,
  successCriteria: [`${id} is there.`],
  expectedEvidence: ["a text"],
});
const TREE = JSON.stringify({
  mode: "tree",
  rationale: "One after the other.",
  nodes: [
    node("look", "Look at what is there", "researcher", "researcher", []),
    node("decide", "Decide how to build it", "society", "critic", ["look"]),
    node("join", "Bring it together", "direct", "integrator", ["decide"]),
  ],
});
const DECISION = JSON.stringify({
  protocol: "omega-chat-direct-decision/v1",
  status: "complete",
  decision: "All of it fits together.",
  evidenceUsed: [{ nodeId: "decide", summary: "three files" }],
  remainingRisks: [],
  nextActions: [],
});
const WISH = "create the game step by step";

class PlannedProvider implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  private called = false;
  constructor(private readonly decision: string) {}
  async generate(request: ModelRequest): Promise<ModelResponse> {
    const agent = request.agent.id;
    if (agent === "omega-chat-task-planner") return { content: TREE };
    if (JSON.stringify(request.messages).includes("VERDICT:"))
      return { content: 'VERDICT: CORRECT\n{"deliverables":[]}' };
    if (agent === "elastic-decomposer")
      return { content: '["Decide the parts.", "Decide the order."]' };
    if (agent === "omega-chat-direct-coordinator") return { content: this.decision };
    if (!this.called && request.tools?.some(({ name }) => name === "run_task_tree") === true) {
      this.called = true;
      return {
        content: "",
        toolCalls: [
          {
            id: "tree-1",
            name: "run_task_tree",
            arguments: { task: WISH, waitMs: 20_000, maxSteps: 8 },
          },
        ],
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { content: "The map and the cars exist." };
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const response = await this.generate(request);
    for (const toolCall of response.toolCalls ?? [])
      yield { kind: "model.stream.tool_call", toolCall };
    if (typeof response.content === "string" && response.content !== "")
      yield { kind: "model.stream.delta", content: response.content };
    yield { kind: "model.stream.completed", response };
  }
}

const planOf = ({ jobs }: JobsNow): Job | undefined => jobs.find(({ kind }) => kind === "plan");
const statesOf = (job: Job | undefined): string =>
  (job?.steps ?? []).map(({ state }) => state).join(", ");

describe("a plan on the screen", () => {
  let ws: string | undefined;
  let controller: ChatTuiController | undefined;
  afterEach(async () => {
    vi.unstubAllEnvs();
    await (controller?.shutdown?.() ?? Promise.resolve(controller?.stop()));
    if (ws !== undefined)
      await rm(ws, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });

  it.each([
    [
      "is done",
      DECISION,
      "done, done, done / done",
      { who: "Bring it together", says: "All of it fits together." },
    ],
    [
      "fails",
      "I think it fits.",
      "done, done, failed / 1 failed",
      { who: "Bring it together", says: "It gave no answer that Omega can use" },
    ],
  ])(
    "stands there with all its steps by name, and each step as the one who does it; the last one %s",
    async (_, decision, end, outcome) => {
      ws = await mkdtemp(path.join(tmpdir(), "omega-plan-job-"));
      execFileSync("git", ["-C", ws, "init", "--quiet"], { stdio: "ignore" });
      vi.stubEnv("OMEGA_HOME", path.join(ws, ".omega-home"));
      recordDirectoryTrustDecision({
        workspaceRoot: ws,
        decision: "trusted",
        sessionId: "trusted",
        env: process.env,
      });
      const live = createLiveTuiController({
        io: {
          provider: new PlannedProvider(decision),
          memory: new InMemoryMemoryStore(),
          workspace: ws,
        },
        args: [
          "--model",
          "fixture",
          "--max-retries",
          "0",
          "--no-society-auto",
          "--no-society-roster-seed",
        ],
        workspaceRoot: ws,
      });
      controller = live;
      const boards = new TeamBoards(() => ({ text: WISH, at: Date.now() }));
      let busy = false;
      let answer: string | undefined;
      let isOver = false;
      const seen: string[] = [];
      const wrong: string[] = [];
      const look = (): void => {
        const now = jobsNow(boards, [], Date.now());
        const plan = planOf(now);
        if (plan === undefined) return;
        const { needsYou, failed, working, stopping, waiting, done, stopped, all } = plan.numbers;
        if (needsYou + failed + working + stopping + waiting + done + stopped !== all)
          wrong.push(JSON.stringify(plan.numbers));
        // Whoever works on a step of the plan stands at the plan, and at no other job.
        if (now.jobs.length > 1)
          wrong.push(now.jobs.map(({ kind, name }) => `${kind} ${name}`).join(", "));
        const states = `${statesOf(plan)} / ${jobStateWords(plan).words}`;
        if (seen.at(-1) !== states) seen.push(states);
      };
      await live.start({
        onMessage: (message) => {
          if (message.role === "assistant" && message.id.startsWith("a-final-"))
            answer = message.text;
        },
        onStreamDelta: () => {},
        onStreamEnd: () => {},
        onTool: () => {},
        onThinking: () => {},
        onModelOptions: () => {},
        onExit: () => {},
        onStatus: (next) => {
          if (typeof next.busy !== "boolean" || next.busy === busy) return;
          busy = next.busy;
          if (busy) boards.messageBegan();
          else {
            boards.messageEnded(answer === undefined ? "failed" : "ended", answer);
            isOver = answer !== undefined;
          }
        },
        onApproval: (request) => void live.resolveApproval(request.id, "once"),
        onTeamWatch: (event) => {
          boards.watch(event);
          look();
        },
        onSocietyBoardEvent: (event) => {
          boards.event(event);
          look();
        },
      });
      live.setWorkflowMode?.("organism" as never);
      live.submit(WISH);
      await vi.waitFor(() => expect(isOver).toBe(true), { timeout: 45_000 });
      const plan = planOf(jobsNow(boards, [], Date.now()))!;
      expect(plan.steps?.map(({ name }) => name)).toEqual([
        "Look at what is there",
        "Decide how to build it",
        "Bring it together",
      ]);
      expect(plan).toMatchObject({
        name: "create the game",
        about: "3 steps, one after the other",
      });
      expect(jobKindWords(plan)).toBe("plan");
      expect(seen[0]).toBe("waiting, waiting, waiting / waiting");
      expect(seen).toContain("working, waiting, waiting / 1 working");
      expect(seen.some((one) => one.startsWith("done, working, waiting / "))).toBe(true);
      // Each step waits for the one before, so no two of them ever work.
      expect(seen.filter((one) => one.startsWith("working, working"))).toEqual([]);
      expect(seen.some((one) => one.startsWith("done, done, working / "))).toBe(true);
      expect(seen.at(-1)).toBe(end);
      expect(plan.outcome).toEqual(outcome);
      expect(wrong).toEqual([]);
      expect(jobFar(plan, Date.now())).toEqual({
        done: end.includes("failed") ? "2" : "3",
        rest: "of 3 steps done",
      });
      expect(plan.endedAt).toBeDefined();
      expect(plan.steps?.[0]?.found).toBe("The map and the cars exist.");
      expect(sumWords(jobsNow(boards, [], Date.now()).sum).forms[0]).toBe("1 plan ended");
    },
    60_000,
  );
});

describe("the steps of a plan, told one by one", () => {
  const at = Date.parse("2026-12-27T10:00:00.000Z");
  const board = (hasPlan = true) => {
    const boards = new TeamBoards(() => ({ text: WISH, at }));
    boards.messageBegan();
    let clock = at;
    const tell = (event: Record<string, unknown>): void =>
      boards.watch({ at: (clock += 1_000), ...event } as unknown as TeamWatchEvent);
    if (hasPlan) tellPlanJob((event) => tell({ ...event, at: undefined }), JSON.parse(TREE));
    const plan = (): Job => planOf(jobsNow(boards, [], clock))!;
    return { boards, tell, plan };
  };
  const step = (id: string, is: ToldStep["is"], found?: string) => ({
    kind: "job",
    id: "plan",
    steps: [{ id, is, ...(found === undefined ? {} : { found }) }],
  });

  it("goes when Omega began nothing of it, and what was left out is said when it began some", () => {
    const aside = board();
    expect(statesOf(aside.plan())).toBe("waiting, waiting, waiting");
    aside.boards.messageEnded("ended", "I did it myself.");
    expect(jobsNow(aside.boards, [], at).jobs).toEqual([]);

    const half = board();
    half.tell(step("look", "working"));
    half.tell(step("look", "done", "There is a map."));
    half.boards.messageEnded("ended", "Done.");
    expect(statesOf(half.plan())).toBe("done, stopped, stopped");
    expect(half.plan().steps?.[1]?.found).toBe("Omega answered without this step");
    expect(half.plan().outcome).toEqual({ who: "Look at what is there", says: "There is a map." });
  });

  it("runs a step again after it failed, and never shows the old reason beside the new try", () => {
    const { tell, plan } = board();
    tell(step("look", "failed", "no answer"));
    expect(plan().steps?.[0]).toMatchObject({ state: "failed", found: "No answer" });
    tell(step("look", "working"));
    expect(plan().steps?.[0]).toMatchObject({ state: "working" });
    expect(plan().steps?.[0]?.found).toBeUndefined();
    expect(plan().steps?.[0]?.endedAt).toBeUndefined();
  });

  it("counts the parts of a step's team that nobody has begun, and one who waits with a finished part once more", () => {
    const { boards, tell, plan } = board();
    let sequence = 0;
    const team = (kind: string, nodeId: string, metadata: Record<string, unknown>): void => {
      sequence += 1;
      boards.event({
        protocol: "omega-society-tree-event/v0",
        runId: "r",
        sequence,
        timestamp: new Date(at + 60_000 + sequence * 1_000).toISOString(),
        kind,
        nodeId,
        metadata,
      } as unknown as SocietyBoardEvent);
    };
    const one = { memberId: "agent-a-explore", subtaskId: "a", objective: "Read a.js" };
    tell({ kind: "forming", talk: false, planned: true, way: "w1", node: "look", runId: "r" });
    const names = ["a", "b", "c"].map((id) => ({ id, name: `Read ${id}.js` }));
    tell({ kind: "tasks", runId: "r", tasks: 3, names });
    team("agent.task.delegated", "n1", one);
    // Two steps are still to come, one of them for an agent.
    expect(plan().numbers).toMatchObject({ all: 4, working: 1, waiting: 3 });
    expect([...plan().agents()].map(({ name }) => name)).toEqual(["a.js", "b.js", "c.js"]);
    boards.messageEnded("ended", "Done.");
    expect(plan().numbers).toMatchObject({ waiting: 0 });

    const other = board();
    other.tell({
      kind: "forming",
      talk: false,
      planned: true,
      way: "w1",
      node: "look",
      runId: "r",
    });
    const tellTeam = (kind: string, nodeId: string, metadata: Record<string, unknown>): void => {
      sequence += 1;
      other.boards.event({
        protocol: "omega-society-tree-event/v0",
        runId: "r",
        sequence,
        timestamp: new Date(at + 60_000 + sequence * 1_000).toISOString(),
        kind,
        nodeId,
        metadata,
      } as unknown as SocietyBoardEvent);
    };
    tellTeam("agent.task.delegated", "n1", one);
    tellTeam("agent.task.completed", "n1", { ...one, ok: true, summary: "Fine." });
    tellTeam("agent.society.expanded", "n2", { parentId: "n1", trigger: "grow-on-struggle" });
    tellTeam("agent.task.delegated", "n2", one);
    for (const id of ["look", "decide", "join"]) other.tell(step(id, "done", "Fine."));
    for (const helper of other.plan().agents()) helper.queued = true;
    other.boards.boards[0]!.version += 1;
    expect(other.plan().numbers.again).toBeUndefined();
    expect(other.plan().endedAt).toBeUndefined();
  });

  it("calls the agent of a step by what the step is about, and keeps the whole title on the step", () => {
    const { tell, plan } = board();
    const titles = [
      ["look", "Look at the MacBook Air M4", "MacBook Air M4"],
      ["decide", "Audit authentication", "authentication"],
      // Nothing is left of it without its verb.
      ["join", "Check it", "Check it"],
    ] as const;
    const lanes = new LaneReports(
      (event) => tell({ ...event }),
      () => [],
    );
    for (const [id, title] of titles)
      lanes.began(
        {
          id: `bg-${id}`,
          target: "Researcher",
          task: "Do it well.",
          status: "running",
          startedAt: new Date(at).toISOString(),
          origin: { rootTask: WISH, node: { id, title } },
        } as unknown as ChatBackgroundTask,
        "omega",
      );
    expect([...plan().agents()].map(({ name }) => name).reverse()).toEqual(
      titles.map(([, , name]) => name),
    );
    expect(plan().steps?.map(({ name }) => name)).toEqual([
      "Look at what is there",
      "Decide how to build it",
      "Bring it together",
    ]);
  });

  it("says that a task of the background is over before the step that waited for it begins, also while its end is still being saved", () => {
    const { boards, tell, plan } = board();
    const task = {
      id: "bg-1",
      target: "researcher",
      task: "Look at what is there.",
      status: "running",
      startedAt: new Date(at + 1_000).toISOString(),
      origin: { rootTask: WISH, node: { id: "look", title: "Look at what is there" } },
    } as unknown as ChatBackgroundTask;
    const lanes = new LaneReports(
      (event) => boards.watch(event),
      () => [task],
    );
    lanes.began(task, "omega");
    lanes.inOrder({ kind: "lane-turn", at: at + 2_000, id: "bg-1" });
    expect(statesOf(plan())).toBe("working, waiting, waiting");
    Object.assign(task, { status: "done", result: "There is a map." });
    lanes.inOrder({
      kind: "forming",
      at: at + 3_000,
      talk: false,
      planned: true,
      way: "w1",
      node: "decide",
      runId: "r",
    } as TeamWatchEvent);
    expect(statesOf(plan())).toBe("done, working, waiting");
    expect(plan().steps?.[0]?.found).toBe("There is a map.");
    lanes.settled(); // its own end comes when it is saved, and is not told twice
    expect(statesOf(plan())).toBe("done, working, waiting");
    tell(step("join", "waiting"));
    expect(plan().numbers.done).toBe(1);
  });

  it("goes on while its team does a finished part once more, and does not say that this one works after you stopped it", () => {
    const { boards, tell, plan } = board();
    let sequence = 0;
    const team = (kind: string, nodeId: string, metadata: Record<string, unknown>): void => {
      sequence += 1;
      boards.event({
        protocol: "omega-society-tree-event/v0",
        runId: "r",
        sequence,
        timestamp: new Date(at + 60_000 + sequence * 1_000).toISOString(),
        kind,
        nodeId,
        metadata,
      } as unknown as SocietyBoardEvent);
    };
    const hand = (nodeId: string): void =>
      team("agent.task.delegated", nodeId, {
        memberId: "agent-a-explore",
        subtaskId: "a",
        objective: "Read a.js",
      });
    tell(step("look", "done", "There is a map."));
    tell({ kind: "forming", talk: false, planned: true, way: "w1", node: "decide", runId: "r" });
    team("agent.society.expanded", "n1", { goal: "Decide how to build it" });
    hand("n1");
    team("agent.task.completed", "n1", {
      memberId: "agent-a-explore",
      subtaskId: "a",
      ok: true,
      summary: "Three files.",
    });
    team("agent.society.expanded", "n2", {
      goal: "Decide how to build it",
      parentId: "n1",
      trigger: "grow-on-struggle",
    });
    hand("n2");
    expect(plan()).toMatchObject({
      numbers: { working: 0, done: 1, again: 1 },
      isSecondTry: true,
      tryNumber: 2,
    });
    expect(plan().steps?.[1]).toMatchObject({ state: "working" });
    expect(jobStateWords(plan()).words).toBe("1 working");
    // Nobody but the one who does it again is open: the plan has not ended all the same.
    for (const id of ["decide", "join"]) tell(step(id, "done", "Fine."));
    expect(plan().endedAt).toBeUndefined();
    expect(jobStateWords(plan()).words).toBe("1 working");
    boards.boards[0]!.stoppingJob("plan");
    expect(plan().numbers.again).toBeUndefined();
    expect(jobStateWords(plan()).words).not.toContain("working");
  });

  it("a script is a workflow with its agents, whichever of the two is told first", () => {
    const { boards, tell } = board(false);
    const lane = (id: string, name: string) => ({
      kind: "lane",
      id,
      role: "researcher",
      task: `Look at ${name}`,
      by: "omega",
      name,
      group: { id: "osr-1", kind: "workflow" },
    });
    tell(lane("bg-1", "cart"));
    tell({
      kind: "job",
      id: "osr-1",
      what: "workflow",
      about: "a script that starts agents",
      steps: [],
    });
    tell(lane("bg-2", "prices"));
    tell({ kind: "lane-turn", id: "bg-1" });
    tell({ kind: "job", id: "osr-1", stage: "Look at each file", steps: [] });
    const script = (): Job => jobsNow(boards, [], at).jobs.find(({ kind }) => kind === "workflow")!;
    expect(script()).toMatchObject({
      name: "Script",
      about: "Look at each file",
      numbers: { all: 2, working: 1, waiting: 1 },
    });
    expect(script().steps).toBeUndefined();
    expect([...script().agents()].map(({ name }) => name).sort()).toEqual(["cart", "prices"]);
    expect(jobFar(script(), at)).toEqual({ done: "0", rest: "of 2 done" });
    tell({ kind: "lane-end", id: "bg-1", how: "done", text: "Slow." });
    tell({ kind: "lane-end", id: "bg-2", how: "done", text: "Fine." });
    // It can start more of them: until its own end it goes on.
    expect(jobStateWords(script()).words).toBe("waiting");
    expect(script().endedAt).toBeUndefined();
    tell({ kind: "job", id: "osr-1", steps: [], end: { how: "done", text: "" } });
    expect(jobStateWords(script()).words).toBe("done");
    expect(script().endedAt).toBeDefined();
  });

  it("stands there again when the chat is opened on another day, and a step that was at work says why it stopped", () => {
    const lines = [{ k: "begin", v: 1, at, job: "", hand: true }].map((one) => JSON.stringify(one));
    const boards = new TeamBoards(() => ({ text: "", at }));
    const tell = (event: Record<string, unknown>): void => {
      const w = { at: at + lines.length * 1_000, ...event } as unknown as TeamWatchEvent;
      boards.watch(w);
      lines.push(JSON.stringify({ k: "watch", w }));
    };
    tell({
      kind: "job",
      id: "bg-1",
      what: "workflow",
      name: "release check",
      about: "3 steps",
      steps: ["version", "links", "publish"].map((id) => ({ id, name: id, is: "waiting" })),
    });
    tell({
      kind: "job",
      id: "bg-1",
      steps: [{ id: "version", is: "done", found: "Set to 2.4.0" }],
    });
    tell({
      kind: "job",
      id: "bg-1",
      steps: [
        { id: "links", is: "needs you", asks: { text: "Yes?", command: "/workflow-approve bg-1" } },
      ],
    });
    expect(jobsNow(boards, [], at).jobs[0]?.numbers).toMatchObject({ all: 1, needsYou: 1 });
    // Nobody of it is an agent: the team of a chat that was closed is there all the same.
    const again = playedLog(lines.join("\n"))!;
    const [job] = [...again.jobs.all()];
    expect(
      [...job!.steps.values()].map(({ name, is, found, asks }) => [name, is, found, asks]),
    ).toEqual([
      ["version", "done", "Set to 2.4.0", undefined],
      ["links", "stopped", "Omega was closed", undefined],
      ["publish", "stopped", "It was not begun", undefined],
    ]);
    expect(again.endedAt).toBeDefined();
  });
});
