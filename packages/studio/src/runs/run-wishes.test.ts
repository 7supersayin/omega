// Two servers on one store: a run that one executes is stopped from the other. Real HTTP, runner and stores; the only fake is the
// model (deterministic). The same on Postgres when OMEGA_TEST_POSTGRES_URL names a database, where each server has a file of its own.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioClient, StudioProtocolError } from "@omega/studio-protocol";
import { w5Project } from "../../e2e/run-protocol-project.js";
import { StudioRunRegistry } from "../active-runs.js";
import { startStudioServer } from "../server.js";
import { StudioDevStore } from "../store/dev-store.js";
import * as cancellation from "./cancel.js";
import { dropPostgresStudioRunStoreSchema } from "./postgres-run-store.js";
import { runRow } from "./run-row.js";
import { openStudioRunStoreUrl } from "./run-store-url.js";
import { recordStudioStopCancel, storedRunControl } from "./run-control.js";
import { askToStopRun, runWishesOf } from "./run-wishes.js";

const url = process.env.OMEGA_TEST_POSTGRES_URL;
const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

let schemas = 0;
/** Stores of a server whose run was taken from it: it says so when it closes. */
const lost = new WeakSet<StudioDevStore>();
/** Two servers, `a` and `b`, that share their runs. */
async function two(postgres: boolean) {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-studio-wishes-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const schema = `omega_wishes_${String(process.pid)}_${String((schemas += 1))}`;
  if (postgres) cleanups.push(() => dropPostgresStudioRunStoreSchema(url!, schema));
  const boot = async (name: string) => {
    const shared = postgres
      ? await openStudioRunStoreUrl(url!, {
          schema,
          masks: { key: Buffer.alloc(32, 7), deployment: "wishes" },
        })
      : undefined;
    const devStore = await StudioDevStore.open(
      shared === undefined
        ? { location: path.join(dir, "studio.sqlite") }
        : { location: path.join(dir, `${name}.sqlite`), runs: shared.runs, runStore: shared.store },
    );
    const { project, gate } = w5Project(dir);
    const server = await startStudioServer({
      project,
      devStore,
      ...(shared === undefined ? {} : { sharedMasks: shared.masks! }),
    });
    cleanups.push(async () => {
      gate.open();
      await server.close().catch((error: unknown) => {
        if (!lost.has(devStore)) throw error;
      });
      devStore.close();
      await shared?.close();
    });
    const post = (route: string, body: unknown = {}) =>
      fetch(`${server.url}${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${server.token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const client = new StudioClient({ baseUrl: server.url, token: server.token });
    return {
      client,
      devStore,
      gate,
      post,
      /** A run whose step goes on here until the gate opens. */
      busy: async () => {
        const run = await client.run({ entry: "slow", input: "hold" }, { background: true });
        await expect
          .poll(async () => (await client.getRun(run.id)).steps.length)
          .toBeGreaterThan(0);
        return run.id;
      },
    };
  };
  return { a: await boot("a"), b: await boot("b") };
}
type Server = Awaited<ReturnType<typeof two>>["a"];
const ctxOf = ({ devStore }: Server) => ({
  registry: new StudioRunRegistry(),
  index: devStore.runStore.index,
  runs: devStore.runs,
});
const asker = { by: "local", reason: "enough" };
/** The server no longer finds wishes, as one of an earlier release does not. */
const deaf = ({ devStore }: Server) =>
  vi.spyOn(runWishesOf(devStore.runStore.index)!, "toStop").mockResolvedValue([]);

describe.each(
  [
    { where: "in SQLite", postgres: false },
    { where: "in Postgres (OMEGA_TEST_POSTGRES_URL)", postgres: true },
  ].filter(({ postgres }) => !postgres || (url !== undefined && url !== "")),
)("a run another server executes, $where", ({ postgres }) => {
  it("is stopped by a cancel on this one, and both servers say who stopped it and why", async () => {
    const { a, b } = await two(postgres);
    const id = await a.busy();
    const answer = await b.post(`/studio/v1/runs/${id}/cancel`, { reason: "enough" });
    expect([answer.status, ((await answer.json()) as { status: string }).status]).toEqual([
      200,
      "cancelled",
    ]);
    for (const { client } of [a, b]) {
      await expect
        .poll(async () => await client.getRun(id))
        .toMatchObject({
          status: "cancelled",
          control: { action: "cancel", actor: { kind: "user" }, reason: "enough" },
          statusReason: "cancelled_by_user",
        });
    }
    expect((await a.client.getRun(id)).control?.actor).toEqual(
      (await b.client.getRun(id)).control?.actor,
    );
    expect(await runWishesOf(b.devStore.runStore.index)!.toStop()).toEqual([]);
  }, 40_000);

  it("wait=false is answered 202 only once that server has taken the wish", async () => {
    const { a, b } = await two(postgres);
    const id = await a.busy();
    const taken = vi.spyOn(runWishesOf(a.devStore.runStore.index)!, "take");
    // That server has the wish and needs a while to stop the run: what is answered meanwhile is not the run's end.
    const stop = cancellation.cancelStudioRunWith;
    vi.spyOn(cancellation, "cancelStudioRunWith").mockImplementation(
      async (state, runId, action, guard, signalled, options) => {
        if (options?.asker === undefined)
          await new Promise((resolve) => setTimeout(resolve, 1_500));
        return await stop(state, runId, action, guard, signalled, options);
      },
    );
    const answer = await b.post(`/studio/v1/runs/${id}/cancel?wait=false`);
    expect([answer.status, ((await answer.json()) as { status: string }).status]).toEqual([
      202,
      "running",
    ]);
    expect(taken).toHaveBeenCalledTimes(1);
    await expect
      .poll(async () => (await b.client.getRun(id)).status, { timeout: 10_000 })
      .toBe("cancelled");
  }, 40_000);

  it("goes on when that server does not know wishes: today's sentence, never cancelled, and no wish is left to stop it later", async () => {
    const { a, b } = await two(postgres);
    const hears = deaf(a);
    const id = await a.busy();
    const signalled = vi.fn();
    // A lease store waits a second longer than its cancel's own time.
    await expect(
      cancellation.cancelStudioRun(ctxOf(b), id, { asker, timeoutMs: 700, onSignalled: signalled }),
    ).rejects.toMatchObject({
      code: "run_not_cancellable",
      status: 409,
      message: expect.stringMatching(
        /is executing in another omega dev process \(pid \d+\); cancel it there\./,
      ),
    });
    expect(signalled).not.toHaveBeenCalled();
    expect((await b.client.getRun(id)).status).toBe("running");
    hears.mockRestore();
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    expect((await b.client.getRun(id)).status).toBe("running");
    a.gate.open();
    expect((await a.client.join(id)).status).toBe("succeeded");
  }, 40_000);

  it("is not stopped by a wish for another attempt, and a wish is taken once", async () => {
    const { a, b } = await two(postgres);
    const id = await a.busy();
    const wishes = runWishesOf(b.devStore.runStore.index)!,
      attempt = (await runRow(b.devStore.runStore.index, id))!.owner!.attempt;
    const wish = { ...asker, runId: id, action: "stop", at: new Date().toISOString() };
    await wishes.make({
      ...wish,
      id: "of-an-attempt-that-is-over",
      attempt: "studio_attempt_over",
    });
    await wishes.make({ ...wish, id: "of-a-later-release", attempt, action: "nudge" });
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    expect((await b.client.getRun(id)).status).toBe("running");

    deaf(a);
    await wishes.make({ ...wish, id: "twice", attempt });
    const at = new Date().toISOString();
    expect(
      (
        await Promise.all([
          wishes.take("twice", at),
          runWishesOf(a.devStore.runStore.index)!.take("twice", at),
        ])
      ).sort(),
    ).toEqual([false, true]);
    expect(await wishes.isTaken("twice")).toBe(true);
    expect(await wishes.withdraw("twice")).toBe(false);
  }, 40_000);

  it("ends with the server that executed it", async () => {
    const { a, b } = await two(postgres);
    deaf(a);
    const id = await a.busy();
    const stopped = cancellation.cancelStudioRun(ctxOf(b), id, { asker });
    await new Promise((resolve) => setTimeout(resolve, 400));
    lost.add(a.devStore);
    // What a look at a gone server's run finds (its process or lease ended): interrupted, with no attempt.
    expect(
      await a.devStore.runStore.index.interrupt(
        id,
        (await runRow(a.devStore.runStore.index, id))!.owner!.attempt,
        new Date().toISOString(),
      ),
    ).toBe(true);
    await stopped;
    expect((await runRow(b.devStore.runStore.index, id))!.status).toBe("cancelled");
  }, 40_000);

  it("is refused at once to a caller that is no person: a rollback, and Studio's own cancels", async () => {
    const { a, b } = await two(postgres);
    const id = await a.busy();
    const make = vi.spyOn(runWishesOf(b.devStore.runStore.index)!, "make");
    const from = Date.now();
    expect((await b.post(`/studio/v1/runs/${id}/cancel?action=rollback`)).status).toBe(409);
    await expect(cancellation.cancelStudioRun(ctxOf(b), id)).rejects.toMatchObject({ status: 409 });
    expect(Date.now() - from).toBeLessThan(2_000);
    expect(make).not.toHaveBeenCalled();
    expect((await b.client.getRun(id)).status).toBe("running");
  }, 40_000);

  it("Stop all goes on behind a run it cannot stop, and names it with what came of the others", async () => {
    const { a, b } = await two(postgres);
    const mine = await b.busy(),
      theirs = await a.busy(),
      stuck = await a.busy(),
      done = await b.client.run({ entry: "talk", input: "done" });
    const stop = cancellation.cancelStudioRunWith;
    vi.spyOn(cancellation, "cancelStudioRunWith").mockImplementation(
      async (state, runId, ...rest) => {
        if (runId === stuck)
          throw new StudioProtocolError("run_failed", "It did not stop in time.", 503);
        return await stop(state, runId, ...rest);
      },
    );
    const answer = await b.post("/studio/v1/runs/cancel", {
      runIds: [stuck, mine, done.id, theirs],
    });
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({
      error: {
        code: "run_failed",
        message: "It did not stop in time.",
        details: {
          cancelled: [mine, theirs],
          skipped: [done.id],
          failed: [{ runId: stuck, message: "It did not stop in time." }],
        },
      },
    });
    expect(
      await Promise.all(
        [mine, theirs, stuck].map(async (id) => (await b.client.getRun(id)).status),
      ),
    ).toEqual(["cancelled", "cancelled", "running"]);
  }, 60_000);

  it("retries once after a transient store read failure while waiting, and rejects on repeated read failures", async () => {
    const { a, b } = await two(postgres);
    const id = await a.busy();
    const index = b.devStore.runStore.index;
    const wishes = runWishesOf(index)!;
    const origIsTaken = wishes.isTaken.bind(wishes);
    let failedOnce = false;
    const spy = vi.spyOn(wishes, "isTaken").mockImplementation(async (wishId) => {
      if (!failedOnce) {
        failedOnce = true;
        throw new Error("transient store hiccup");
      }
      return await origIsTaken(wishId);
    });
    const answer = await b.post(`/studio/v1/runs/${id}/cancel`, { reason: "retry-once" });
    expect([answer.status, ((await answer.json()) as { status: string }).status]).toEqual([
      200,
      "cancelled",
    ]);
    expect(failedOnce).toBe(true);
    spy.mockRestore();

    // Two consecutive read failures fail promptly rather than stalling the full deadline.
    const id2 = await a.busy();
    const row2 = (await runRow(b.devStore.runStore.index, id2))!;
    deaf(a);
    vi.spyOn(index, "get").mockRejectedValue(new Error("store offline"));
    const started = Date.now();
    await expect(askToStopRun(index, row2, asker, 25_000)).rejects.toThrow("store offline");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 40_000);

  it("preserves an existing emergency stop control record on the executing server", async () => {
    const { a, b } = await two(postgres);
    const id = await a.busy();
    recordStudioStopCancel({ devStore: a.devStore } as never, id, "ops-emergency", "incident");
    await cancellation.cancelStudioRun(ctxOf(b), id, { asker });
    expect(storedRunControl(a.devStore.sqlite, id)).toMatchObject({
      emergency: true,
      control: { action: "stop", reason: "incident" },
    });
  }, 40_000);
});

describe("the wishes of a SQLite store", () => {
  it("are a table that only a wish makes: running, reading and stopping a run here make none", async () => {
    const { a, b } = await two(false);
    const has = () =>
      a.devStore.sqlite
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE name = 'studio_run_wishes'")
        .get() !== undefined;
    const id = await a.busy();
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    await a.client.cancel(id);
    expect(has()).toBe(false);
    await b.client.cancel(await a.busy());
    expect(has()).toBe(true);
  }, 40_000);
});
