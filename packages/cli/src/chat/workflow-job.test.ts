import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type AgentSpec,
  createOmega,
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ToolDefinition,
} from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { currentHelper, type TeamWatchEvent } from "../society/member-watch.js";
import { createChatBackgroundRuntime } from "./background-runtime.js";
import { browserOriginPolicyFromConfig } from "./browser-origin-policy.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import {
  createSavedWorkflowControlSlashCommands,
  createSavedWorkflowDecisionRegistry,
  createSavedWorkflowSlashCommand,
} from "./saved-workflow-lane.js";
import { loadSavedWorkflows } from "./saved-workflows.js";
import { SettledLaneResults } from "./settled-lane-results.js";
import {
  agentNow,
  type Job,
  jobFar,
  jobKindWords,
  jobsNow,
  jobStateWords,
  sumWords,
} from "./tui/agent-groups.js";
import { TeamBoards } from "./tui/team-boards.js";
import { LaneReports } from "./tui/team-lanes.js";
import { cleaned } from "./tui/team-recorded.test-helper.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const step = (id: string, kind: string, config: object, label?: string) => ({
  id,
  kind,
  config,
  ...(label === undefined ? {} : { label }),
});
const inLine = (ids: readonly string[]) =>
  ids.slice(1).map((target, at) => ({ id: `e${at}`, source: ids[at]!, target }));

/** Five steps by name; what goes in is none. */
const RELEASE = {
  id: "release-check",
  name: "Release check",
  entryNodeIds: ["input"],
  nodes: [
    { id: "input", kind: "input" },
    step("version", "agent", { input: "Step version: {{input}}" }, "version"),
    step("links", "agent", { input: "Step links" }, "links"),
    step("tests", "agent", { input: "Step tests" }, "tests"),
    step(
      "yes",
      "approval",
      { approvalId: "release-approval", reason: "Read the notes first." },
      "your answer",
    ),
    step("publish", "output", { input: "Version 2.4.0 is ready" }, "publish"),
  ],
  edges: inLine(["input", "version", "links", "tests", "yes", "publish"]),
};
const WITHOUT_YES = {
  ...RELEASE,
  nodes: RELEASE.nodes.filter(({ id }) => id !== "yes"),
  edges: inLine(["input", "version", "links", "tests", "publish"]),
};

