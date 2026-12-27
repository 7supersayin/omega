// Reading a run's record from SQLite: a fresh value each time, with nothing copied again after it was parsed.
import { afterEach, expect, it, vi } from "vitest";
import { SqliteWorkflowRunStore } from "./sqlite.js";
import type { JsonObject } from "./types.js";
import type { WorkflowRunCreate } from "./workflow-runs.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const checkpoint = {
  id: "c1",
  phase: "after_superstep",
  superstep: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  completedNodeIds: [],
  scheduledNodeIds: [],
  matchedEdgeIds: [],
  nextNodeIds: [],
  state: { steps: [{ output: { rows: [1, 2] } }] },
};
const create = {
  workflow: { id: "table", name: "Table", nodes: [], edges: [] },
  input: { input: { rows: 2 } },
  run: {
    id: "run_1",
    workflowId: "table",
    traceId: "trace_1",
    status: "succeeded",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:01.000Z",
    supersteps: 1,
    output: { rows: [1, 2] },
    steps: [],
    checkpoints: [checkpoint],
  },
  streamEvents: [
    { kind: "workflow.checkpointed", checkpoint },
    { kind: "workflow.finished", output: { rows: [1, 2] } },
  ],
} as unknown as WorkflowRunCreate;

it("gives the stored record, without writing it out as JSON once more", async () => {
  const store = await SqliteWorkflowRunStore.open(":memory:");
  try {
    await store.save(create);
    const written = vi.spyOn(JSON, "stringify");
    const read = (await store.get("run_1"))!;
    expect(written).not.toHaveBeenCalled();
    expect(read.run).toEqual(create.run);
    expect(read.streamEvents).toEqual(create.streamEvents);
    // Each read is its own: what one caller writes into it, the next does not see.
    (read.streamEvents[0] as { kind: string }).kind = "changed";
    ((read.run.checkpoints[0]!.state as JsonObject).steps as JsonObject[])[0]!.output = "changed";
    const again = (await store.get("run_1"))!;
    expect(again.run).toEqual(create.run);
    expect(again.streamEvents).toEqual(create.streamEvents);
  } finally {
    store.close();
  }
});
