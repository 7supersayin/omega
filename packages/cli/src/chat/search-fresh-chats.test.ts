import { mkdtemp, readdir, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentSpec, DurableRunRecord } from "@omega/core";
import {
  ChatSessionStoreV2,
  chatSessionRecordFileName,
  chatSessionStoreV2Root,
} from "./session-store-v2.js";

const agent: AgentSpec = {
  id: "omega-chat",
  name: "Omega",
  instructions: "chat",
  model: "fixture",
};
let folder: string;
let storePath: string;
let store: ChatSessionStoreV2;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "omega-old-chat-"));
  storePath = path.join(folder, ".omega", "chat-sessions.json");
  store = new ChatSessionStoreV2(storePath, { notify: () => undefined });
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const save = (id: string, words: string, projectId = "shop"): Promise<DurableRunRecord> =>
  store.create({
    agent,
    input: { input: "", sessionId: id, workspaceId: projectId },
    metadata: { chatSessionId: id, projectId, transcript: [{ role: "user", content: words }] },
  });
const searchIndex = (): Promise<string> =>
  readFile(path.join(chatSessionStoreV2Root(storePath), "search-index.json"), "utf8");

describe("a search after other chats were written", () => {
  it("looks through these chats themselves and leaves the search index as it is", async () => {
    await save("old", "the parser is slow");
    expect((await store.searchCandidates("parser")).records).toHaveLength(1);
    const before = await searchIndex();
    const fresh = await save("fresh", "the parser again");
    await save("aside", "nothing of it");
    const found = await store.searchCandidates("parser");
    expect(found).toMatchObject({ indexed: true, sessionsSearched: 3 });
    expect(found.records.map(({ metadata }) => metadata?.["chatSessionId"])).toEqual([
      "old",
      "fresh",
    ]);
    await store.update(fresh.id, {
      metadata: { transcript: [{ role: "user", content: "about something new" }] },
    });
    expect((await store.searchCandidates("parser")).records).toHaveLength(1);
    expect((await store.searchCandidates("something new")).records.map(({ id }) => id)).toEqual([
      fresh.id,
    ]);
    expect(await searchIndex()).toBe(before);
  });

  it("makes the index anew when many were written, and when it still holds a chat that is gone", async () => {
    await save("old", "the parser is slow");
    await store.searchCandidates("parser");
    for (let at = 0; at < 41; at += 1) await save(`new-${at}`, "the parser again");
    expect((await store.searchCandidates("parser")).records).toHaveLength(42);
    expect(await searchIndex()).toContain("new-40");
    const gone = await save("gone", "zebra");
    await store.searchCandidates("zebra");
    await save("last", "words");
    const records = path.join(chatSessionStoreV2Root(storePath), "records");
    for (let at = 0; at < 41; at += 1) await save(`more-${at}`, "words");
    await store.searchCandidates("zebra");
    expect(await searchIndex()).toContain('"zeb"');
    expect(await readdir(records)).toContain(chatSessionRecordFileName(gone.id));
    await unlink(path.join(records, chatSessionRecordFileName(gone.id)));
    expect((await store.searchCandidates("zebra")).records).toEqual([]);
    expect(await searchIndex()).not.toContain('"zeb"');
  }, 60_000);
});
