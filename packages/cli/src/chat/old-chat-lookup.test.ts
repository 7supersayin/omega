import { mkdir, mkdtemp, readFile, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSpec, DurableRunRecord, DurableRunStore } from "@omega/core";
import {
  findChatSessionRecord,
  listChatSessionSummaries,
  peekChatSession,
  peekChatSessions,
  recordsOfChatSession,
} from "./session-controls.js";
import {
  cleanSessionSaveFixtures,
  openWindow,
  savedTranscripts,
  ScriptedModel,
  sessionWorkspace,
} from "./session-save-fixture.test-helper.js";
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
  vi.restoreAllMocks();
  await cleanSessionSaveFixtures();
  await rm(folder, { recursive: true, force: true });
});

const save = (id: string, words: string, projectId = "shop"): Promise<DurableRunRecord> =>
  store.create({
    agent,
    input: { input: "", sessionId: id, workspaceId: projectId },
    metadata: { chatSessionId: id, projectId, transcript: [{ role: "user", content: words }] },
  });
/** The record files that are read from now on. */
function filesRead(of: ChatSessionStoreV2 = store): () => string[] {
  const read = vi.spyOn(
    of as unknown as { readRecordFile(file: string): Promise<unknown> },
    "readRecordFile",
  );
  return () => read.mock.calls.map(([file]) => file);
}

describe("an old chat among many", () => {
  it("is found without reading the others", async () => {
    for (let at = 0; at < 20; at += 1) await save(`other-${at}`, "something else");
    const wanted = await save("wanted", "the old one");
    const read = filesRead();
    const found = await recordsOfChatSession(store, "wanted");
    expect(found.map(({ id }) => id)).toEqual([wanted.id]);
    expect(read()).toEqual([chatSessionRecordFileName(wanted.id)]);
  });

  it("is the same record as in the whole list, also when a chat has two", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const [at, projectId] of [
      [3, "shop"],
      [1, "shop"],
      [2, "shop"],
      [5, "elsewhere"],
    ] as const) {
      vi.setSystemTime(Date.UTC(2026, 0, at));
      await save("twice", `written on day ${at}`, projectId);
    }
    vi.useRealTimers();
    const some = await recordsOfChatSession(store, "twice");
    const all = await store.list();
    expect(some).toEqual(all);
    for (const project of ["shop", "elsewhere", undefined])
      expect(findChatSessionRecord(some, "twice", project)).toEqual(
        findChatSessionRecord(all, "twice", project),
      );
  });

  it("is found when the index does not know it, or cannot be read", async () => {
    await save("known", "in the index");
    const index = path.join(chatSessionStoreV2Root(storePath), "index.json");
    const before = await readFile(index, "utf8");
    const late = await save("late", "written behind the index");
    for (const damaged of [before, "{ half"]) {
      await writeFile(index, damaged);
      expect((await store.recordsOfSession("late")).map(({ id }) => id)).toEqual([late.id]);
    }
  });

  it("comes from the whole list where a store cannot look one up", async () => {
    const wanted = await save("wanted", "the old one");
    const plain = { list: () => store.list() } as unknown as DurableRunStore;
    expect(findChatSessionRecord(await recordsOfChatSession(plain, "wanted"), "wanted")?.id).toBe(
      wanted.id,
    );
  });

  it("is what a look without opening the store gives", async () => {
    await save("other", "something else");
    await save("wanted", "the old one");
    vi.stubEnv("OMEGA_HOME", folder);
    const ofAll = async (): Promise<unknown> =>
      (await peekChatSessions([], folder)).filter(
        (record) => record.metadata?.["chatSessionId"] === "wanted",
      );
    expect(await peekChatSession(folder, "wanted")).toEqual(await ofAll());
    await unlink(path.join(chatSessionStoreV2Root(storePath), "index.json"));
    expect(
      (await peekChatSession(folder, "wanted")).filter(
        (record) => record.metadata?.["chatSessionId"] === "wanted",
      ),
    ).toEqual(await ofAll());
    vi.unstubAllEnvs();
  });

  it("opens in the full screen without a list of every record", async () => {
    const workspace = sessionWorkspace();
    const model = new ScriptedModel(() => "an answer");
    const { controller, ask } = await openWindow(workspace, model);
    await ask("the question of the old chat");
    const id = controller.currentSessionId!()!;
    await vi.waitFor(
      () => {
        expect(savedTranscripts(workspace)[0]?.rows).toHaveLength(2);
      },
      { timeout: 20_000 },
    ); // it is saved behind the answer
    const list = vi.spyOn(ChatSessionStoreV2.prototype, "list");
    const shown = await controller.loadSessionTranscript!(id);
    expect(shown.map(({ text }) => text)).toContain("the question of the old chat");
    expect(list).not.toHaveBeenCalled();
  }, 60_000);

  it("stands in the list with the time of its last step", async () => {
    await save("plain", "no steps");
    const { updatedAt } = await save("cut", "a turn that ran last");
    const steps = store.toolOutputFolder("cut");
    await mkdir(steps, { recursive: true });
    const file = path.join(steps, "steps-1-0a1b2c3d.jsonl");
    await writeFile(file, "");
    const later = new Date(Math.ceil(Date.parse(updatedAt) / 1_000) * 1_000 + 60_000); // a file system can keep whole seconds only
    await utimes(file, later, later);
    const rows = await listChatSessionSummaries(store, "shop", "");
    expect(rows.find(({ id }) => id === "cut")?.updatedAt).toBe(later.toISOString());
    expect(rows.find(({ id }) => id === "plain")?.updatedAt).not.toBe(later.toISOString());
  });
});
