import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOmega,
  FileWorkflowRunStore,
  InMemoryMemoryStore,
  type AgentSpec,
  type AgentWorkflow,
} from "@omega/core";
import { main } from "../cli-main.js";
import type { ChatBackgroundRuntime } from "./background-runtime.js";
import { backgroundTaskAttention } from "./background-tasks.js";
import { createLaneFixture, ScriptedProvider } from "./lane-runtime-fixture.test-helper.js";
import {
  createSavedWorkflowDecisionRegistry,
  savedWorkflowLaneSpec,
} from "./saved-workflow-lane.js";
import { restoreBackgroundTaskRecords } from "./session-controls.js";

const workflow: AgentWorkflow = {
  id: "ask-customer",
  name: "Ask the customer",
  entryNodeIds: ["input"],
  outputNodeId: "final",
  nodes: [
    { id: "input", kind: "input" },
    {
      id: "reply",
      kind: "wait",
      config: { resumeKey: "customer-reply", reason: "Waiting for the customer." },
    },
    { id: "final", kind: "output", config: { input: { order: "{{nodes.reply.value}}" } } },
  ],
  edges: [
    { id: "a", source: "input", target: "reply" },
    { id: "b", source: "reply", target: "final" },
  ],
};

let dir: string;
const open: ChatBackgroundRuntime[] = [];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-waiting-lane-"));
  writeFileSync(path.join(dir, "ask.workflow.json"), JSON.stringify(workflow));
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  await Promise.allSettled(open.splice(0).map((runtime) => runtime.shutdown()));
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function until(check: () => boolean): Promise<void> {
  for (let round = 0; round < 1_000 && !check(); round += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  if (!check()) throw new Error("condition never held");
}

function specOf(
  of: AgentWorkflow,
  provider: ScriptedProvider,
  backgroundRuntime: ChatBackgroundRuntime,
) {
  const app = createOmega({ providers: [provider], memory: new InMemoryMemoryStore() });
  const agent: AgentSpec = {
    id: "omega-chat",
    name: "Omega Chat",
    instructions: "fixture",
    model: provider.id,
    tools: [],
  };
  return savedWorkflowLaneSpec(
    {
      command: "/ask",
      name: "ask",
      summary: "ask",
      path: path.join(dir, "ask.workflow.json"),
      scope: "user",
      workflow: of,
    },
    "",
    {
      workspaceRoot: dir,
      env: process.env,
      io: {},
      json: false,
      getRuntime: () => app.runtime,
      getAgentSpec: () => agent,
      getTools: () => [],
      getSessionId: () => "lane-session",
      projectId: "lane-project",
      backgroundRuntime,
    },
    createSavedWorkflowDecisionRegistry(),
  );
}

async function parked() {
  const provider = new ScriptedProvider([]);
  const fixture = await createLaneFixture({ provider, workspaceRoot: dir });
  open.push(fixture.runtime);
  const spec = specOf(workflow, provider, fixture.runtime);
  await expect(fixture.runtime.startExternalLane(spec)).resolves.toMatchObject({
    ok: true,
    id: "bg-1",
  });
  const lane = fixture.runtime.tasks[0]!;
  await until(() => lane.workflowRun?.phase === "waiting");
  await fixture.runtime.checkpointBackgroundTasks();
  return {
    ...fixture,
    lane,
    storePath: lane.workflowRun!.storePath,
    runId: lane.workflowRun!.runId!,
  };
}

const answer = (runId: string, storePath: string): Promise<unknown> =>
  main([
    "workflow",
    "resume",
    runId,
    "--value",
    "A-17",
    "--run-store",
    storePath,
    "--json",
  ]) as Promise<unknown>;

describe("a saved workflow that waits for a reply", () => {
  it("is not called done, needs you, and says how to answer", async () => {
    const { lane, stdout, runId } = await parked();
    expect(lane.status).toBe("running");
    expect(backgroundTaskAttention(lane)).toMatchObject({ state: "needs-you", needsYou: true });
    expect(stdout.join("")).toContain(`omega workflow resume ${runId}`);
  }, 30_000);

  it("settles with the result once it was answered in another terminal", async () => {
    const { lane, runId, storePath } = await parked();
    await answer(runId, storePath);
    await until(() => lane.status !== "running");
    expect(lane).toMatchObject({ status: "done", workflowRun: { phase: "succeeded" } });
    expect(lane.result).toContain("A-17");
  }, 30_000);

  it("whose step ran out of time failed for that reason", async () => {
    const provider = new ScriptedProvider([() => new Promise(() => {})]);
    const fixture = await createLaneFixture({ provider, workspaceRoot: dir });
    open.push(fixture.runtime);
    const slow: AgentWorkflow = {
      id: "slow",
      name: "Slow",
      entryNodeIds: ["input"],
      nodes: [
        { id: "input", kind: "input" },
        { id: "draft", kind: "agent", config: { input: "x", timeout: 50 } },
      ],
      edges: [{ id: "a", source: "input", target: "draft" }],
    };
    await fixture.runtime.startExternalLane(specOf(slow, provider, fixture.runtime));
    const lane = fixture.runtime.tasks[0]!;
    await until(() => lane.status !== "running");
    expect(lane).toMatchObject({ status: "failed", endReason: "timed_out" });
    expect((await fixture.durableTasks())[0]).toMatchObject({ endReason: "timed_out" });
  }, 30_000);

  it("can be cancelled, and the run stays for whoever answers it", async () => {
    const { runtime, lane, runId, storePath } = await parked();
    expect(await runtime.cancelBackgroundTask("bg-1", false)).toContain("cancelled bg-1");
    expect(lane.status).toBe("cancelled");
    expect((await new FileWorkflowRunStore(storePath).get(runId))?.status).toBe("waiting");
  }, 30_000);

  it("does not hold up a command that waits for the lanes at work", async () => {
    const { runtime } = await parked();
    const began = Date.now();
    await runtime.waitForRunningBackgroundTasks(5_000);
    await runtime.waitForBackgroundTask("bg-1", 5_000);
    expect(Date.now() - began).toBeLessThan(2_000);
  }, 30_000);

  it("still waits after the chat was closed and opened, and settles when it is answered then", async () => {
    const first = await parked();
    await first.runtime.shutdown();
    const saved = restoreBackgroundTaskRecords(await first.durable(), { preserveRunning: true });
    // A status that 1.16.0 and older know, or its reader drops the lane.
    expect(["running", "done", "failed", "stale", "cancelled"]).toContain(saved[0]?.status);
    expect(saved[0]).toMatchObject({
      id: "bg-1",
      workflowRun: { phase: "waiting", runId: first.runId },
    });
    expect(saved[0]?.status).not.toBe("cancelled");

    const again = await createLaneFixture({
      provider: new ScriptedProvider([]),
      workspaceRoot: dir,
      sessionStore: first.sessionStore,
      sessionRecord: await first.durable(),
    });
    open.push(again.runtime);
    const lane = again.runtime.tasks[0]!;
    expect(backgroundTaskAttention(lane)).toMatchObject({
      needsYou: true,
      child: { state: "needs you", reason: "reply" },
    });
    // Starting it again would make a second run beside the one that waits.
    const said = await again.runtime.resumeBackgroundTask("bg-1", false);
    expect(said).toContain(`omega workflow resume ${first.runId}`);
    expect(lane.workflowRun?.runId).toBe(first.runId);

    await answer(first.runId, first.storePath);
    await again.runtime.waitForRunningBackgroundTasks(10);
    expect(again.runtime.tasks[0]).toMatchObject({
      status: "done",
      workflowRun: { phase: "succeeded" },
    });
    expect(again.runtime.tasks[0]?.result).toContain("A-17");
  }, 30_000);

  it("takes a lane that an older version saved as done for one that waits", async () => {
    const first = await parked();
    first.lane.status = "done";
    await first.runtime.checkpointBackgroundTasks();
    const again = await createLaneFixture({
      provider: new ScriptedProvider([]),
      workspaceRoot: dir,
      sessionStore: first.sessionStore,
      sessionRecord: await first.durable(),
    });
    open.push(again.runtime);
    expect(backgroundTaskAttention(again.runtime.tasks[0]!).needsYou).toBe(true);
    expect(await again.runtime.cancelBackgroundTask("bg-1", false)).toContain("cancelled bg-1");
    first.lane.status = "cancelled";
  }, 30_000);
});
