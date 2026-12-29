// The project change stream of servers that share one Postgres run store (`omega serve --run-store-url`): threads and the
// runs' links to them are in the database, not in a server's own file. What the stream says on SQLite is in
// changes.test.ts. Runs only when OMEGA_TEST_POSTGRES_URL names a database.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agent, createOmega, InMemoryTraceSink } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import {
  applyStudioChangeFrame,
  EMPTY_STUDIO_PROJECT_STATE,
  parseStudioChangeFrame,
  StudioClient,
} from "@omega/studio-protocol/client";
import { loadChatAgentEntry } from "../chat/agent-kind.js";
import { STUDIO_PRESET_DECISION_HEADER } from "../presets/decision.js";
import type { StudioProject } from "../project/types.js";
import { openPostgresPool } from "../runs/postgres-connection.js";
import { dropPostgresStudioRunStoreSchema } from "../runs/postgres-run-store.js";
import { openStudioRunStoreUrl } from "../runs/run-store-url.js";
import { startStudioServer } from "../server.js";
import { StudioDevStore } from "../store/dev-store.js";

const url = process.env.OMEGA_TEST_POSTGRES_URL;
const SCHEMA = `omega_change_stream_${String(process.pid)}`;
const masks = { key: Buffer.alloc(32, 7), deployment: "change-stream" };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** One server of the deployment, with a file of its own; `hold` keeps the model of its agent waiting. */
async function boot(ownThreads = false) {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-studio-change-stream-"));
  let held: Promise<void> | undefined;
  const model = functionModel({
    id: "change-stream-deterministic",
    respond: async () => {
      await held;
      return "answered";
    },
  });
  const helper = agent({
    id: "helper",
    name: "Helper",
    model: model.id,
    instructions: "Help.",
    tools: [],
    memory: false,
  });
  const app = createOmega({ providers: [model], agents: [helper], trace: new InMemoryTraceSink() });
  const project: StudioProject = {
    name: "change-stream",
    root: dir,
    source: "manifest",
    secretValues: [],
    entries: [
      {
        id: "helper",
        kind: "agent",
        label: "helper",
        source: { module: "./helper.ts", export: "helper" },
        body: loadChatAgentEntry(helper, { module: { app }, where: "./helper.ts#helper" }),
      },
    ],
  };
  const shared = await openStudioRunStoreUrl(url!, { schema: SCHEMA, masks });
  const devStore = await StudioDevStore.open({
    location: path.join(dir, "studio.sqlite"),
    runs: shared.runs,
    // As a program does that starts this server itself and counts or logs what is asked of the store.
    runStore: !ownThreads
      ? shared.store
      : Object.create(shared.store, {
          threads: {
            value: new Proxy(shared.store.threads, {
              get: (target, key) => {
                const value: unknown = Reflect.get(target, key);
                return typeof value === "function" ? value.bind(target) : value;
              },
            }),
          },
        }),
  });
  const server = await startStudioServer({
    project,
    devStore,
    sharedMasks: shared.masks!,
    identity: { mode: "serve" },
  });
  cleanups.push(async () => {
    await server.close();
    devStore.close();
    await shared.close();
    await rm(dir, { recursive: true, force: true });
  });
  /** A client whose requests carry what the front of `omega serve` decided for its caller. */
  const as = (owner?: string) =>
    new StudioClient({
      baseUrl: server.url,
      token: server.token,
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set(STUDIO_PRESET_DECISION_HEADER, '[{"id":null,"readable":true}]');
        if (owner !== undefined) {
          headers.set("x-omega-thread-stamp", JSON.stringify({ owner }));
          headers.set("x-omega-thread-scope", JSON.stringify({ owner }));
        }
        return fetch(input, { ...init, headers });
      },
    });
  /** What a page of that caller holds: the change stream's frames applied one after another. */
  const follow = async (owner?: string) => {
    const page = { state: EMPTY_STUDIO_PROJECT_STATE, frames: 0 };
    const stream = as(owner).openStream(
      "/studio/v1/changes/stream",
      {
        onFrame: (frame) => {
          const change = parseStudioChangeFrame(frame);
          if (change === undefined) return;
          page.state = applyStudioChangeFrame(page.state, change);
          page.frames += 1;
        },
      },
      true,
    );
    const done = stream.done.catch(() => undefined);
    cleanups.push(async () => {
      stream.close();
      await done;
    });
    await expect.poll(() => page.frames, { timeout: 10_000 }).toBeGreaterThan(0);
    return page;
  };
  const holdAnswers = () => {
    let release!: () => void;
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    cleanups.push(release);
    return release;
  };
  return { as, follow, holdAnswers };
}

