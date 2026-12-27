// An erased memory takes the summaries that dreams made of it, and the texts about it in the receipts of the dreams. A rollback brings none of its words back.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  registerRemoteMemoryMirror,
  summarizeMemoryDeletionReceipt,
  verifiablyDeleteMemories,
  verifiablyDeleteMemory,
} from "../memory-deletion.js";
import { DreamSummaries } from "../dream-summaries.js";
import { createTenantScopedMemoryStore } from "../memory-tenant-scoped-store.js";
import { FileMemoryStore, InMemoryMemoryStore } from "../stores/memory.js";
import type { MemoryRecord } from "../types.js";
import { DreamingEngine } from "./index.js";

const WORD = "zebrafinch-8822";
const FAST = { verifyAttempts: 1, verifyRetryDelayMs: 0 };
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

type Store = InMemoryMemoryStore | FileMemoryStore;
const stores: ReadonlyArray<readonly [string, () => Promise<Store>]> = [
  ["in memory", async () => new InMemoryMemoryStore()],
  [
    "in a file",
    async () => {
      const folder = await mkdtemp(path.join(tmpdir(), "omega-erase-summaries-"));
      folders.push(folder);
      return new FileMemoryStore(path.join(folder, "memory.json"));
    },
  ],
];

const note = (store: Store, content: string, sessionId: string, more: object = {}) =>
  store.put({
    ...{ scope: "workspace", workspaceId: "ws", kind: "episodic", sessionId, tags: ["boats"] },
    ...{ importance: 0.5, content, metadata: {}, ...more },
  } as Parameters<Store["put"]>[0]);

/** Three notes that look alike; the one with the word leads the summary. */
async function crew(store: Store): Promise<string> {
  const text = "The captain of the boat crew says";
  const led = await note(store, `${text} the safe word ${WORD} at the harbor`, "a", {
    importance: 0.9,
  });
  await note(store, `${text} hello at the harbor`, "b");
  await note(store, `${text} goodbye at the harbor`, "c");
  return led.id;
}

const all = (store: Store) => store.list(undefined, { allTenants: true });
const summaries = async (store: Store) =>
  (await all(store)).filter((record) => record.metadata?.["dreamId"] !== undefined);
/** Every place that can still say the word: the memories, their log, and the receipts of the dreams with their undo. */
async function places(store: Store, engine: DreamingEngine): Promise<string[]> {
  const said = (value: unknown): boolean => JSON.stringify(value).includes(WORD);
  return [
    ...((await all(store)).some(said) ? ["memories"] : []),
    ...((await store.listOperations()).some(said) ? ["log"] : []),
    ...(said(await engine.history({ limit: 50, includeUndo: true })) ? ["receipts"] : []),
  ];
}

