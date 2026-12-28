// One run waits for two approvals. A person answers the first, then the second by the id the page showed before: the question
// has a new id by then, the old one still answers it, each answer counts once, and nothing runs twice.

import { afterEach, expect, it, vi } from "vitest";
import {
  defineTool,
  InMemoryWorkflowRunStore,
  OmegaRuntime,
  ProviderRegistry,
  type AgentWorkflow,
  type JsonObject,
} from "@omega/core";
import {
  withStudioToken,
  type StudioInterrupt,
  type StudioReceiptList,
  type StudioRunView,
} from "@omega/studio-protocol";
import { StudioReceiptLog } from "../receipts/receipt-log.js";
import { startStudioServer, type StudioServerHandle } from "../server.js";
import { StudioInterruptStore } from "./interrupt-store.js";

const servers: StudioServerHandle[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const GATES = ["refund", "discount"];
/** The question answered second: its new row is decided, the one shown first is withdrawn. */
const ONE_ROW_MORE = [
  ["discount", "resolved", false],
  ["discount", "withdrawn", true],
  ["refund", "resolved", true],
];

async function waitingRun(config: JsonObject = {}, own?: AgentWorkflow, hold?: Promise<void>) {
  const ran: string[] = [];
  const act = defineTool({
    name: "act",
    description: "Act",
    inputSchema: { type: "object" },
    execute: async (args) => {
      ran.push(String((args as JsonObject).gate));
      await hold;
      return "done";
    },
  });
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry() });
  runtime.tools.register(act);
  const workflow: AgentWorkflow = own ?? {
    id: "two-questions",
    name: "Two questions",
    entryNodeIds: ["input"],
    outputNodeId: "final",
    nodes: [
      { id: "input", kind: "input" },
      ...GATES.map((id) => ({
        id,
        kind: "approval" as const,
        config: id === "discount" ? config : {},
      })),
      ...GATES.map((id) => ({
        id: `act-${id}`,
        kind: "tool" as const,
        config: { tool: "act", arguments: { gate: id } },
      })),
      { id: "final", kind: "output" },
    ],
    edges: GATES.flatMap((id) => [
      { id: `in-${id}`, source: "input", target: id },
      { id: `go-${id}`, source: id, target: `act-${id}` },
      { id: `out-${id}`, source: `act-${id}`, target: "final" },
    ]),
  };
  let now = Date.now();
  const server = await startStudioServer({
    store: new InMemoryWorkflowRunStore(),
    fixture: { workflow, runnerOptions: { runtime, agents: [], now: () => now } },
  });
  servers.push(server);
  const request = (path: string, body?: unknown) =>
    fetch(
      server.url + path,
      withStudioToken(
        server.token,
        body === undefined
          ? undefined
          : {
              method: "POST",
              body: JSON.stringify(body),
              headers: { "content-type": "application/json" },
            },
      ),
    );
  const run = (await (
    await request("/studio/v1/runs", {
      input: { order: "A-1", refund: "document A", discount: "document B" },
    })
  ).json()) as StudioRunView;
  expect(run.status).toBe("waiting");
  const at = `/studio/v1/runs/${encodeURIComponent(run.id)}`;
  const rows = async () =>
    (
      (await (
        await request(`/studio/v1/interrupts?status=all&runId=${encodeURIComponent(run.id)}`)
      ).json()) as { interrupts: StudioInterrupt[] }
    ).interrupts;
  const states = async () =>
    (await rows()).map((row) => [row.nodeId, row.status, row.id === seen[row.nodeId]]).sort();
  const seen = Object.fromEntries((await rows()).map((row) => [row.nodeId, row.id])) as Record<
    string,
    string
  >;
  expect(Object.keys(seen).sort()).toEqual(
    workflow.nodes.flatMap((node) => (node.kind === "approval" ? [node.id] : [])).sort(),
  );
  return {
    ran,
    run,
    seen,
    states,
    request,
    view: async () => (await (await request(at)).json()) as StudioRunView,
    resolve: (id: string, body: JsonObject = { decision: "approve" }) =>
      request(`/studio/v1/interrupts/${encodeURIComponent(id)}/resolve`, body),
    decide: (id: string, body: JsonObject) =>
      request(`/studio/v1/approvals/${encodeURIComponent(id)}/decide`, body),
    resume: (checkpointId: string, id: string) =>
      request(`${at}/resume`, { checkpointId, metadata: { workflowApprovals: { [id]: true } } }),
    cancel: () => request(`${at}/cancel`, {}),
    receipts: async () =>
      (
        (await (
          await request(`/studio/v1/receipts?runId=${encodeURIComponent(run.id)}`)
        ).json()) as StudioReceiptList
      ).receipts,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

async function finished(f: Awaited<ReturnType<typeof waitingRun>>, status = "succeeded") {
  await expect.poll(async () => (await f.view()).status, { timeout: 10_000 }).toBe(status);
}

it("takes the second answer by the id shown before the first, once", async () => {
  const f = await waitingRun();
  expect((await f.resolve(f.seen.refund!)).status).toBe(200);
  await expect.poll(f.states, { timeout: 10_000 }).toEqual([
    ["discount", "pending", false],
    ["discount", "withdrawn", true],
    ["refund", "resolved", true],
  ]);
  expect((await f.resolve(f.seen.discount!)).status).toBe(200);
  await finished(f);
  expect(await f.states()).toEqual(ONE_ROW_MORE);
  expect([...f.ran].sort()).toEqual(["discount", "refund"]);
  const again = await f.resolve(f.seen.discount!);
  expect(again.status).toBe(409);
  expect([...f.ran].sort()).toEqual(["discount", "refund"]);
});

it("counts each of two answers sent at the same time once", async () => {
  const f = await waitingRun();
  const answers = await Promise.all([
    f.resolve(f.seen.refund!),
    f.resolve(f.seen.discount!),
    f.resolve(f.seen.discount!),
    f.resolve(f.seen.refund!),
  ]);
  expect(answers.map((answer) => answer.status).sort()).toEqual([200, 200, 409, 409]);
  await finished(f);
  expect(await f.states()).toEqual(ONE_ROW_MORE);
  expect([...f.ran].sort()).toEqual(["discount", "refund"]);
  const decided = (await f.receipts()).filter((receipt) => receipt.action === "interrupt.resolve");
  expect(decided.map((receipt) => (receipt.detail as JsonObject).nodeId).sort()).toEqual([
    "discount",
    "refund",
  ]);
});

it("takes both answers through the run's resume route by the ids shown first", async () => {
  const f = await waitingRun();
  expect((await f.resume(f.run.lastCheckpointId!, f.seen.refund!)).status).toBe(200);
  const next = await f.view();
  expect(next.approvals!.map((gate) => gate.nodeId)).toEqual(["discount"]);
  expect(next.approvals![0]!.id).not.toBe(f.seen.discount);
  expect((await f.resume(next.lastCheckpointId!, f.seen.refund!)).status).toBe(409); // already decided
  expect((await f.resume(next.lastCheckpointId!, f.seen.discount!)).status).toBe(200);
  await finished(f);
  expect(await f.states()).toEqual(ONE_ROW_MORE);
  expect([...f.ran].sort()).toEqual(["discount", "refund"]);
});

it("never takes an answer to a question of a cancelled run", async () => {
  const f = await waitingRun();
  expect((await f.resolve(f.seen.refund!)).status).toBe(200);
  await expect.poll(async () => (await f.view()).status, { timeout: 10_000 }).toBe("waiting");
  expect((await f.cancel()).status).toBeLessThan(300);
  await finished(f, "cancelled");
  expect((await f.resolve(f.seen.discount!)).status).toBe(409);
  expect((await f.resume((await f.view()).lastCheckpointId!, f.seen.discount!)).status).toBe(409);
  expect(await f.states()).toEqual([
    ["discount", "withdrawn", false],
    ["discount", "withdrawn", true],
    ["refund", "resolved", true],
  ]);
  expect((await f.view()).status).toBe("cancelled");
  expect(f.ran).toEqual([]);
});

it("never takes an answer to a question whose deadline passed", async () => {
  const f = await waitingRun({ expiresAfterMs: 60_000 });
  expect((await f.resolve(f.seen.refund!)).status).toBe(200);
  await expect.poll(async () => (await f.view()).status, { timeout: 10_000 }).toBe("waiting");
  f.pass(120_000);
  await f.resolve(f.seen.discount!);
  expect(f.ran).not.toContain("discount");
});

/** Two approvals with no step before them; `config` says how each is set up. */
const atTheStart = (config: (id: string) => JsonObject): AgentWorkflow => ({
  id: "at-the-start",
  name: "At the start",
  outputNodeId: "result",
  nodes: [
    ...GATES.map((id) => ({ id, kind: "approval" as const, config: config(id) })),
    { id: "result", kind: "output" },
  ],
  edges: GATES.map((source) => ({
    id: `${source}-result`,
    source,
    target: "result",
    condition: { path: "output.kind", equals: "approval" },
  })),
});

it("never takes an answer for a question that changed after it was shown", async () => {
  // The discount shows what came of the refund, so it is asked again with other content once the run has gone on past the refund.
  const start = atTheStart((id) => (id === "discount" ? { inputFrom: "nodes.refund" } : {}));
  const f = await waitingRun(
    {},
    {
      ...start,
      nodes: [
        ...start.nodes,
        { id: "gift", kind: "approval", config: { inputFrom: "input.order" } },
      ],
      edges: [...start.edges, { ...start.edges[0]!, id: "gift-result", source: "gift" }],
    },
  );
  const discount = async () =>
    (await f.view()).approvals!.find((gate) => gate.nodeId === "discount");
  const shown = await discount();
  expect((await f.resolve(f.seen.refund!)).status).toBe(200);
  await expect.poll(async () => (await f.view()).approvals?.length, { timeout: 10_000 }).toBe(2);
  expect(
    (await f.resolve((await f.view()).approvals!.find((gate) => gate.nodeId === "gift")!.id))
      .status,
  ).toBe(200);
  await expect.poll(async () => (await f.view()).approvals?.length, { timeout: 10_000 }).toBe(1);
  expect((await discount())!.input).not.toEqual(shown!.input);
  const before = await f.states();
  expect(before.filter(([, status]) => status === "pending")).toEqual([
    ["discount", "pending", false],
  ]);
  expect((await f.resolve(f.seen.discount!)).status).toBe(409);
  expect((await f.decide(f.seen.discount!, { decision: "approve" })).status).toBe(409);
  expect(
    (await f.resume((await f.view()).lastCheckpointId!, f.seen.discount!)).status,
  ).toBeGreaterThanOrEqual(400);
  expect(await f.states()).toEqual(before);
  expect((await f.view()).status).toBe("waiting");
});

it.each(["interrupts", "resume"] as const)(
  "decides the copy a person saw when both share one approval id, through the %s route",
  async (way) => {
    const f = await waitingRun(
      {},
      atTheStart((id) => ({ approvalId: "release", inputFrom: `input.${id}` })),
    );
    const answer = async (id: string) =>
      way === "interrupts" ? f.resolve(id) : f.resume((await f.view()).lastCheckpointId!, id);
    expect((await answer(f.seen.refund!)).status).toBe(200);
    await expect.poll(async () => (await f.view()).status, { timeout: 10_000 }).toBe("waiting");
    expect((await f.view()).approvals!.map((gate) => [gate.nodeId, gate.input])).toEqual([
      ["discount", "document B"],
    ]);
    expect((await answer(f.seen.refund!)).status).toBeGreaterThanOrEqual(400); // decided: it does not decide the other copy
    expect((await f.view()).status).toBe("waiting");
    expect((await answer(f.seen.discount!)).status).toBe(200);
    await finished(f);
    expect(await f.states()).toEqual(ONE_ROW_MORE);
  },
);

it("takes the id shown first on the approvals route too, once", async () => {
  const f = await waitingRun();
  expect((await f.decide(f.seen.refund!, { decision: "approve" })).status).toBe(200);
  expect((await f.decide(f.seen.discount!, { decision: "approve" })).status).toBe(200);
  await finished(f);
  expect((await f.decide(f.seen.discount!, { decision: "deny", reason: "Late" })).status).toBe(409);
  expect(await f.states()).toEqual(ONE_ROW_MORE);
  expect([...f.ran].sort()).toEqual(["discount", "refund"]);
});

it("counts one of two opposite answers to one question, sent at the same moment by its two ids", async () => {
  const f = await waitingRun();
  expect((await f.resolve(f.seen.refund!)).status).toBe(200);
  await expect.poll(async () => (await f.states()).length, { timeout: 10_000 }).toBe(3);
  const now = (await f.view()).approvals![0]!.id;
  expect(now).not.toBe(f.seen.discount);
  const [yes, no] = await Promise.all([
    f.resolve(f.seen.discount!),
    f.resolve(now, { decision: "reject", reason: "Too much" }),
  ]);
  expect([yes.status, no.status].sort()).toEqual([200, 409]);
  await finished(f, yes.status === 200 ? "succeeded" : "failed");
  expect(f.ran.filter((gate) => gate === "discount")).toHaveLength(yes.status === 200 ? 1 : 0);
});

it.each(["interrupts", "resume"] as const)(
  "refuses an earlier id while the run carries out the answer by the current one, sent through the %s route",
  async (way) => {
    let release = (): void => undefined;
    const f = await waitingRun(
      {},
      undefined,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    try {
      expect((await f.resolve(f.seen.refund!)).status).toBe(200);
      await expect.poll(async () => (await f.states()).length, { timeout: 10_000 }).toBe(3);
      const { approvals, lastCheckpointId } = await f.view();
      const now = approvals![0]!.id;
      const answered = way === "interrupts" ? f.resolve(now) : f.resume(lastCheckpointId!, now);
      await expect.poll(() => f.ran.length, { timeout: 10_000 }).toBeGreaterThan(0);
      const late = f.resolve(f.seen.discount!);
      if (way === "interrupts") expect((await late).status).toBe(409); // the decision is on record: nothing to wait for
      release();
      expect((await late).status).toBe(409);
      expect((await answered).status).toBe(200);
      await finished(f);
      expect([...f.ran].sort()).toEqual(["discount", "refund"]);
    } finally {
      release();
    }
  },
  20_000,
);

it("answers at once when the run took a decision whose receipt could not be written, and to a second answer meanwhile", async () => {
  let release = (): void => undefined;
  const f = await waitingRun(
    {},
    undefined,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const soon = async (answer: Promise<Response>) =>
    await Promise.race([
      answer.then((response) => response.status),
      new Promise((resolve) => {
        setTimeout(resolve, 3_000, "waits for the run");
      }),
    ]);
  try {
    expect((await f.resolve(f.seen.refund!)).status).toBe(200);
    await expect.poll(async () => (await f.states()).length, { timeout: 10_000 }).toBe(3);
    const now = (await f.view()).approvals![0]!.id;
    vi.spyOn(StudioReceiptLog.prototype, "append").mockRejectedValueOnce(
      new Error("no space left on device"),
    );
    const first = f.resolve(f.seen.discount!);
    await expect.poll(() => f.ran.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(await soon(first)).toBe(500);
    // A second answer that read the row again and again would leave the server no turn for anything else.
    const get = StudioInterruptStore.prototype.get;
    let reads = 0;
    vi.spyOn(StudioInterruptStore.prototype, "get").mockImplementation(function (
      this: StudioInterruptStore,
      id: string,
    ) {
      if ((reads += 1) > 1_000) throw new Error("The row is read without end");
      return get.call(this, id);
    });
    for (const id of [now, f.seen.discount!]) expect(await soon(f.resolve(id))).toBe(409);
    expect(reads).toBeLessThan(100);
    release();
    await finished(f);
    expect([...f.ran].sort()).toEqual(["discount", "refund"]);
  } finally {
    release();
  }
}, 20_000);

it("shows the note about earlier ids in no read of the run", async () => {
  const f = await waitingRun();
  expect((await f.resolve(f.seen.refund!)).status).toBe(200);
  await expect.poll(async () => (await f.states()).length, { timeout: 10_000 }).toBe(3);
  for (const path of ["", "/state", "/checkpoints", "/trace-tree", "/stream?mode=events"]) {
    const response = await f.request(`/studio/v1/runs/${encodeURIComponent(f.run.id)}${path}`);
    expect(response.status, path).toBe(200);
    expect(await response.text(), path).not.toContain("approvalEarlierIds");
  }
});
