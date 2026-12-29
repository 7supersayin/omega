import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentSpec, DurableRunRecord, JsonValue } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRedactionMemo, stringifyRedacted } from "../connect/known-secret-values.js";
import { copyOf, RecordParts, rowTexts } from "./kept-record.js";
import {
  ChatSessionStoreV2,
  chatSessionIndexEntry,
  chatSessionRecordFileName,
  chatSessionStoreV2Root,
} from "./session-store-v2.js";

const reads = vi.hoisted(() => ({ records: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = ((...args: Parameters<typeof actual.readFile>) => {
    if (/[/\\]records[/\\]/.test(String(args[0]))) reads.records += 1;
    return actual.readFile(...args);
  }) as typeof actual.readFile;
  return { ...actual, readFile, default: { ...actual, readFile } };
});

const agent: AgentSpec = {
  id: "omega-chat",
  name: "Omega",
  instructions: "chat\nin lines",
  model: "m",
};
const values = ["held-value-0123456789"];
const sumOf = (text: string): string => createHash("sha256").update(text).digest("hex");
const row = (index: number, more: object = {}): JsonValue =>
  ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: `Line ${index}\n\t"quoted" \\ ü 日本 \u2028`,
    ...more,
  }) as JsonValue;
const rowsOf = (record: DurableRunRecord) => record.metadata!["transcript"] as JsonValue[];
const recordWith = (metadata: object): DurableRunRecord =>
  ({
    id: "run-1",
    agent,
    input: { input: "", sessionId: "s" },
    status: "queued",
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:01.000Z",
    checkpoints: [{ id: "c1", label: "a", createdAt: "x", metadata: { deep: [1, { b: null }] } }],
    metadata,
  }) as unknown as DurableRunRecord;

/** What a save wrote until now: the whole record masked, and read back. */
const whole = (record: DurableRunRecord) => {
  const text = `${stringifyRedacted(record, values, 2)}\n`;
  const read = JSON.parse(text) as DurableRunRecord;
  return { text, read, sum: sumOf(text), revision: chatSessionIndexEntry(read).revision };
};

function expectAsWhole(parts: RecordParts, record: DurableRunRecord): DurableRunRecord {
  const made = parts.textOf(record, values, createRedactionMemo())!;
  const { text, read, sum, revision } = whole(record);
  expect(made.bytes.toString("utf8")).toBe(text);
  expect(made.record).toEqual(read);
  expect(made).toMatchObject({ sum, revision });
  made.done();
  return made.record;
}

describe("the text of a record, put together from its parts", () => {
  it("has the bytes of the record written whole, save after save", () => {
    const parts = new RecordParts();
    let record = expectAsWhole(
      parts,
      recordWith({
        chatSessionId: "s",
        empty: {},
        none: [],
        nothing: null,
        left: undefined,
        number: 1.5,
        'a name with "quotes" and ü': true,
        10: "ten",
        2: "two",
        ["__proto__"]: { own: 1 },
        transcript: [row(0), row(1), "a word", 3, null, undefined, [], {}, [1, [2, { a: [] }]]],
      }),
    );
    for (let turn = 2; turn < 40; turn += 2) {
      const saved = rowsOf(record);
      const rows = [...saved, row(turn), row(turn + 1, { did: [{ tool: "shell", n: turn }] })];
      if (turn % 6 === 0) rows.splice(3, 2);
      if (turn % 10 === 0) rows.unshift(rows.pop()!);
      const before = record;
      record = expectAsWhole(parts, {
        ...copyOf(record),
        updatedAt: `2026-12-27T00:01:${turn}.000Z`,
        metadata: {
          ...record.metadata,
          transcript: rows,
          [`more${turn % 8}`]: { turn, key: `it is ${values[0]} here` },
        },
      });
      expect(rowsOf(record)[1]).toBe(turn % 10 === 0 ? saved[0] : rowsOf(before)[1]);
    }
    expect(JSON.stringify(record)).not.toContain(values[0]);
  });

  it("knows a part again that somebody made anew, and sees when it is another one", () => {
    const parts = new RecordParts();
    const metadata = () => ({
      lists: { one: [1, { two: "three" }] },
      transcript: [row(0), row(1)],
    });
    const first = expectAsWhole(parts, recordWith(metadata()));
    const next = expectAsWhole(parts, recordWith(metadata()));
    expect(next.metadata!["lists"]).toBe(first.metadata!["lists"]);
    expect(rowsOf(next)[1]).toBe(rowsOf(first)[1]);
    const other = expectAsWhole(parts, recordWith({ ...metadata(), transcript: [row(1), row(0)] }));
    expect(rowsOf(other)[0]).not.toBe(rowsOf(first)[0]);
  });

  it("holds a key back that a caller put into an object it had given before", () => {
    const parts = new RecordParts();
    const queue = { waits: ["one"] };
    const first = expectAsWhole(parts, recordWith({ queue }));
    queue.waits.push(`then ${values[0]}`);
    expect(first.metadata!["queue"]).toEqual({ waits: ["one"] });
    expectAsWhole(parts, recordWith({ ...first.metadata, queue }));
  });

  it("masks every part again once another value is known", () => {
    const parts = new RecordParts();
    const memo = createRedactionMemo();
    const said = "this is learned-later-42 now";
    const first = parts.textOf(
      recordWith({ transcript: [{ role: "user", content: said }] }),
      values,
      memo,
    )!;
    expect(first.bytes.toString()).toContain("learned-later-42");
    first.done();
    const next = parts.textOf(first.record, [...values, "learned-later-42"], memo)!;
    expect(next.bytes.toString()).not.toContain("learned-later-42");
  });

  it("leaves a record with a private key to the whole text, and is right again after it", () => {
    const parts = new RecordParts();
    const key = `-----BEGIN PRIVATE KEY-----\n${"QUJDREVGRw".repeat(6)}\n-----END PRIVATE KEY-----`;
    const first = expectAsWhole(parts, recordWith({ transcript: [row(0)] }));
    const withKey = {
      ...first,
      metadata: { ...first.metadata, transcript: [row(0), { role: "user", content: key }] },
    };
    expect(
      parts.textOf(withKey as DurableRunRecord, values, createRedactionMemo()),
    ).toBeUndefined();
    expectAsWhole(parts, whole(withKey as DurableRunRecord).read);
  });
});