describe.each(stores)("an erased memory and the summaries of dreams (%s)", (_name, open) => {
  it("takes them, says so, and leaves the other memories and nothing of its words", async () => {
    const store = await open(),
      id = await crew(store),
      engine = new DreamingEngine({ store });
    const { dreamId } = await engine.runDreamCycle();
    const made = await summaries(store);
    expect(made.length).toBeGreaterThan(1);
    expect(JSON.stringify(made)).toContain(WORD);
    const receipt = await verifiablyDeleteMemory(store, id, FAST);
    expect([receipt.deleted, receipt.verified, receipt.summariesErased]).toEqual([
      true,
      true,
      made.length,
    ]);
    expect(summarizeMemoryDeletionReceipt(receipt)).toContain(
      `${made.length} summaries made of it erased`,
    );
    expect([(await all(store)).length, await places(store, engine)]).toEqual([2, []]);
    await engine.rollbackDreamCycle(dreamId);
    expect([(await all(store)).length, await places(store, engine)]).toEqual([2, []]);
    await engine.runDreamCycle(); // of the two that are left
    expect((await summaries(store)).length).toBeGreaterThan(0);
    expect(await places(store, engine)).toEqual([]);
  });

  it("lets the next dream make a summary again, without the erased one", async () => {
    const store = await open(),
      id = await crew(store),
      engine = new DreamingEngine({ store });
    await note(store, "The captain of the boat crew says welcome at the harbor", "e");
    await engine.runDreamCycle();
    await verifiablyDeleteMemory(store, id, FAST);
    expect(await summaries(store)).toEqual([]);
    await engine.runDreamCycle();
    expect((await summaries(store)).length).toBeGreaterThan(0);
    expect(await places(store, engine)).toEqual([]);
  });

  it("takes a summary that was made of a summary", async () => {
    const store = await open(),
      id = await crew(store),
      engine = new DreamingEngine({ store });
    await engine.runDreamCycle();
    const [first] = await summaries(store);
    await note(store, `Of a summary: ${WORD}`, "d", {
      metadata: { dreamId: "dream_2", consolidatedFrom: [first!.id] },
    });
    const count = (await summaries(store)).length;
    expect((await verifiablyDeleteMemory(store, id, FAST)).summariesErased).toBe(count);
    expect(await places(store, engine)).toEqual([]);
  });

  it("gives each its own receipt when they are asked for together", async () => {
    const store = await open();
    await crew(store);
    await new DreamingEngine({ store }).runDreamCycle();
    const ids = (await all(store)).map((record) => record.id);
    const receipts = await verifiablyDeleteMemories(store, ids, FAST);
    expect(receipts.map((receipt) => receipt.recordId)).toEqual(ids);
    expect(
      receipts.every(
        (receipt) => receipt.deleted && receipt.verified && receipt.summariesErased === undefined,
      ),
    ).toBe(true);
    expect(await all(store)).toEqual([]);
  });

  it("keeps the ones it is told to keep, and is then not verified, whatever they say", async () => {
    const store = await open(),
      id = await crew(store);
    await new DreamingEngine({ store }).runDreamCycle();
    const others = await summaries(store);
    const kept = await note(store, "A lesson in other words", "d", {
      kind: "semantic",
      tags: [],
      metadata: { dreamId: "dream_2", consolidatedFrom: [id] },
    });
    const receipt = await verifiablyDeleteMemory(store, id, { ...FAST, keepSummaryIds: [kept.id] });
    expect([receipt.deleted, receipt.verified, receipt.summariesErased]).toEqual([
      true,
      false,
      others.length,
    ]);
    expect(receipt.auditVerificationReason).toBe(
      "Erasure is incomplete: a summary that a dream made of the erased record is still stored.",
    );
    expect((await summaries(store)).map((record) => record.id)).toEqual([kept.id]);
    await verifiablyDeleteMemory(store, kept.id, FAST);
    expect((await verifiablyDeleteMemory(store, id, FAST)).verified).toBe(true);
  });

  it("is not verified while the store does not erase one", async () => {
    const store = await open(),
      id = await crew(store),
      erase = store.delete.bind(store);
    await new DreamingEngine({ store }).runDreamCycle();
    const [held] = await summaries(store);
    store.delete = async (...given) => given[0] !== held!.id && (await erase(...given));
    const receipt = await verifiablyDeleteMemory(store, id, FAST);
    expect([receipt.deleted, receipt.verified, (await summaries(store)).length]).toEqual([
      true,
      false,
      1,
    ]);
  });

  it("takes a parked one, so that a restore does not bring it back", async () => {
    const store = await open(),
      id = await crew(store),
      engine = new DreamingEngine({ store });
    await engine.runDreamCycle();
    const made = (await summaries(store)).map((record) => record.id);
    await store.tombstone(made[0]!, { reason: "not used for long" });
    const receipt = await verifiablyDeleteMemory(store, id, FAST);
    expect([
      receipt.verified,
      receipt.summariesErased,
      await store.listTombstones({ allTenants: true }),
    ]).toEqual([true, made.length, []]);
    await store.restore(made[0]!).catch(() => undefined);
    expect([await summaries(store), await places(store, engine)]).toEqual([[], []]);
  });

  it("finds them for a memory that is already gone, and a tenant view leaves an id it does not know", async () => {
    const store = await open(),
      id = await crew(store),
      engine = new DreamingEngine({ store });
    await engine.runDreamCycle();
    const keepSummaryIds = (await summaries(store)).map((record) => record.id);
    await verifiablyDeleteMemory(store, id, { ...FAST, keepSummaryIds });
    const view = createTenantScopedMemoryStore(store, { workspaceId: "ws" });
    expect((await verifiablyDeleteMemory(view, id, FAST)).summariesErased).toBeUndefined();
    const again = await verifiablyDeleteMemory(store, id, FAST);
    expect([again.found, again.verified, again.summariesErased]).toEqual([
      false,
      true,
      keepSummaryIds.length,
    ]);
    expect(summarizeMemoryDeletionReceipt(again)).toContain(
      ` · ${keepSummaryIds.length} summaries made of it erased`,
    );
    expect(await places(store, engine)).toEqual([]);
  });

  it("leaves a memory that a person linked by hand, and one of other sources", async () => {
    const store = await open(),
      id = await crew(store);
    const own = await note(store, "My own page about the crew", "d", {
      metadata: { consolidatedFrom: [id] },
    });
    const other = await note(store, "Of something else", "d", {
      metadata: { dreamId: "dream_1", consolidatedFrom: ["mem_other"] },
    });
    expect((await verifiablyDeleteMemory(store, id, FAST)).summariesErased).toBeUndefined();
    expect((await all(store)).map((record) => record.id)).toEqual(
      expect.arrayContaining([own.id, other.id]),
    );
  });

  it("takes the links that name them, and their copies on a mirror", async () => {
    const store = await open(),
      id = await crew(store),
      asked: string[] = [];
    await new DreamingEngine({ store }).runDreamCycle();
    const made = (await summaries(store)).map((record) => record.id);
    const page = await note(store, "My page", "d", { kind: "semantic", tags: [] });
    await store.createLink({ sourceId: page.id, targetId: made[0]!, kind: "about" });
    let down = made[0];
    registerRemoteMemoryMirror(store, {
      label: "mirror",
      eraseAndVerify: async ({ recordId }) => {
        asked.push(recordId);
        if (recordId === down) throw new Error("no answer");
        return { erased: true, verified: true };
      },
    });
    const receipt = await verifiablyDeleteMemory(store, id, FAST);
    expect([receipt.verified, receipt.remoteResidualDetail]).toEqual([
      false,
      `mirror: unverified remote erasure of the summaries made of it (${made[0]})`,
    ]);
    expect([asked.sort(), await store.listLinks()]).toEqual([[...made, id].sort(), []]);
    down = undefined;
    expect((await verifiablyDeleteMemory(store, made[0]!, FAST)).verified).toBe(true);
  });

  it("takes one that was made of a fact of the erased memory", async () => {
    const store = await open();
    const turn = await note(store, `I moor at ${WORD}`, "a", { kind: "episodic", tags: [] });
    const fact = await note(store, `moors at ${WORD}`, "a", {
      kind: "semantic",
      tags: [],
      metadata: { fact: { sourceRecordIds: [turn.id] } },
    });
    await note(store, `Lesson: moors at ${WORD}`, "a", {
      kind: "semantic",
      tags: [],
      metadata: { dreamId: "dream_1", consolidatedFrom: [fact.id] },
    });
    const receipt = await verifiablyDeleteMemory(store, turn.id, FAST);
    expect([receipt.verified, receipt.summariesErased, await all(store)]).toEqual([true, 1, []]);
  });

  it("leaves the summary of another owner or organization", async () => {
    const store = await open();
    const own = await note(store, `The word is ${WORD}`, "a", {
      ownerId: "ada",
      orgId: "org-a",
      tags: [],
    });
    const made = { dreamId: "dream_1", consolidatedFrom: [own.id] };
    const others = [
      { ownerId: "bob", orgId: "org-a" },
      { ownerId: "ada", orgId: "org-b" },
    ];
    for (const other of others)
      await note(store, `Lesson: The word is ${WORD}`, "b", { ...other, tags: [], metadata: made });
    const receipt = await verifiablyDeleteMemory(store, own.id, FAST);
    expect([receipt.deleted, receipt.summariesErased, (await all(store)).length]).toEqual([
      true,
      undefined,
      2,
    ]);
  });

  it("is in no text of a conflict that a dream found", async () => {
    const store = await open(),
      engine = new DreamingEngine({ store });
    const ids: string[] = [];
    for (const [who, value] of [
      ["a", WORD],
      ["b", "walrus-1"],
    ] as const)
      ids.push(
        (
          await note(store, `The deploy port of the harbor app is ${value}`, who, {
            kind: "semantic",
            tags: [],
            importance: 1,
          })
        ).id,
      );
    const receipt = await engine.runDreamCycle();
    expect(receipt.flaggedConflicts.map(({ reason }) => reason).join()).toContain(WORD);
    await verifiablyDeleteMemory(store, ids[0]!, FAST);
    expect(await places(store, engine)).toEqual([]);
  });

  it("does not come back as the equal one that a dream took out", async () => {
    const store = await open(),
      engine = new DreamingEngine({ store });
    const words = `The safe word of the harbor is ${WORD}`,
      plain = { kind: "semantic", tags: [] };
    const kept = await note(store, words, "a", { ...plain, importance: 0.9 });
    const twin = await note(store, "something else for now", "a", plain);
    await store.update(twin.id, { content: words });
    const { dreamId, metrics } = await engine.runDreamCycle();
    expect([metrics.duplicatesPruned, (await all(store)).map((record) => record.id)]).toEqual([
      1,
      [kept.id],
    ]);
    const receipt = await verifiablyDeleteMemory(store, kept.id, FAST);
    expect([receipt.verified, await places(store, engine)]).toEqual([true, []]);
    await engine.rollbackDreamCycle(dreamId);
    expect([await all(store), await places(store, engine)]).toEqual([[], []]);
  });
});

describe("the order in which summaries are erased", () => {
  const record = (id: string, of: readonly string[]): MemoryRecord =>
    ({ id, metadata: { dreamId: "dream_1", consolidatedFrom: of } }) as unknown as MemoryRecord;

  it("puts each before what it was made of, also in a long chain or a circle", () => {
    const chain = Array.from({ length: 30_000 }, (_, at) => record(`s${at}`, [`s${at + 1}`]));
    const long = new DreamSummaries(chain);
    expect([...long.of("s30000").keys()]).toEqual(chain.map(({ id }) => id));
    expect(long.first(chain.map(({ id }) => id).reverse())).toEqual(chain.map(({ id }) => id));
    const circle = new DreamSummaries([
      record("x", ["y"]),
      record("y", ["x"]),
      record("z", ["note"]),
    ]);
    expect([...circle.of("x").keys()]).toEqual(["y"]);
    expect([...circle.first(["note", "x", "y", "z", "other"])].sort()).toEqual([
      "note",
      "other",
      "x",
      "y",
      "z",
    ]);
    expect(circle.first(["note", "z"])).toEqual(["z", "note"]);
  });
});
