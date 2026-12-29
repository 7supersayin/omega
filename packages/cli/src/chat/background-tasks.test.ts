import { describe, expect, it } from "vitest";
import {
  backgroundTaskAttention,
  formatBackgroundArtifact,
  formatBackgroundTasks,
  formatBackgroundUsage,
  parseBackgroundCommand,
  type ChatBackgroundTask,
} from "./background-tasks.js";
import type { ChatSubAgentDescriptor } from "./subagents.js";

const agents: readonly ChatSubAgentDescriptor[] = [
  { id: "researcher", name: "Researcher", instructions: "", scope: "read-only" },
  { id: "coder", name: "Coder", instructions: "", scope: "all" },
  { id: "reviewer", name: "Reviewer", instructions: "", scope: "read-only", source: "workspace" },
];

const task = (over: Partial<ChatBackgroundTask> = {}): ChatBackgroundTask => ({
  id: "bg-1",
  target: "researcher",
  task: "inspect the docs",
  status: "running",
  startedAt: "2026-11-26T00:00:00.000Z",
  carriedTurns: 0,
  promise: Promise.resolve(),
  ...over,
});

const replyRun = {
  protocol: "omega-chat-background-workflow-run/v1" as const,
  command: "/ask-customer",
  workflowId: "ask-customer",
  workflowPath: "/fixture/.omega/workflows/ask-customer.workflow.json",
  scope: "workspace" as const,
  storePath: "/fixture with space/.omega/workflow-runs.json",
  runId: "run-1",
  phase: "waiting" as const,
  resumeKeys: ["customer-reply"],
};

const jsonOf = (one: ChatBackgroundTask) => JSON.parse(formatBackgroundTasks([one], true)).tasks[0];

describe("who a background command names", () => {
  it("refuses an unknown @agent and names those there are", () => {
    expect(parseBackgroundCommand("@nobody inspect the docs", agents)).toEqual({
      ok: false,
      reason: "unknown_agent:nobody",
    });
    const said = formatBackgroundUsage(agents, false, "unknown_agent:nobody");
    expect(said).toContain('No agent is called "nobody". There are: researcher, coder, reviewer.');
    expect(JSON.parse(formatBackgroundUsage(agents, true, "unknown_agent:nobody"))).toMatchObject({
      background: { ok: false, reason: "unknown_agent:nobody" },
    });
  });

  it("starts a known @agent, also behind its options", () => {
    expect(parseBackgroundCommand("@reviewer inspect the docs", agents)).toMatchObject({
      ok: true,
      agent: { id: "reviewer" },
      task: "inspect the docs",
    });
    expect(parseBackgroundCommand("--from main @coder --tries 2 fix it", agents)).toMatchObject({
      ok: true,
      agent: { id: "coder" },
      task: "fix it",
      tries: 2,
      baseRef: "main",
    });
  });

  it("leaves a file that is mentioned first in the task", () => {
    for (const said of [
      "@src/file.ts explain this",
      "@README.md sum it up",
      "@./Makefile what is in it",
      "@ what now",
    ]) {
      expect(parseBackgroundCommand(said, agents)).toMatchObject({
        ok: true,
        agent: { id: "researcher" },
        task: said,
      });
    }
  });

  it("keeps the researcher for a task that names nobody", () => {
    expect(parseBackgroundCommand("summarize README.md", agents)).toMatchObject({
      ok: true,
      agent: { id: "researcher" },
      task: "summarize README.md",
    });
  });
});