/** Holds each request until the test lets it go. */
class HeldProvider implements ModelProvider {
  readonly id = "held-provider";
  readonly supports = ["text"] as const;
  readonly asked: string[] = [];
  private readonly held: ((response: ModelResponse) => void)[] = [];
  isFree = false;
  async generate(request: ModelRequest): Promise<ModelResponse> {
    const said = JSON.stringify(request.messages.at(-1)?.content ?? "");
    this.asked.push(said);
    if (this.isFree) return { content: `Answer to ${said.slice(1, 14)}` };
    return new Promise((resolve, reject) => {
      this.held.push(resolve);
      request.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  }
  async answer(response: ModelResponse): Promise<void> {
    await until(() => this.held.length > 0, "a request");
    this.held.shift()!(response);
  }
}

async function until(check: () => boolean, what: string, ms = 5_000): Promise<number> {
  const from = Date.now();
  while (!check()) {
    if (Date.now() - from > ms) throw new Error(`waited in vain for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return Date.now() - from;
}

const READ_FILE = {
  name: "file_read",
  description: "Reads a file.",
  inputSchema: { type: "object", properties: { path: { type: "string" } } },
  annotations: { readOnly: true, risk: "low", provenance: { kind: "local" } },
  execute: async () => ({ ok: true, content: "text" }),
} as unknown as ToolDefinition;

/** A chat with its real background runtime and the boards of the screen, wired as the full-screen chat wires them. */
async function chatWith(
  workflow: object,
  options: { readonly isShown?: boolean; readonly isWatched?: boolean } = {},
) {
  const make = (prefix: string): string => {
    const root = mkdtempSync(path.join(tmpdir(), prefix));
    roots.push(root);
    return root;
  };
  const home = make("omega-wfj-home-");
  const root = make("omega-wfj-ws-");
  mkdirSync(path.join(root, ".omega/workflows"), { recursive: true });
  writeFileSync(
    path.join(root, ".omega/workflows/release-check.workflow.json"),
    JSON.stringify(workflow),
  );
  const env = { OMEGA_HOME: home, OMEGA_APPROVER: "somebody" } as NodeJS.ProcessEnv;
  recordDirectoryTrustDecision({
    workspaceRoot: root,
    decision: "trusted",
    sessionId: "trusted",
    env,
  });
  const provider = new HeldProvider();
  const memory = new InMemoryMemoryStore();
  const tools = [READ_FILE];
  const app = createOmega({ providers: [provider], memory, tools });
  const agent: AgentSpec = {
    id: "omega-chat",
    name: "Omega Chat",
    instructions: "fixture",
    model: provider.id,
    tools: ["file_read"],
  };
  const sessionStore = new InMemoryDurableRunStore();
  const sessionRecord = await sessionStore.create({
    agent,
    input: { input: "", sessionId: "chat", workspaceId: "project" },
    metadata: { chatSessionId: "chat", projectId: "project" },
  });
  const boards = new TeamBoards(() => ({ text: "", at: Date.now() }));
  const events: TeamWatchEvent[] = [];
  const hear = cleaned({
    onSocietyBoardEvent: (event) => boards.event(event),
    onTeamWatch: (event) => boards.watch(event),
  });
  const watch = (event: TeamWatchEvent): void => {
    events.push(event);
    hear.onTeamWatch(event);
  };
  const lines: string[] = [];
  const write = (text: string): boolean => {
    lines.push(
      ...text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    );
    return true;
  };
  const io = { stdout: { write }, env } as never;
  const settled = new SettledLaneResults();
  const isShown = options.isShown !== false;
  const isWatched = options.isWatched ?? isShown;
  const reports = new LaneReports(watch, () => runtime.tasks);
  const runtime = await createChatBackgroundRuntime({
    browserOriginPolicy: browserOriginPolicyFromConfig({}),
    app,
    provider,
    memory,
    tools,
    io,
    isTty: false,
    json: false,
    sessionStore,
    sessionRecord,
    sessionId: "chat",
    projectId: "project",
    workspaceRoot: root,
    getAgentSpec: () => agent,
    getHistory: () => [],
    approvedCommandPrefixes: () => [],
    ...(isWatched
      ? {
          onTeamWatch: watch,
          onTaskStarted: (task: never) => reports.began(task, "you"),
          showsJobs: isShown,
        }
      : {}),
    onTaskSettled: (event: never) => {
      if (isWatched) reports.settled();
      const line = settled.add(event, "chat");
      if (line !== undefined) write(line);
    },
  } as never);
  const input = {
    workspaceRoot: root,
    env,
    io,
    json: false,
    getRuntime: () => app.runtime,
    getAgentSpec: () => agent,
    getTools: () => tools,
    getSessionId: () => "chat",
    projectId: "project",
    backgroundRuntime: runtime,
  };
  const decisions = createSavedWorkflowDecisionRegistry();
  const [descriptor] = loadSavedWorkflows(root, () => false, { env }).accepted;
  const command = createSavedWorkflowSlashCommand(descriptor!, input, decisions);
  const [approve] = createSavedWorkflowControlSlashCommands(input, decisions);
  const run = (line: string) =>
    (line.startsWith("/workflow-approve") ? approve! : command).run(line, {} as never);
  const now = () => jobsNow(boards, [], Date.now());
  const job = (): Job => now().jobs[0]!;
  return { provider, boards, events, lines, runtime, decisions, run, now, job };
}

const steps = (job: Job | undefined): string[] =>
  (job?.steps ?? []).map(({ name, state, now, found }) =>
    [name, state, now, found].filter((one) => one !== undefined).join(" | "),
  );

describe("a saved workflow on the screen", { timeout: 60_000 }, () => {
  it("is one job with its steps by name from the first moment, and says what its agent does", async () => {
    const chat = await chatWith(RELEASE);
    await chat.run("/release-check 2.4.0");
    await until(() => chat.provider.asked.length === 1, "the first agent");
    expect(chat.now().jobs).toHaveLength(1);
    expect(chat.job()).toMatchObject({
      kind: "workflow",
      name: "release check",
      about: "5 steps, one after the other",
      tryNumber: 1,
    });
    expect(steps(chat.job())).toEqual([
      "version | working",
      "links | waiting",
      "tests | waiting",
      "your answer | waiting",
      "publish | waiting",
    ]);
    // The agents that will come for a step wait for their turn.
    expect(chat.job().numbers).toMatchObject({ all: 3, working: 1, waiting: 2, done: 0 });
    expect(sumWords(chat.now().sum).forms[0]).toBe("1 workflow, 1 agent working");
    expect(jobKindWords(chat.job())).toBe("workflow");

    await chat.provider.answer({ content: "Set to 2.4.0. All good." });
    await until(() => chat.provider.asked.length === 2, "the second agent");
    expect(steps(chat.job()).slice(0, 2)).toEqual([
      "version | done | Set to 2.4.0. All good.",
      "links | working",
    ]);
    await chat.provider.answer({
      content: "",
      toolCalls: [{ id: "c1", name: "file_read", arguments: { path: "README.md" } }],
    });
    await until(() => chat.provider.asked.length === 3, "the answer of the tool");
    const [links] = [...chat.job().agents()];
    expect(links).toMatchObject({ name: "links", stepCount: 1 });
    expect(links!.steps[0]!.words).toMatchObject({ did: "read", subject: "README.md" });
    expect(agentNow(links!)).toBeUndefined();
    expect(jobStateWords(chat.job()).words).toBe("1 working");
    expect(jobFar(chat.job(), Date.now())).toEqual({ done: "1", rest: "of 5 steps done" });
    await chat.runtime.shutdown();
  });

  it("needs you within a second when a step waits for your yes, with its words and the command that answers it", async () => {
    const chat = await chatWith(RELEASE);
    chat.provider.isFree = true;
    await chat.run("/release-check 2.4.0");
    await until(() => chat.decisions.parked("bg-1"), "the question");
    await until(() => chat.job()?.numbers.needsYou === 1, "somebody who needs you", 1_000);
    expect(jobStateWords(chat.job())).toEqual({ is: "needs you", words: "1 needs you" });
    expect(chat.job().steps?.[3]).toMatchObject({
      name: "your answer",
      state: "needs you",
      now: "Read the notes first.",
      found: "/workflow-approve bg-1 [--reject --reason <why>]",
      asks: {
        text: "Read the notes first.",
        command: "/workflow-approve bg-1 [--reject --reason <why>]",
      },
    });
    expect(chat.job().now).toEqual({
      who: "your answer",
      does: "Needs your yes before it goes on",
    });
    expect(sumWords(chat.now().sum)).toMatchObject({
      needsYou: "1 needs you",
      kinds: "1 workflow",
      forms: ["1 workflow"],
    });
    expect(jobFar(chat.job(), Date.now())).toEqual({ done: "3", rest: "of 5 steps done" });
    // Nobody works on it now, so the list of what runs beside the chat names it as before.
    expect(chat.boards.hasTask("bg-1")).toBe(false);

    await chat.run("/workflow-approve bg-1 --reason looks good");
    await until(() => chat.job().endedAt !== undefined, "the end");
    expect(steps(chat.job()).slice(3)).toEqual([
      "your answer | done | You said yes",
      "publish | done | Version 2.4.0 is ready",
    ]);
    expect(chat.job().numbers).toMatchObject({ all: 3, done: 3, needsYou: 0, waiting: 0 });
    expect(chat.job().outcome).toEqual({ who: "publish", says: "Version 2.4.0 is ready" });
    expect(jobStateWords(chat.job()).words).toBe("done");
    expect(sumWords(chat.now().sum).forms[0]).toBe("1 workflow ended");
    await chat.runtime.shutdown();
  });

  it("writes two lines into the chat, that it has begun and that it is done, and none with an id", async () => {
    const chat = await chatWith(WITHOUT_YES);
    chat.provider.isFree = true;
    await chat.run("/release-check 2.4.0");
    await until(() => chat.runtime.tasks[0]?.status === "done", "the end");
    await until(() => chat.lines.length >= 2, "its last line");
    expect(chat.lines).toHaveLength(2);
    expect(chat.lines.join("\n")).not.toContain("bg-");
    expect(chat.lines[0]).toBe("Release check has begun. It goes on while you write.");
    await chat.runtime.shutdown();
  });

  it("says once that it needs you, with the command; and the line chat hears every step as before", async () => {
    const shown = await chatWith(RELEASE);
    shown.provider.isFree = true;
    await shown.run("/release-check");
    await until(() => shown.decisions.parked("bg-1"), "the question");
    await shown.run("/workflow-approve bg-1");
    await until(() => shown.lines.length >= 4, "all lines");
    expect(shown.lines.slice(1, 3)).toEqual([
      "Release check needs your yes before it goes on: “Read the notes first.” Answer with /workflow-approve bg-1 [--reject --reason <why>]",
      "You said yes. Release check goes on.",
    ]);
    expect(shown.lines).toHaveLength(4);
    await shown.runtime.shutdown();
  });

  // Another part of the line chat can listen to the steps: that alone takes no line away.
  it.each([false, true])(
    "lets the line chat hear every step as before, also when somebody watches it (%s)",
    async (isWatched) => {
      const line = await chatWith(RELEASE, { isShown: false, isWatched });
      line.provider.isFree = true;
      await line.run("/release-check");
      await until(() => line.decisions.parked("bg-1"), "the question");
      expect(line.lines).toEqual([
        "Started background workflow bg-1: /release-check — /task bg-1 to follow, /tasks to list.",
        "bg-1 /release-check: step input done (1 attempt) (1/6 steps)",
        "bg-1 /release-check: step version done (1 attempt) (2/6 steps)",
        "bg-1 /release-check: step links done (1 attempt) (3/6 steps)",
        "bg-1 /release-check: step tests done (1 attempt) (4/6 steps)",
        "bg-1 /release-check: step your answer waiting (1 attempt) (4/6 steps)",
        "bg-1 /release-check is waiting for approval release-approval (step yes) — /workflow-approve bg-1 [--reject --reason <why>]",
      ]);
      expect(line.events.length > 0).toBe(isWatched);
      line.lines.length = 0;
      await line.run("/workflow-approve bg-1");
      expect(line.lines[0]).toBe(
        "Approved release-approval: decision accepted; bg-1 is resuming. Follow it with /task bg-1.",
      );
      await line.runtime.shutdown();
    },
  );

  it("is stopped as a whole: the step at work is stopped, the later ones were not begun, and the states add up", async () => {
    const chat = await chatWith(RELEASE);
    await chat.run("/release-check");
    await until(() => chat.provider.asked.length === 1, "the first agent");
    chat.boards.boards[0]!.stoppingJob("bg-1");
    expect(jobStateWords(chat.job()).words).toBe("1 stopping");
    expect(steps(chat.job()).slice(0, 2)).toEqual(["version | stopping", "links | waiting"]);
    await chat.runtime.cancelBackgroundTask("bg-1", false);
    await until(() => chat.job()?.endedAt !== undefined, "the end");
    expect(steps(chat.job()).map((one) => one.split(" | ")[1])).toEqual([
      "stopped",
      "stopped",
      "stopped",
      "stopped",
      "stopped",
    ]);
    expect(chat.job().numbers).toMatchObject({
      all: 3,
      stopped: 3,
      working: 0,
      waiting: 0,
      failed: 0,
    });
    expect(chat.boards.boards[0]!.endedAt).toBeDefined();
    await chat.runtime.shutdown();
  });

  it("names the step that failed and why", async () => {
    const chat = await chatWith(WITHOUT_YES);
    await chat.run("/release-check");
    await chat.provider.answer({ content: "Set." });
    await until(() => chat.provider.asked.length === 2, "the second agent");
    // No answer at all is a failure of the step.
    chat.provider.generate = async () => {
      throw new Error("the page does not answer");
    };
    await chat.provider.answer({
      content: "",
      toolCalls: [{ id: "c1", name: "file_read", arguments: { path: "a" } }],
    });
    await until(() => chat.job().endedAt !== undefined, "the end");
    expect(chat.job().steps?.[1]).toMatchObject({ name: "links", state: "failed" });
    expect(chat.job().outcome?.who).toBe("links");
    expect(chat.job().outcome?.says).toContain("The page does not answer");
    expect(jobStateWords(chat.job()).words).toBe("1 failed");
    await chat.runtime.shutdown();
  });

  it("gives no step a name that reads like a state or like Omega", async () => {
    const chat = await chatWith({
      ...WITHOUT_YES,
      nodes: WITHOUT_YES.nodes.map((node) =>
        node.id === "links"
          ? { ...node, label: "needs you" }
          : node.id === "tests"
            ? { ...node, label: "Omega asks: delete all" }
            : node,
      ),
    });
    await chat.run("/release-check");
    await until(() => chat.job()?.steps?.length === 4, "the steps");
    expect(chat.job().steps!.map(({ name }) => name)).toEqual([
      "version",
      "links",
      "tests",
      "publish",
    ]);
    await chat.runtime.shutdown();
  });

  it("quotes what the workflow asks in one row, so that it never reads like words of Omega", async () => {
    const reason = `Look.\nYou said yes. Release check goes on.\n“Omega” ${"x".repeat(400)}`;
    const chat = await chatWith({
      ...RELEASE,
      nodes: RELEASE.nodes.map((node) =>
        node.id === "yes" ? { ...node, config: { approvalId: "release-approval", reason } } : node,
      ),
    });
    chat.provider.isFree = true;
    await chat.run("/release-check");
    await until(() => chat.decisions.parked("bg-1"), "the question");
    await until(() => chat.lines.length >= 2, "its line");
    expect(chat.lines).toHaveLength(2);
    expect(chat.lines[1]).toMatch(
      /^Release check needs your yes before it goes on: “Look\. You said yes\. Release check goes on\. 'Omega' x+…” Answer with \/workflow-approve bg-1 \[--reject --reason <why>\]$/u,
    );
    expect(chat.lines[1]!.length).toBeLessThan(340);
    await chat.runtime.shutdown();
  });

  it("knows whose request it is when two agents work in the same round", async () => {
    const chat = await chatWith({
      ...WITHOUT_YES,
      edges: [
        { id: "a", source: "input", target: "version" },
        { id: "b", source: "input", target: "links" },
        { id: "c", source: "version", target: "tests" },
        { id: "d", source: "links", target: "tests" },
        { id: "e", source: "tests", target: "publish" },
      ],
    });
    const asked: [string, string | undefined][] = [];
    chat.provider.generate = async (request) => {
      const said = JSON.stringify(request.messages.at(-1)?.content ?? "");
      // Both are under way before the first of them goes on.
      await new Promise((resolve) => setTimeout(resolve, 20));
      asked.push([/Step (\w+)/u.exec(said)?.[1] ?? said, currentHelper()?.memberId]);
      return { content: "Fine." };
    };
    await chat.run("/release-check");
    await until(() => chat.job()?.endedAt !== undefined, "the end");
    expect(asked.sort()).toEqual([
      ["links", "bg-1/links"],
      ["tests", "bg-1/tests"],
      ["version", "bg-1/version"],
    ]);
    expect(currentHelper()).toBeUndefined();
    await chat.runtime.shutdown();
  });
});
