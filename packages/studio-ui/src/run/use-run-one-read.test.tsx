// While a run executes the page reads it again after each checkpoint: one read at a time, and one more for what came meanwhile.
// A run whose tool gave back a few megabytes takes seconds to read, and its checkpoints come faster than that.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudioRunStatus, StudioRunView, StudioSseFrame } from "@omega/studio-protocol/client";
import { ActionHost, deferred } from "../presets/actions.test-helpers.js";
import { useRun, type RunControls } from "./useRun.js";

const h = vi.hoisted(() => ({ api: { getRun: vi.fn(), streamRun: vi.fn() } }));
const connection = {
  get api() {
    return h.api;
  },
  info: { capabilities: ["runs"] },
  call: <T,>(work: (api: typeof h.api) => Promise<T>) => work(h.api),
  report: vi.fn(),
};
vi.mock("react", async (original) =>
  (await import("../presets/actions.test-helpers.js")).hookReact(
    await original<typeof import("react")>(),
  ),
);
vi.mock("../connection/ConnectionProvider.js", async (original) => ({
  ...(await original<typeof import("../connection/ConnectionProvider.js")>()),
  useConnection: () => ({ connection, epoch: 0, gate: { kind: "ready" as const } }),
}));
vi.mock("../changes/ProjectProvider.js", () => ({
  useProject: () => ({
    project: { runs: {}, threads: {}, interrupts: {} },
    ready: true,
    live: true,
    failure: undefined,
    removedRuns: new Set<string>(),
    removedThreads: new Set<string>(),
  }),
}));

const AT = "2026-11-30T00:00:00.000Z";
const view = (status: StudioRunStatus, supersteps = 1): StudioRunView => ({
  id: "run-a",
  workflowId: "table",
  traceId: "trace",
  entryId: "table",
  threadId: null,
  status,
  createdAt: AT,
  updatedAt: AT,
  startedAt: AT,
  endedAt: status === "running" ? null : AT,
  output: null,
  supersteps,
  checkpoints: [],
  steps: [],
});
let host: ActionHost | undefined;
let run!: RunControls;
let frame!: (frame: StudioSseFrame) => void;
let over: ReturnType<typeof deferred<void>>;
let seq = 0;
const checkpointed = () => {
  seq += 1;
  const checkpoint = {
    id: `c${seq}`,
    phase: "after_superstep",
    superstep: seq,
    createdAt: AT,
    completedNodeIds: [],
    scheduledNodeIds: [],
    matchedEdgeIds: [],
    nextNodeIds: ["out"],
    state: { steps: [] },
  };
  frame({
    id: String(seq),
    event: "workflow.checkpointed",
    data: JSON.stringify({
      kind: "workflow.checkpointed",
      workflowRunId: "run-a",
      timestamp: AT,
      checkpoint,
    }),
  } as StudioSseFrame);
};
function Probe() {
  run = useRun("table", "run-a", () => undefined);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  seq = 0;
  over = deferred<void>();
  vi.stubGlobal("window", new EventTarget());
  h.api.streamRun.mockImplementation((_id: string, options: { onFrame: typeof frame }) => {
    frame = options.onFrame;
    return { done: over.promise };
  });
});
afterEach(() => {
  host?.unmount();
  host = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("waits for a read before it starts the next, and reads once for all that came meanwhile", async () => {
  h.api.getRun.mockResolvedValueOnce(view("running"));
  host = new ActionHost(() => <Probe />);
  await host.settle();
  expect(h.api.getRun).toHaveBeenCalledTimes(1);

  const slow = deferred<StudioRunView>();
  h.api.getRun.mockReturnValueOnce(slow.promise);
  checkpointed();
  vi.advanceTimersByTime(60);
  await host.settle();
  expect(h.api.getRun).toHaveBeenCalledTimes(2);
  for (let count = 0; count < 3; count += 1) {
    checkpointed();
    vi.advanceTimersByTime(500);
    await host.settle();
  }
  expect(h.api.getRun).toHaveBeenCalledTimes(2);

  h.api.getRun.mockResolvedValueOnce(view("running", 3));
  slow.resolve(view("running", 2));
  await host.settle();
  expect(run.model?.view?.supersteps).toBe(2);
  vi.advanceTimersByTime(60);
  await host.settle();
  expect(h.api.getRun).toHaveBeenCalledTimes(3);
  expect(run.model?.view?.supersteps).toBe(3);
  vi.advanceTimersByTime(5_000);
  await host.settle();
  expect(h.api.getRun).toHaveBeenCalledTimes(3);
});

it("ends with the one read that has everything, not with a read for the last checkpoint too", async () => {
  h.api.getRun.mockResolvedValueOnce(view("running"));
  host = new ActionHost(() => <Probe />);
  await host.settle();
  checkpointed();
  h.api.getRun.mockResolvedValue(view("succeeded", 4));
  over.resolve();
  await host.settle();
  vi.advanceTimersByTime(5_000);
  await host.settle();
  expect(h.api.getRun).toHaveBeenCalledTimes(2);
  expect(run.model?.status).toBe("succeeded");
});
