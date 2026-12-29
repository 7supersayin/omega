// The change hub on its own, with fake sources (no server, no store): a listener gets a snapshot read after it
// asked, then one numbered change per difference and none for a read that changed nothing; the store's signature
// moving wakes it; a read that fails is tried again at the next poll though nothing moved; the last listener leaving
// stops the timers and the watch, and the next one starts from a fresh read.
import { describe, expect, it } from "vitest";
import { diffStudioProjectState, EMPTY_STUDIO_PROJECT_STATE, type StudioChangeDelta, type StudioInterrupt, type StudioProjectState } from "@omega/studio-protocol";
import { StudioChangeHub, type StudioChangeSources } from "./change-hub.js";
import { follow } from "./shared-project.js";

const run = (id: string, status: "running" | "succeeded") => ({
  id, threadId: null, entryId: null, status, toolCallWaiting: false, attempt: 1, lastCheckpointId: null, updatedAt: "2026-10-15T00:00:00.000Z"
});
const project = (runs: ReturnType<typeof run>[]): StudioProjectState =>
  ({ ...EMPTY_STUDIO_PROJECT_STATE, runs: Object.fromEntries(runs.map((item) => [item.id, item])) });

function fakes() {
  const state = { project: EMPTY_STUDIO_PROJECT_STATE, signature: "0", reads: 0, fail: 0, watching: 0, wake: () => undefined as void };
  const sources: StudioChangeSources = {
    read: async () => {
      state.reads += 1;
      if (state.fail > 0) { state.fail -= 1; throw new Error("database is locked"); }
      return state.project;
    },
    signature: () => state.signature,
    settled: () => undefined,
    recover: () => undefined,
    watch: (wake) => { state.watching += 1; state.wake = wake; return () => { state.watching -= 1; }; }
  };
  return { state, hub: new StudioChangeHub(sources, 10, 1_000) };
}

const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5)); };

describe("the change hub", () => {
  it("a snapshot read after the listener asked, then one numbered change per difference; the signature wakes it", async () => {
    const { state, hub } = fakes();
    state.project = project([run("a", "running")]);
    const deltas: StudioChangeDelta[] = [];
    const subscription = await hub.open((delta) => deltas.push(delta));
    expect(subscription.snapshot).toMatchObject({ kind: "studio.snapshot", seq: 0, epoch: hub.epoch, runs: [run("a", "running")] });
    expect(state.watching).toBe(1);
    state.wake();
    await until(() => state.reads >= 2);
    expect(deltas, "a read that changed nothing is no change").toEqual([]);
    state.project = project([run("a", "succeeded"), run("b", "running")]);
    state.signature = "1";
    await until(() => deltas.length > 0);
    expect(deltas.map((delta) => [delta.seq, delta.runs.map((item) => `${item.id}:${item.status}`)])).toEqual([[1, ["a:succeeded", "b:running"]]]);
    subscription.close();
    expect(state.watching).toBe(0);
  });

  it("a read that fails is tried again at the next poll although nothing moved; a first read that fails refuses the listener", async () => {
    const { state, hub } = fakes();
    state.fail = 1;
    await expect(hub.open(() => undefined)).rejects.toThrow("database is locked");
    expect(state.watching, "the refused listener left: nothing watches").toBe(0);
    const deltas: StudioChangeDelta[] = [];
    const subscription = await hub.open((delta) => deltas.push(delta));
    state.project = project([run("a", "running")]);
    state.fail = 1;
    state.signature = "1";
    await until(() => deltas.length > 0);
    expect(state.reads, "the failed read and the one after it").toBeGreaterThanOrEqual(4);
    expect(deltas.map((delta) => delta.runs.map((item) => item.id))).toEqual([["a"]]);
    subscription.close();
  });

  it("the next listener after the last one left starts from a fresh read, numbered on from the same epoch", async () => {
    const { state, hub } = fakes();
    const first = await hub.open(() => undefined);
    state.project = project([run("a", "running")]);
    state.wake();
    await until(() => state.reads >= 2);
    first.close();
    state.project = project([run("a", "succeeded")]);
    const second = await hub.open(() => undefined);
    expect(second.snapshot.runs).toEqual([run("a", "succeeded")]);
    expect(second.snapshot.epoch).toBe(first.snapshot.epoch);
    expect(second.snapshot.seq).toBeGreaterThanOrEqual(first.snapshot.seq);
    second.close();
  });

  it("awaits async settled interrupt lookups so deltas keep resolved details and retries transient lookup failures", async () => {
    const pending: StudioInterrupt = {
      id: "int_ext_1",
      runId: "run_1",
      threadId: "thread_1",
      entryId: "entry_1",
      workflowId: "wf_1",
      kind: "tool",
      nodeId: "agent",
      label: "write_file",
      key: "call_1",
      checkpointId: "cp_1",
      reason: "Approve write",
      input: null,
      answerSchema: null,
      breakpoint: null,
      expiresAt: null,
      since: "2026-12-18T00:00:00.000Z",
      decisions: ["approve", "reject", "respond"],
      status: "pending",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
      resolution: null
    };
    const resolved: StudioInterrupt = {
      ...pending,
      status: "resolved",
      updatedAt: "2026-12-18T00:00:05.000Z",
      resolution: {
        decision: "approve",
        reason: "Looks good",
        answer: null,
        actor: "reviewer",
        resolvedAt: "2026-12-18T00:00:05.000Z",
        receiptId: "receipt_1"
      }
    };
    const gone: StudioInterrupt = { ...pending, id: "int_gone" };

    let current: StudioProjectState = {
      ...EMPTY_STUDIO_PROJECT_STATE,
      interrupts: { [pending.id]: pending, [gone.id]: gone }
    };
    let signature = "0";
    let failSettled = 1;
    const sources: StudioChangeSources = {
      read: async () => current,
      signature: () => signature,
      settled: async (id) => {
        if (failSettled > 0) {
          failSettled -= 1;
          throw new Error("transient external lookup failure");
        }
        return id === resolved.id ? resolved : undefined;
      },
      recover: () => undefined,
      watch: () => () => undefined
    };

    const hub = new StudioChangeHub(sources, 10, 1_000);
    const deltas: StudioChangeDelta[] = [];
    const subscription = await hub.open((delta) => deltas.push(delta));
    expect(subscription.snapshot.interrupts.map((item) => item.id).sort()).toEqual(["int_ext_1", "int_gone"]);

    current = EMPTY_STUDIO_PROJECT_STATE;
    signature = "1";
    await until(() => deltas.length > 0);

    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.interrupts).toEqual([resolved]);
    expect(deltas[0]?.removedInterruptIds).toEqual(["int_gone"]);
    subscription.close();
  });
});