describe("the state of a lane and its reason", () => {
  it("is one of the seven of the screen, with a short code, in /tasks and --json", () => {
    const cases: readonly (readonly [Partial<ChatBackgroundTask>, string, string | undefined])[] = [
      [{}, "working", undefined],
      [{ approvalOrigin: "background lane bg-1 · Researcher" }, "needs you", "approval"],
      [{ target: "workflow", workflowRun: replyRun }, "needs you", "reply"],
      [
        {
          providerWait: () => ({
            reason: "The provider asks for a pause",
            until: Date.now() + 60_000,
          }),
        },
        "waiting",
        "provider_limit",
      ],
      [{ status: "done" }, "done", undefined],
      [{ status: "failed", error: "boom" }, "failed", "error"],
      [{ status: "failed", error: "too late", endReason: "timed_out" }, "failed", "timed_out"],
      [{ status: "failed", error: "no key", endReason: "not_started" }, "failed", "not_started"],
      [{ status: "cancelled", error: "cancelled by operator" }, "stopped", "cancelled"],
      [{ status: "stale" }, "stopped", "interrupted"],
    ];
    for (const [over, state, reason] of cases) {
      const one = task(over);
      const child = reason === undefined ? { state } : { state, reason };
      expect.soft(jsonOf(one).childStatus, state).toEqual(child);
      expect.soft(backgroundTaskAttention(one).child, state).toEqual(child);
    }
  });

  it("says in words that a lane ran out of time or never began", () => {
    expect(
      formatBackgroundTasks(
        [task({ status: "failed", error: "x", endReason: "timed_out" })],
        false,
      ),
    ).toContain("state   : failed, timed out [timed_out]");
    expect(
      formatBackgroundTasks(
        [task({ status: "failed", error: "x", endReason: "not_started" })],
        false,
      ),
    ).toContain("state   : failed before it began [not_started]");
  });

  it("marks a lane of which nothing was heard for a minute", () => {
    const quiet = task({ silence: () => ({ is: "not answered", ms: 130_000 }) });
    expect(formatBackgroundTasks([quiet], false)).toContain(
      "stalled : waits for the model, 2m 10s",
    );
    expect(jsonOf(quiet)).toMatchObject({
      childStatus: { state: "working" },
      stalled: { for: 130_000 },
    });
    const short = task({ silence: () => ({ is: "not answered", ms: 40_000 }) });
    expect(formatBackgroundTasks([short], false)).not.toContain("stalled");
    expect(jsonOf(short)).not.toHaveProperty("stalled");
  });
});

describe("a lane that waits for a reply", () => {
  it("gives the command that answers it, whole and quoted, wherever the lane stands", () => {
    // `done` is how 1.16.0 and older saved it, `stale` is what a restart makes of one that is parked.
    for (const status of ["running", "stale", "done"] as const) {
      const text = formatBackgroundTasks(
        [task({ target: "workflow", status, workflowRun: replyRun, result: "old words" })],
        false,
      );
      expect
        .soft(text, status)
        .toContain(
          'reply   : omega workflow resume run-1 --run-store "/fixture with space/.omega/workflow-runs.json" --value REPLY',
        );
      expect.soft(text, status).toContain("needs reply");
      expect.soft(text, status).toContain("attention: needs-you");
      expect.soft(text, status).not.toContain("omega workflow approve");
      expect.soft(text, status).not.toContain("/resume-task");
      expect
        .soft(
          formatBackgroundArtifact(
            task({ target: "workflow", status, workflowRun: replyRun }),
            false,
          ),
          status,
        )
        .toContain("--value REPLY");
    }
  });

  it("names the key when several replies are asked for", () => {
    const text = formatBackgroundTasks(
      [task({ target: "workflow", workflowRun: { ...replyRun, resumeKeys: ["left", "right"] } })],
      false,
    );
    expect(text).toContain("--resume-key KEY --value REPLY");
    expect(text).toContain("left, right");
  });

  it("asks for nothing more once it is cancelled or was answered", () => {
    expect(
      backgroundTaskAttention(task({ status: "cancelled", workflowRun: replyRun })).needsYou,
    ).toBe(false);
    expect(
      backgroundTaskAttention(
        task({ status: "done", workflowRun: { ...replyRun, phase: "succeeded" } }),
      ).needsYou,
    ).toBe(false);
  });
});