describe("the texts of the saved messages", () => {
  it("are the JSON of each, also of what is no object", () => {
    const rows = [row(0), "word", null, 4, [row(1)]] as JsonValue[];
    expect(rowTexts(rows)).toEqual(rows.map((one) => JSON.stringify(one)));
    expect(rowTexts(rows)).toEqual(rows.map((one) => JSON.stringify(one)));
  });
});

describe("a store that keeps the record between two saves", () => {
  let directory: string;
  let storePath: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "omega-kept-record-"));
    storePath = path.join(directory, "chat-sessions.json");
    reads.records = 0;
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const open = () => new ChatSessionStoreV2(storePath, { notify: () => {} });
  const fileOf = (id: string) =>
    path.join(chatSessionStoreV2Root(storePath), "records", chatSessionRecordFileName(id));
  const start = (store: ChatSessionStoreV2) =>
    store.create({
      agent,
      input: { input: "", sessionId: "long", workspaceId: "p" },
      metadata: { chatSessionId: "long", transcript: [row(0)] },
    });

  it("reads the chat only when somebody else wrote it", async () => {
    const [mine, other] = [open(), open()];
    const { id } = await start(mine);
    reads.records = 0;
    for (let turn = 1; turn < 6; turn += 1) {
      await mine.update(id, { metadata: { turn } });
      expect((await mine.get(id))?.metadata?.["turn"]).toBe(turn);
    }
    expect(reads.records).toBe(0);
    await other.update(id, { metadata: { other: "came in" } });
    const after = await mine.update(id, { metadata: { turn: 6 } });
    expect(after.metadata).toMatchObject({ other: "came in", turn: 6 });
    expect(JSON.parse(await readFile(fileOf(id), "utf8"))).toEqual(await open().get(id));
  });

  it("sees a file that was changed in place, with its old size and its old time", async () => {
    const store = open();
    const { id } = await start(store);
    await store.update(id, { metadata: { word: "before" } });
    const { atime, mtime, size } = await stat(fileOf(id));
    const text = await readFile(fileOf(id), "utf8");
    await writeFile(fileOf(id), text.replace("before", "behind"));
    await utimes(fileOf(id), atime, mtime);
    expect((await stat(fileOf(id))).size).toBe(size);
    expect((await store.get(id))?.metadata?.["word"]).toBe("behind");
    expect(await store.holdsMetadata(id, { word: "before" })).toBe(false);
  });

  it("gives everybody a record of their own", async () => {
    const store = open();
    const { id } = await start(store);
    const one = (await store.get(id))!;
    (one.metadata as Record<string, unknown>)["added"] = 1;
    (one as { status: string }).status = "failed";
    expect((await store.get(id))?.metadata).not.toHaveProperty("added");
    expect((await store.get(id))?.status).not.toBe("failed");
  });

  it("knows nothing of a chat whose file is gone", async () => {
    const store = open();
    const { id } = await start(store);
    await rm(fileOf(id));
    expect(await store.get(id)).toBeUndefined();
    expect(await store.holdsMetadata(id, {})).toBe(false);
  });
});