describe.skipIf(url === undefined || url === "")(
  "project change stream on a Postgres run store (OMEGA_TEST_POSTGRES_URL)",
  () => {
    beforeEach(async () => {
      await dropPostgresStudioRunStoreSchema(url!, SCHEMA);
      cleanups.push(() => dropPostgresStudioRunStoreSchema(url!, SCHEMA));
    });

    it("names the thread of a run while it answers, on the server that runs it and on another", async () => {
      const a = await boot();
      const b = await boot();
      const thread = await a.as().createThread({ entryId: "helper" });
      const pages = [await a.follow(), await b.follow()];
      const release = a.holdAnswers();
      const run = await a.as().sendChatMessage(thread.id, { message: "one" }, { background: true });
      for (const page of pages) {
        await expect
          .poll(() => page.state.runs[run.id], { timeout: 10_000 })
          .toMatchObject({ threadId: thread.id, entryId: "helper", status: "running" });
        await expect
          .poll(() => page.state.threads[thread.id], { timeout: 10_000 })
          .toMatchObject({ runs: [{ id: run.id, status: "running" }], lastRunStatus: "running" });
      }
      // A page opened meanwhile has it from its first frame.
      expect((await b.follow()).state.threads[thread.id]?.runs).toMatchObject([
        { id: run.id, status: "running" },
      ]);
      release();
      const stored = async () => (await b.as().listThreads()).threads;
      for (const page of pages) {
        await expect
          .poll(() => page.state.threads[thread.id]?.lastRunStatus, { timeout: 10_000 })
          .toBe("succeeded");
        await expect
          .poll(async () => [page.state.threads[thread.id]], { timeout: 10_000 })
          .toEqual(await stored());
      }
      // A thread that only changed its name, and one that is gone.
      await a.as().updateThread(thread.id, { name: "Renamed" });
      await expect
        .poll(() => pages[1]!.state.threads[thread.id]?.name, { timeout: 10_000 })
        .toBe("Renamed");
      await a.as().deleteThread(thread.id);
      await expect
        .poll(() => Object.keys(pages[1]!.state.threads), { timeout: 10_000 })
        .toEqual([]);
    }, 60_000);

    it("tells it of a run store too that the program wrapped", async () => {
      const a = await boot(true);
      const page = await a.follow();
      const thread = await a.as().createThread({ entryId: "helper" });
      const release = a.holdAnswers();
      const run = await a.as().sendChatMessage(thread.id, { message: "one" }, { background: true });
      await expect
        .poll(() => page.state.threads[thread.id], { timeout: 10_000 })
        .toMatchObject({ runs: [{ id: run.id, status: "running" }], lastRunStatus: "running" });
      expect(page.state.runs[run.id]).toMatchObject({ threadId: thread.id });
      release();
      await expect
        .poll(() => page.state.threads[thread.id]?.lastRunStatus, { timeout: 10_000 })
        .toBe("succeeded");
    }, 30_000);

    it("shows a caller with a scope the threads and runs of that scope only", async () => {
      const a = await boot();
      const b = await boot();
      const early = await a.as("alice").createThread({ entryId: "helper" });
      const earlyRun = await a.as("alice").sendChatMessage(early.id, { message: "one" });
      const hidden = await a.as("bob").createThread({ entryId: "helper" });
      const hiddenRun = await a.as("bob").sendChatMessage(hidden.id, { message: "one" });
      const alice = await b.follow("alice");
      const bob = await b.follow("bob");
      const all = await b.follow();
      const names = (page: typeof alice) => ({
        threads: Object.keys(page.state.threads).sort(),
        runs: Object.keys(page.state.runs).sort(),
      });
      expect(names(alice)).toEqual({ threads: [early.id], runs: [earlyRun.id] });
      expect(names(bob)).toEqual({ threads: [hidden.id], runs: [hiddenRun.id] });

      const release = a.holdAnswers();
      const later = await a
        .as("alice")
        .sendChatMessage(early.id, { message: "two" }, { background: true });
      const laterHidden = await a
        .as("bob")
        .sendChatMessage(hidden.id, { message: "two" }, { background: true });
      await expect
        .poll(() => alice.state.runs[later.id], { timeout: 10_000 })
        .toMatchObject({ threadId: early.id, status: "running" });
      await expect
        .poll(() => bob.state.runs[laterHidden.id], { timeout: 10_000 })
        .toMatchObject({ threadId: hidden.id, status: "running" });
      release();
      await expect
        .poll(() => [later.id, laterHidden.id].map((id) => all.state.runs[id]?.status), {
          timeout: 10_000,
        })
        .toEqual(["succeeded", "succeeded"]);
      await expect
        .poll(() => alice.state.threads[early.id]?.lastRunStatus, { timeout: 10_000 })
        .toBe("succeeded");
      expect(names(alice)).toEqual({ threads: [early.id], runs: [earlyRun.id, later.id].sort() });
      expect(names(bob)).toEqual({
        threads: [hidden.id],
        runs: [hiddenRun.id, laterHidden.id].sort(),
      });
      expect(names(all).runs).toHaveLength(4);
    }, 60_000);

    it("misses no change: the same millisecond, a clock that is behind, a transaction that ends late", async () => {
      const a = await boot();
      const b = await boot();
      const pool = await openPostgresPool(url!, SCHEMA, 2);
      cleanups.push(() => pool.end());
      const made = [];
      for (const _ of [1, 2, 3]) made.push((await a.as().createThread({ entryId: "helper" })).id);
      const [one, two, three] = made as [string, string, string];
      const run = await a.as().sendChatMessage(one, { message: "one" });
      const page = await b.follow();
      const name = (id: string) => page.state.threads[id]?.name;
      const rename = (id: string, to: string, at: string, on: Pick<typeof pool, "query"> = pool) =>
        on.query("UPDATE studio_threads SET name = $1, updated_at = $2 WHERE id = $3", [
          to,
          at,
          id,
        ]);

      // Two changes with one time: the second changes nothing but the name.
      await rename(one, "first", "2026-12-26T14:00:00.000Z");
      await expect.poll(() => name(one), { timeout: 5_000 }).toBe("first");
      await rename(one, "second", "2026-12-26T14:00:00.000Z");
      await expect.poll(() => name(one), { timeout: 5_000 }).toBe("second");
      // A server whose clock is an hour behind.
      await rename(one, "third", "2026-12-26T13:00:00.000Z");
      await expect.poll(() => name(one), { timeout: 5_000 }).toBe("third");

      // A transaction that writes before many looks and ends after them; what others write meanwhile is shown at once.
      const late = await pool.connect();
      try {
        await late.query("BEGIN");
        await rename(two, "late", "2026-12-26T14:00:01.000Z", late as never);
        await late.query(
          "INSERT INTO studio_run_links (run_id, thread_id, entry_id, created_at) VALUES ('late-run', $1, 'helper', '2026-12-26T14:00:01.000Z')",
          [three],
        );
        for (const to of ["a", "b", "c"]) {
          await rename(one, to, "2026-12-26T14:00:02.000Z");
          await expect.poll(() => name(one), { timeout: 5_000 }).toBe(to);
        }
        expect(name(two)).not.toBe("late");
        const next = await a.as().sendChatMessage(three, { message: "one" });
        await expect.poll(() => page.state.runs[next.id]?.threadId, { timeout: 5_000 }).toBe(three);
        await late.query("COMMIT");
        await expect.poll(() => name(two), { timeout: 5_000 }).toBe("late");
        // The late link was given its place before the other one: the thread's last run stays the later one.
        await expect
          .poll(() => page.state.threads[three], { timeout: 5_000 })
          .toMatchObject({ runCount: 2, lastRunId: next.id });
      } finally {
        late.release();
      }

      // One gone and one new in the same moment: as many rows as before.
      await pool.query("DELETE FROM studio_run_links WHERE run_id = 'late-run'");
      await pool.query(
        "BEGIN; DELETE FROM studio_threads WHERE id = '" +
          two +
          "'; INSERT INTO studio_threads (id, entry_id, name, metadata_json, created_at, updated_at) VALUES ('thread_new', 'helper', 'New', '{}', '2026-12-26T14:00:00.000Z', '2026-12-26T14:00:00.000Z'); COMMIT",
      );
      await expect
        .poll(() => Object.keys(page.state.threads).sort(), { timeout: 5_000 })
        .toEqual([one, three, "thread_new"].sort());
      // A run that is deleted, and one that is only taken out of its thread.
      await a.as().deleteRun(run.id);
      await expect.poll(() => page.state.runs[run.id], { timeout: 5_000 }).toBeUndefined();

      // In the end the page holds what the endpoints say, and what a page opened now is told.
      const sorted = <Item extends { readonly id: string }>(items: readonly Item[]) =>
        [...items].sort((x, y) => (x.id < y.id ? -1 : 1));
      await expect
        .poll(() => sorted(Object.values(page.state.threads)), { timeout: 5_000 })
        .toEqual(sorted((await b.as().listThreads()).threads));
      expect((await a.follow()).state).toEqual(page.state);
    }, 60_000);
  },
);