describe("StudioChangeHub on a shared run store", () => {
  /** A shared project whose next change is `next`; it counts how often it is asked and looked at. */
  function sharedFakes(pollMs = 40) {
    const state = { asked: 0, looks: 0, moved: false, fail: 0, forgotten: 0, held: undefined as StudioProjectState | undefined, next: EMPTY_STUDIO_PROJECT_STATE, wake: () => undefined as void };
    const never = () => { throw new Error("the whole project is not read"); };
    const sources: StudioChangeSources = {
      read: never, signature: never, settled: () => undefined, recover: () => undefined,
      watch: (wake) => { state.wake = wake; return () => undefined; }
    };
    follow(sources, {
        keptMs: 100,
        get project() { return state.held; },
        moved: async () => { state.asked += 1; return state.moved; },
        look: async () => {
          state.looks += 1;
          if (state.fail > 0) { state.fail -= 1; throw new Error("connection lost"); }
          const { next } = state, before = state.held;
          return () => {
            state.moved = false;
            state.held = next;
            return before === undefined ? undefined : diffStudioProjectState(before, next);
          };
        },
        forget: () => { state.forgotten += 1; state.held = undefined; },
        metadata: () => undefined, threadOf: () => undefined
    });
    return { state, hub: new StudioChangeHub(sources, pollMs, 10_000) };
  }
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("asks one short question while nothing happens, however many pages are open", async () => {
    const { state, hub } = sharedFakes();
    const pages = await Promise.all(Array.from({ length: 10 }, () => hub.open(() => undefined)));
    const { looks } = state;
    state.asked = 0;
    await wait(400);
    expect(state.looks).toBe(looks);
    expect(state.asked).toBeGreaterThan(3);
    expect(state.asked).toBeLessThanOrEqual(11);
    for (const page of pages) page.close();
  });

  it("tells every page of a change once, and makes one look of many wakes", async () => {
    const { state, hub } = sharedFakes(300);
    const told: StudioChangeDelta[][] = [[], []];
    const pages = await Promise.all(told.map((deltas) => hub.open((delta) => { deltas.push(delta); })));
    const { looks } = state;
    state.next = project([run("one", "running")]);
    for (let time = 0; time < 50; time += 1) { state.wake(); await wait(2); }
    await expect.poll(() => told.map((deltas) => deltas.length)).toEqual([1, 1]);
    expect(told[0]![0]).toMatchObject({ seq: 1, runs: [{ id: "one", status: "running" }] });
    expect(state.looks - looks).toBeLessThanOrEqual(2);
    for (const page of pages) page.close();
  });

  it("looks again after a look that failed, and loses nothing", async () => {
    const { state, hub } = sharedFakes(20);
    const told: StudioChangeDelta[] = [];
    const page = await hub.open((delta) => { told.push(delta); });
    state.next = project([run("one", "succeeded")]);
    state.fail = 2;
    state.moved = true;
    await expect.poll(() => told.length, { timeout: 3_000 }).toBe(1);
    expect(told[0]).toMatchObject({ seq: 1, runs: [{ id: "one", status: "succeeded" }] });
    page.close();
  });

  it("keeps the project for a page that is loaded again, with what is new in it, and forgets it when none comes", async () => {
    const { state, hub } = sharedFakes();
    (await hub.open(() => undefined)).close();
    state.next = project([run("one", "succeeded")]);
    const { snapshot, close } = await hub.open(() => undefined);
    expect(snapshot.runs).toMatchObject([{ id: "one" }]);
    await wait(200);
    expect(state.forgotten).toBe(0);
    close();
    await expect.poll(() => state.forgotten, { timeout: 2_000 }).toBe(1);
  });
});
