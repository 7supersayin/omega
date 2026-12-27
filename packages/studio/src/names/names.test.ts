/** The table of names a store proves: written once, before anything is deleted, and what it says of a caller. SQLite, and Postgres where OMEGA_TEST_POSTGRES_URL names one. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServeRunCaller } from "../receipts/run-caller.js";
import { openPostgresPool, type PostgresPool } from "../runs/postgres-connection.js";
import {
  createPostgresStudioRunStore,
  dropPostgresStudioRunStoreSchema,
} from "../runs/postgres-run-store.js";
import { StudioDevStore } from "../store/dev-store.js";
import type { MemoryNames, StoredStart } from "./evidence.js";
import { namesOf, openStudioNames, storeLasts, type OpenNamesOptions } from "./names.js";

/** The kind of the drive the stores lie on, where a test needs one that lasts: the temporary folder can lie in memory. */
const drive = vi.hoisted(() => ({ type: undefined as number | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const statfsSync = (folder: string) =>
    drive.type === undefined ? fs.statfsSync(folder) : { type: drive.type };
  return { ...fs, statfsSync };
});
const EXT4 = 0xef53;

const url = process.env.OMEGA_TEST_POSTGRES_URL;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  drive.type = undefined;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ada: ServeRunCaller = { kind: "user", id: "a-1" };
const bo: ServeRunCaller = { kind: "user", id: "b-2" };
const shop: ServeRunCaller = { kind: "user", id: "shop" };
const at = (day: number): string => `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;

interface Run {
  readonly id: string;
  readonly by: string;
  readonly on?: string;
  readonly day?: number;
  readonly input: object;
}

/** A store as an earlier version left it: its runs, and the receipts of their starts. */
class Earlier {
  readonly starts: StoredStart[] = [];
  constructor(
    readonly devStore: StudioDevStore,
    private readonly pool?: PostgresPool,
  ) {}

  async run({ id, by, on, day = 1, input }: Run): Promise<void> {
    const values = [
      id,
      "desk",
      "succeeded",
      1,
      "trace",
      at(day),
      at(day),
      at(day),
      "{}",
      JSON.stringify({ input: "hello", ...input }),
      "[]",
      "[]",
    ];
    const columns =
      "id, workflow_id, status, attempt, trace_id, created_at, started_at, updated_at, workflow_json, input_json, steps_json, checkpoints_json";
    if (this.pool === undefined)
      this.devStore.sqlite
        .prepare(
          `INSERT INTO studio_runs (${columns}) VALUES (${values.map(() => "?").join(", ")})`,
        )
        .run(...values);
    else
      await this.pool.query(
        `INSERT INTO studio_runs (${columns}) VALUES (${values.map((_, index) => `$${index + 1}`).join(", ")})`,
        values,
      );
    const link = [id, on ?? null, "desk", at(day)];
    if (this.pool === undefined)
      this.devStore.sqlite
        .prepare(
          "INSERT INTO studio_run_links (run_id, thread_id, entry_id, created_at) VALUES (?, ?, ?, ?)",
        )
        .run(...link);
    else
      await this.pool.query(
        "INSERT INTO studio_run_links (run_id, thread_id, entry_id, created_at) VALUES ($1, $2, $3, $4)",
        link,
      );
    this.starts.push({ runId: id, threadId: on ?? null, caller: by, at: at(day) });
  }

  async forget(id: string): Promise<void> {
    if (this.pool === undefined)
      this.devStore.sqlite.prepare("DELETE FROM studio_runs WHERE id = ?").run(id);
    else await this.pool.query("DELETE FROM studio_runs WHERE id = $1", [id]);
  }

  async change(statement: string): Promise<void> {
    if (this.pool === undefined) this.devStore.sqlite.exec(statement);
    else await this.pool.query(statement);
  }

  readonly lines: string[] = [];
  open(more: Partial<OpenNamesOptions> = {}) {
    this.lines.length = 0;
    return openStudioNames({
      devStore: this.devStore,
      notice: (line) => this.lines.push(line),
      starts: async () => this.starts,
      memory: async () => [],
      ...more,
    });
  }
}

async function onFile(): Promise<Earlier> {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-names-"));
  const devStore = await StudioDevStore.open({ location: path.join(dir, "studio.sqlite") });
  cleanups.push(
    () => rm(dir, { recursive: true, force: true }),
    () => devStore.close(),
  );
  return new Earlier(devStore);
}

let schemas = 0;
async function onUrl(): Promise<Earlier> {
  const schema = `omega_names_${process.pid}_${schemas++}`;
  const store = await createPostgresStudioRunStore(url!, { schema, max: 3 });
  const pool = await openPostgresPool(url!, schema, 2);
  const dir = await mkdtemp(path.join(tmpdir(), "omega-names-"));
  const devStore = await StudioDevStore.open({
    location: path.join(dir, "studio.sqlite"),
    runStore: store,
  });
  cleanups.push(
    () => rm(dir, { recursive: true, force: true }),
    () => dropPostgresStudioRunStoreSchema(url!, schema),
    () => pool.end(),
    () => store.close(),
    () => devStore.close(),
  );
  return new Earlier(devStore, pool);
}

const STORES = [
  ["a SQLite file", onFile, false],
  ["a Postgres database", onUrl, url === undefined || url === ""],
] as const;
/** The id of a thread that Studio made. */
const THREAD = "thread_00000001-0000-4000-8000-000000000000";
describe.each(STORES)("names on %s", (_name, make, isSkipped) => {
  const isUrl = make === onUrl;
  const test = it.skipIf(isSkipped);

  test("count as before for the caller who used them most, and for nobody new", async () => {
    const store = await make();
    // Somebody tried the app out under Ada's address first; she used it more.
    await store.run({ id: "1", by: "user:b-2", input: { userId: "ada@shop.test" } });
    for (const id of ["2", "3"])
      await store.run({
        id,
        by: "user:a-1",
        day: 2,
        input: { userId: "Ada@shop.test", workspaceId: "north" },
      });
    const names = await store.open();
    expect(await names.mayNameUser(ada, "ada@shop.test")).toBe(true);
    expect(await names.mayNameUser(bo, "ada@shop.test")).toBe(false);
    expect(await names.mayNameUser({ kind: "user", id: "c-3" }, "ada@shop.test")).toBe(false);
    expect(await names.mayNameUser(ada, "never-seen")).toBe(false);
    expect([
      await names.mayNameWorkspace(ada, "north"),
      await names.mayNameWorkspace(bo, "north"),
    ]).toEqual([true, false]);
    expect(store.lines).toHaveLength(1);
    expect(store.lines[0]).toContain("2 of 2 signed-in people");
  });

  test("of a run that the deployment's token started are in use and nobody's", async () => {
    const store = await make();
    await store.run({
      id: "1",
      by: "token",
      input: { userId: "ada@shop.test", workspaceId: "north" },
    });
    const names = await store.open();
    for (const who of [ada, bo]) expect(await names.mayNameUser(who, "ada@shop.test")).toBe(false);
    expect(await names.mayNameWorkspace(ada, "north")).toBe(false);
  });

  test("are read beside runs with any text in them, and asked for with any text", async () => {
    const store = await make();
    await store.run({
      id: "1",
      by: "user:a-1",
      input: { input: "a\0b \ud800", userId: "x\0y", metadata: { note: "\0" } },
    });
    await store.run({
      id: "2",
      by: "user:c-3",
      input: { input: "\\u0000 \\ud800 😀", userId: "cleo 😀" },
    });
    await store.run({ id: "3", by: "user:c-3", input: { userId: "cleo 😀" } });
    const names = await store.open();
    expect(await names.mayNameUser({ kind: "user", id: "c-3" }, "cleo 😀")).toBe(true);
    for (const [userId, may] of [
      ["a-1", true],
      ["cleo 😀", false],
      ["z\0", false],
      ["\ud800", false],
    ] as const)
      expect(await names.mayNameUser(ada, userId), JSON.stringify(userId)).toBe(may);
    expect(await names.sessionFor(bo, "s\0")).toMatch(/~[0-9a-f]{32}$/);
  });

  test("prove nothing for a caller whose id its receipts could not carry", async () => {
    const store = await make();
    for (const [index, userId] of ["one", "two", "three"].entries())
      await store.run({
        id: String(index),
        by: "user",
        input: { userId, sessionId: "tuesday", workspaceId: "north" },
      });
    const names = await store.open();
    for (const id of ["zoë", "l".repeat(300), "user"]) {
      const caller = { kind: "user", id } as const;
      expect(await names.takesAsSent(caller), id.slice(0, 9)).toBe(false);
      expect(await names.mayNameUser(caller, "one")).toBe(false);
      expect(await names.mayNameWorkspace(caller, "north")).toBe(false);
      expect(await names.sessionFor(caller, "tuesday")).not.toBe("tuesday");
      expect(await names.mayNameUser(caller, id)).toBe(true);
    }
  });

  test("are not somebody's whose own id they are", async () => {
    const store = await make();
    for (const id of ["1", "2"]) await store.run({ id, by: "user:a-1", input: { userId: "b-2" } });
    await store.run({ id: "3", by: "user:b-2", input: {} });
    const names = await store.open();
    expect([await names.mayNameUser(ada, "b-2"), await names.mayNameUser(bo, "b-2")]).toEqual([
      false,
      true,
    ]);
  });

  test("are not somebody's whose own id they are in other capitals", async () => {
    const store = await make();
    await store.run({ id: "1", by: "user:Ada@shop.test", input: { userId: "Ada@shop.test" } });
    for (const id of ["2", "3"])
      await store.run({ id, by: "user:b-2", input: { userId: "ADA@shop.test" } });
    const names = await store.open();
    for (const userId of ["ADA@shop.test", "ada@shop.test"])
      expect(await names.mayNameUser(bo, userId), userId).toBe(false);
    expect(await names.mayNameUser({ kind: "user", id: "Ada@shop.test" }, "ada@shop.test")).toBe(
      true,
    );
  });

  test("of the people a program ran for are theirs when the sign-in returns them, without a word in the log", async () => {
    const store = await make();
    for (const [index, userId] of ["one", "two", "three"].entries())
      await store.run({ id: String(index), by: "user:shop", input: { userId } });
    await store.run({ id: "4", by: "user:b-2", input: { userId: "four" } });
    const names = await store.open();
    const lines = store.lines.length;
    const signedIn = (attributes: object) => ({ kind: "user", id: "c-3", attributes }) as const;
    for (const attributes of [{ username: "one" }, { email: "one" }])
      expect(await names.mayNameUser(signedIn(attributes), "one")).toBe(true);
    expect(store.lines).toHaveLength(lines);
    // A name that a person used: a user name is given out again, an address is the sign-in's word, and the log says so once.
    expect(await names.mayNameUser(signedIn({ username: "four" }), "four")).toBe(false);
    for (let times = 0; times < 2; times += 1)
      expect(await names.mayNameUser(signedIn({ email: "four" }), "four")).toBe(true);
    expect(store.lines.slice(lines)).toHaveLength(1);
  });

  test("are not somebody's whose own id they are, also when that person never named a user", async () => {
    const store = await make();
    await store.run({ id: "1", by: "user:Ada@shop.test", input: {} });
    await store.run({ id: "2", by: "user:b-2", input: { userId: "ADA@shop.test" } });
    const names = await store.open();
    for (const userId of ["ada@shop.test", "ADA@shop.test"])
      expect(await names.mayNameUser(bo, userId), userId).toBe(false);
  });

  test("of one person under a second name make no program of them, and take nothing from somebody else", async () => {
    // Ada's page always sends her e-mail, the sign-in returns her id only; Bo's page does the same.
    const store = await make();
    const times = async (count: number, prefix: string, by: string, userId: string) => {
      for (let index = 0; index < count; index += 1)
        await store.run({ id: `${prefix}${index}`, by, input: { userId } });
    };
    await times(20, "a", "user:a-1", "ada@shop.test");
    await times(8, "b", "user:b-2", "bo@shop.test");
    await times(1, "old", "user:a-1", "ada.old@shop.test");
    await times(1, "dave", "user:a-1", "dave@shop.test");
    await times(1, "zed", "user:c-3", "ada@shop.test");
    const names = await store.open();
    for (const attributes of [undefined, { email: "ada@shop.test" }]) {
      const caller = { ...ada, attributes };
      expect(await names.mayNameUser(caller, "ada@shop.test")).toBe(true);
      for (const userId of ["bo@shop.test", "never-named@shop.test"])
        expect(await names.mayNameUser(caller, userId), userId).toBe(false);
      expect(await names.sessionFor(caller, "bos-session")).not.toBe("bos-session");
    }
    // One more name of somebody else makes three; the sign-in's word for her e-mail leaves her own runs in the count.
    expect(await names.mayNameUser({ kind: "user", id: "c-3" }, "ada@shop.test")).toBe(false);
    expect(store.lines.join()).not.toContain('"a-1" has run');
  });

  test("of three people or more make a program, unless nearly all its runs are for one", async () => {
    const store = await make();
    const customers = (count: number, most: number) =>
      Array.from({ length: count }, (_, index) => ({
        userId: `customer-${index}`,
        times: index === 0 ? most : 1,
      }));
    for (const [who, count, most] of [
      ["two", 2, 1],
      ["three", 3, 1],
      ["one-large", 9, 40],
      ["ten-one-large", 10, 40],
    ] as const)
      for (const { userId, times } of customers(count, most))
        for (let time = 0; time < times; time += 1)
          await store.run({ id: `${who}-${userId}-${time}`, by: `user:${who}`, input: { userId } });
    const names = await store.open();
    for (const [id, isProgram] of [
      ["two", false],
      ["three", true],
      ["one-large", false],
      ["ten-one-large", true],
    ] as const)
      expect(await names.takesAsSent({ kind: "user", id }), id).toBe(isProgram);
  });

  test("are written by the first who writes them and not changed by another", async () => {
    const store = await make();
    await store.open();
    const { names } = store.devStore;
    const use = {
      kind: "user",
      name: "ada@shop.test",
      caller: "user:b-2",
      starts: 9,
      firstAt: at(1),
      lastAt: at(1),
    } as const;
    await names.write([use], { writtenAt: at(1), hasMemory: true, oldestAt: null });
    expect(await names.usesOf("user", "ada@shop.test")).toEqual([]);
  });

  test("stay any name for a caller that ran for others, until the project says no", async () => {
    const store = await make();
    for (const [index, userId] of ["one", "two", "three"].entries())
      await store.run({ id: String(index), by: "user:shop", input: { userId } });
    const names = await store.open();
    expect(store.lines[0]).toContain('"shop" has run for 3 people');
    for (const userId of ["one", "never-seen"])
      expect(await names.mayNameUser(shop, userId)).toBe(true);
    expect(await names.sessionFor(shop, "tuesday")).toBe("tuesday");
    expect(await names.mayNameUser({ ...shop, actsForUsers: false }, "one")).toBe(false);
    const closed = await store.open({ actsForUsers: false });
    expect([
      await closed.mayNameUser(shop, "one"),
      await closed.mayNameUser({ ...shop, actsForUsers: true }, "one"),
    ]).toEqual([false, true]);
    expect(store.lines).toEqual([]);
    // Once its handler has spoken of it, the line about it ends.
    const again = await store.open();
    await again.takesAsSent({ ...shop, actsForUsers: true });
    await store.open();
    expect(store.lines.join()).not.toContain("shop");
  });

  test("of one person under several of its own names make no program of it", async () => {
    const store = await make();
    const own = ["ada@shop.test", "ada@home.test", "ada@work.test"];
    for (const [index, userId] of own.entries())
      await store.run({ id: String(index), by: "user:a-1", input: { userId } });
    const names = await store.open();
    const vouched = { ...ada, attributes: { emails: own } };
    expect(await names.mayNameUser(vouched, "somebody-else")).toBe(false);
    expect(await names.mayNameUser(vouched, "ada@home.test")).toBe(true);
  });

  test("are written once: what runs afterwards proves nothing, at the next start too", async () => {
    const store = await make();
    await store.run({ id: "1", by: "user:a-1", input: { userId: "ada@shop.test" } });
    await store.open();
    for (const [index, userId] of ["one", "two", "three"].entries())
      await store.run({ id: `later-${index}`, by: "user:b-2", day: 9, input: { userId } });
    await store.forget("1");
    const names = await store.open();
    expect(await names.mayNameUser(ada, "ada@shop.test")).toBe(true);
    expect(await names.mayNameUser(bo, "one")).toBe(false);
  });

  test("are written by one of two servers that start at once", async () => {
    const store = await make();
    await store.run({ id: "1", by: "user:a-1", input: { userId: "ada@shop.test" } });
    const opened = await Promise.all([store.open(), store.open(), store.open()]);
    for (const names of opened) expect(await names.mayNameUser(ada, "ada@shop.test")).toBe(true);
  });

  test("are not read again from later runs when their table is gone: then only the sign-in's names count", async () => {
    for (const statement of [
      "DROP TABLE studio_name_mark",
      "DROP TABLE studio_name_uses",
      "DELETE FROM studio_name_mark",
    ]) {
      const store = await make();
      await store.run({ id: "1", by: "user:a-1", input: { userId: "ada@shop.test" } });
      await store.open();
      await store.change(statement);
      const names = await store.open();
      expect(names.state, statement).toBe("lost");
      expect(store.lines[0]).toContain("is gone from this store");
      expect(await names.mayNameUser(ada, "ada@shop.test")).toBe(false);
      expect(
        await names.mayNameUser(
          { ...ada, attributes: { email: "ada@shop.test" } },
          "ada@shop.test",
        ),
      ).toBe(true);
    }
  });

  test("are proven by no run of this version, also for a server that does not know of the lost table", async () => {
    const store = await make();
    await store.open();
    for (const [index, userId] of ["one", "two", "three"].entries())
      await store.run({
        id: String(index),
        by: "user:b-2",
        input: { userId, metadata: { "omega:caller": { kind: "user", id: "b-2" } } },
      });
    await store.run({ id: "4", by: "user:a-1", input: { userId: "ada@shop.test" } });
    await store.change("DROP TABLE studio_name_mark");
    store.devStore.sqlite.exec("DELETE FROM studio_meta WHERE key LIKE 'names_written_at%'");
    const names = await store.open();
    expect([
      await names.mayNameUser(ada, "ada@shop.test"),
      await names.mayNameUser(bo, "one"),
    ]).toEqual([true, false]);
  });

  test.skipIf(isUrl)(
    "come from the project's memory too, at a later start when it could not be read at the first",
    async () => {
      drive.type = EXT4;
      const store = await make();
      await store.run({ id: "1", by: "user:a-1", on: THREAD, input: {} });
      await store.forget("1");
      expect(
        await (await store.open({ memory: async () => undefined })).mayNameUser(
          ada,
          "ada@shop.test",
        ),
      ).toBe(false);
      const asked: string[] = [];
      const kept: MemoryNames = {
        sessionId: THREAD,
        ownerId: "ada@shop.test",
        runs: 1,
        firstAt: at(1),
        lastAt: at(1),
      };
      const read = async (before: string) => {
        asked.push(before);
        return [kept];
      };
      for (let starts = 0; starts < 2; starts += 1)
        expect(await (await store.open({ memory: read })).mayNameUser(ada, "ada@shop.test")).toBe(
          true,
        );
      expect(asked).toHaveLength(1);
      expect(asked[0]! <= new Date().toISOString()).toBe(true);
    },
  );

  test.skipIf(isUrl)(
    "are nobody's by what happened after the first start, when memory is read at a later one",
    async () => {
      const store = await make();
      await store.run({ id: "1", by: "user:a-1", on: THREAD, input: {} });
      await store.open({ memory: async () => undefined });
      // Somebody starts runs on threads that memory knows, one of them named like a session of somebody else.
      const later = new Date(Date.now() + 1_000).toISOString();
      const other = THREAD.replace("0001", "0002");
      for (const threadId of ["cust-42", other])
        store.starts.push({ runId: `later-${threadId}`, threadId, caller: "user:b-2", at: later });
      // And a run with an earlier time turns up, from a server whose clock is behind.
      await store.run({ id: "late", by: "user:b-2", input: { userId: "ada@shop.test" } });
      const memory = ["cust-42", other].map((sessionId) => ({
        sessionId,
        ownerId: "cust-42",
        runs: 9,
        firstAt: at(5),
        lastAt: at(6),
      }));
      const names = await store.open({ memory: async () => memory });
      for (const userId of ["cust-42", "ada@shop.test"])
        expect(await names.mayNameUser(bo, userId), userId).toBe(false);
    },
  );

  test.skipIf(!isUrl)(
    "are not read from memory on a run store URL: other servers' receipts are not here",
    async () => {
      const store = await make();
      await store.run({ id: "1", by: "user:b-2", on: THREAD, input: {} });
      const names = await store.open({ memory: () => Promise.reject(new Error("asked")) });
      expect(await names.mayNameUser(bo, "ada@shop.test")).toBe(false);
    },
  );

  test("do not wait for the project's memory where no signed-in caller had a thread", async () => {
    const store = await make();
    await store.run({ id: "1", by: "user:a-1", input: { userId: "ada@shop.test" } });
    await store.run({ id: "2", by: "token", on: "one", input: {} });
    const names = await store.open({ memory: () => Promise.reject(new Error("asked")) });
    expect(await names.mayNameUser(ada, "ada@shop.test")).toBe(true);
  });

  test("of sessions stay the one's who used them most, and no thread of somebody else takes one", async () => {
    const store = await make();
    for (const id of ["1", "2"])
      await store.run({ id, by: "user:a-1", input: { sessionId: "tuesday" } });
    await store.run({ id: "3", by: "user:b-2", input: { sessionId: "tuesday" } });
    const names = await store.open();
    expect(store.lines.join()).toContain("1 session was used by more than one signed-in caller");
    expect(await names.sessionFor(ada, "tuesday")).toBe("tuesday");
    const own = await names.sessionFor(bo, "tuesday");
    expect(own).toMatch(/^tuesday~[0-9a-f]{32}$/);
    expect(store.lines.at(-1)).toContain('"b-2" sent a sessionId that somebody else began');
    expect([await names.ownsSession(bo, own), await names.ownsSession(ada, own)]).toEqual([
      true,
      false,
    ]);
    expect([
      await names.isSessionOfOthers(bo, "tuesday"),
      await names.isSessionOfOthers(bo, "thursday"),
    ]).toEqual([true, false]);
    await names.noteSession("thursday");
    expect(await names.isSessionOfOthers(bo, "thursday")).toBe(true);
  });

  test("are forgotten with the deployment's data, and stay checked", async () => {
    const store = await make();
    for (const [index, userId] of ["one", "two", "three"].entries())
      await store.run({ id: String(index), by: "user:shop", input: { userId } });
    await (await store.open()).clear();
    for (const names of [namesOf(store.devStore), await store.open()]) {
      expect(names.state).toBe("checked");
      expect(await names.mayNameUser(shop, "one")).toBe(false);
    }
  });

  test("are kept as hashes", async () => {
    const store = await make();
    await store.run({
      id: "1",
      by: "user:a-1",
      input: { userId: "ada@shop.test", sessionId: "tuesday" },
    });
    await store.open();
    const rows = JSON.stringify(await store.devStore.names.kept());
    expect(rows).toContain("user:a-1");
    for (const name of ["ada@shop.test", "tuesday"]) expect(rows).not.toContain(name);
  });
});

describe.skipIf(url === undefined || url === "")(
  "a store that moves from its file to a Postgres database",
  () => {
    it("takes along what the file proves, whether its names were checked there or not, and nothing that ran there afterwards", async () => {
      for (const wasChecked of [true, false]) {
        const before = await onFile();
        const { location } = before.devStore;
        for (const id of ["1", "2"])
          await before.run({ id, by: "user:a-1", input: { userId: "ada@shop.test" } });
        if (wasChecked) {
          await before.open();
          for (const id of ["3", "4", "5"])
            await before.run({ id, by: "user:b-2", day: 9, input: { userId: "ada@shop.test" } });
        }
        before.devStore.close();
        const schema = `omega_names_move_${process.pid}_${schemas++}`;
        cleanups.push(() => dropPostgresStudioRunStoreSchema(url!, schema));
        for (let starts = 0; starts < 2; starts += 1) {
          const store = await createPostgresStudioRunStore(url!, { schema, max: 3 });
          const devStore = await StudioDevStore.open({ location, runStore: store });
          const names = await openStudioNames({
            devStore,
            starts: async () => before.starts,
            memory: async () => [],
          });
          const word = `checked before: ${wasChecked}, start ${starts}`;
          expect(await names.mayNameUser(ada, "ada@shop.test"), word).toBe(true);
          expect(await names.mayNameUser(bo, "ada@shop.test"), word).toBe(false);
          devStore.close(); // and with it its run store
        }
      }
    });
  },
);

describe("a store without earlier runs", () => {
  it("is checked when it lasts, with one line until the project has said", async () => {
    const store = await onFile();
    const names = await store.open();
    expect(names.state).toBe(storeLasts(store.devStore.location, false) ? "checked" : "open");
    await store.open({ actsForUsers: false });
    expect(store.lines).toEqual([]);
  });

  it("is open, as before, when it does not last and the project has not said anything", async () => {
    const devStore = await StudioDevStore.open({ location: ":memory:" });
    cleanups.push(() => devStore.close());
    const store = new Earlier(devStore);
    expect((await store.open()).state).toBe("open");
    expect(store.lines).toHaveLength(1);
    expect(store.lines[0]).toContain("does not check whom");
    expect(await namesOf(devStore).mayNameUser(ada, "bo")).toBe(true);
    expect(await namesOf(devStore).mayNameUser({ ...ada, actsForUsers: false }, "bo")).toBe(false);
    expect((await store.open({ actsForUsers: false })).state).toBe("checked");
    expect(await namesOf(devStore).mayNameUser(ada, "bo")).toBe(false);
  });

  it("takes only the sign-in's names where nobody opened its names", async () => {
    expect(await namesOf({}).mayNameUser(ada, "bo")).toBe(false);
    expect(await namesOf({}).mayNameUser(ada, "a-1")).toBe(true);
  });
});
