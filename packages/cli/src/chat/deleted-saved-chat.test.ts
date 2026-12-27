/** A saved chat that is not the open one is deleted as whole as the open one, and no other chat loses a word by it. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Message } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { thisProcess } from "./lane-checkout-marks.js";
import { deleteLine } from "./resume-line.js";
import {
  CHAT_SESSION_METADATA_KEY,
  CHAT_TRANSCRIPT_METADATA_KEY,
  listChatSessionSummaries,
  persistBackgroundTaskRecords,
} from "./session-controls.js";
import {
  createSessionLifecycleSlashCommands,
  type SessionLifecycleSlashCommandInput,
} from "./session-lifecycle-surface.js";
import { ChatSessionStoreV2 } from "./session-store-v2.js";
import { orderResumableSessions } from "./session-switch.js";
import type { TaskAtWork } from "./tasks-with-messages.js";

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-saved-chat-gone-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const said = (text: string): Message[] => [
  { role: "user", content: text },
  { role: "assistant", content: `About ${text}: yes.` },
];

async function chats(more: Partial<SessionLifecycleSlashCommandInput> = {}) {
  const store = new ChatSessionStoreV2(path.join(root, "chat-sessions.json"), {
    notify: () => undefined,
  });
  const create = (id: string, history: readonly Message[], metadata = {}) =>
    store.create({
      agent: { id: "a", name: "a", instructions: "" } as never,
      input: { input: "", sessionId: id, workspaceId: "shop" },
      metadata: {
        [CHAT_SESSION_METADATA_KEY]: id,
        [CHAT_TRANSCRIPT_METADATA_KEY]: history as never,
        projectId: "shop",
        ...metadata,
      },
    });
  const history = said("the open quokka");
  const open = await create("chat-open", history);
  const old = await create("chat-old", said("an old walrus"), {
    sessionTitle: "Walrus plans",
    tuiTurnQueue: { items: [{ text: "ask the walrus again" }] },
    pinnedContexts: [{ text: "the walrus is grey" }],
    backgroundTasks: [],
  });
  const kept = await create("chat-kept", said("a kept needle"));
  const printed: string[] = [];
  const commands = createSessionLifecycleSlashCommands<object>({
    io: { stdout: { write: (text: string) => printed.push(text) > 0 }, env: { HOME: root } },
    json: false,
    sessionStore: store,
    sessionId: "chat-open",
    sessionRecordId: open.id,
    projectId: "shop",
    workspaceRoot: root,
    history,
    afterArchive: async () => undefined,
    afterDelete: async () => undefined,
    afterResume: async () => undefined,
    ...more,
  } as unknown as SessionLifecycleSlashCommandInput);
  const run = async (line: string): Promise<string> => {
    const from = printed.length;
    await commands.find(({ match }) => match?.(line) === true)!.run(line, {});
    return printed.slice(from).join("");
  };
  const messagesOf = async (id: string): Promise<number | undefined> => {
    const record = await store.get(id);
    const rows = record?.metadata?.[CHAT_TRANSCRIPT_METADATA_KEY];
    return Array.isArray(rows) ? rows.length : undefined;
  };
  const listed = async (current = "chat-open"): Promise<string[]> =>
    orderResumableSessions(await listChatSessionSummaries(store, "shop", current)).map(
      ({ id }) => id,
    );
  /** The files of the store that hold the word. */
  const holding = (word: string): string[] =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile())
      .map((file) => path.join(file.parentPath, file.name))
      .filter((file) => readFileSync(file, "utf8").includes(word));
  /** A task with the messages of `chat-old`, of a window that was opened with `chat-kept`. */
  const taskOfWindow = (pid: number) =>
    thisProcess().then((window) =>
      persistBackgroundTaskRecords(store, kept.id, [
        {
          id: "bg-1",
          target: "researcher",
          task: "count the walruses",
          status: "running",
          startedAt: new Date().toISOString(),
          carriedTurns: 1,
          chat: "chat-old",
          window: { ...window, pid },
        },
      ]),
    );
  return { store, open, old, kept, history, run, messagesOf, listed, holding, taskOfWindow };
}

describe("/delete <chat> confirm", () => {
  it("takes the chat out of the list and every word of it out of the store, and leaves the others", async () => {
    const { open, history, run, messagesOf, listed, holding } = await chats();
    expect(holding("walrus")).not.toEqual([]);
    const words = await run("/delete chat-old confirm");
    expect(words).toContain('Deleted "Walrus plans", 1 message. Files it made stay.');
    expect(await listed()).toEqual(["chat-kept", "chat-open"]);
    expect(holding("walrus")).toEqual([]);
    expect(await messagesOf(open.id)).toBe(2);
    expect(history).toHaveLength(2);
    expect(holding("needle")).not.toEqual([]);
  });

  it("a chat that was open in this window before goes, and the one that is open now stays", async () => {
    const { open, old, run, messagesOf, listed, holding } = await chats();
    await run("/resume chat-old");
    // From here on the record of the first chat leads to the open one, for every write that does not say otherwise.
    expect(await run("/delete chat-open confirm")).toContain(
      'Deleted "the open quokka", 1 message.',
    );
    expect(await messagesOf(old.id)).toBe(2);
    expect(await messagesOf(open.id)).toBe(0);
    expect(holding("quokka")).toEqual([]);
    expect(await listed("chat-old")).toEqual(["chat-kept", "chat-old"]);
  });

  it("forgets with it what memory, the past turns, the kept answers and this window hold of that chat", async () => {
    const [markTurnsDeleted, removeAnswers, savedChatIsGone, isDeleted, afterDelete] = [
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(async () => undefined),
    ];
    const forget = vi.fn(async () => ({
      erased: 3,
      going: 0,
      left: 0,
      copies: [],
      asked: 1,
      others: 0,
    }));
    const { old, run } = await chats({
      markTurnsDeleted,
      removeAnswers,
      savedChatIsGone,
      afterDelete,
      chatMemory: { isDeleted, forget },
    });
    const words = await run("/delete chat-old confirm");
    expect(words).toContain("What Omega remembered of it is gone too.");
    expect(words).toContain(
      "1 thing you asked Omega to remember is still there; /memory shows it.",
    );
    expect(markTurnsDeleted.mock.calls).toEqual([["chat-old"]]);
    expect(removeAnswers.mock.calls).toEqual([[old.id]]);
    expect(isDeleted.mock.calls).toEqual([["chat-old"]]);
    expect(forget).toHaveBeenCalledWith("chat-old", expect.any(String), false);
    expect(savedChatIsGone).toHaveBeenCalledWith("chat-old", expect.any(String));
    expect(afterDelete).not.toHaveBeenCalled(); // that is for the open chat
  });

  it("stays while a background task works with its messages, and says which", async () => {
    const task = {
      id: "bg-1",
      task: "count the walruses",
      status: "running",
      carriedTurns: 1,
      chat: "chat-old",
    } as TaskAtWork;
    const { old, run, messagesOf, listed } = await chats({
      tasksWithMessagesOf: async (id) => (id === "chat-old" ? [task] : []),
    });
    const words = await run("/delete chat-old confirm");
    expect(words).toContain(
      'Not deleted: "Walrus plans". 1 background task still works with its messages.',
    );
    expect(words).toContain('"count the walruses"');
    expect(await messagesOf(old.id)).toBe(2);
    expect(await listed()).toContain("chat-old");
    expect(JSON.parse(await run("/delete chat-old confirm --json"))).toMatchObject({
      delete: { ok: false, transcriptCleared: false, backgroundTasksAtWork: ["bg-1"] },
    });
  });

  it("stays while another window works with its messages, also one that was opened with another chat", async () => {
    const { old, run, messagesOf, taskOfWindow } = await chats();
    await taskOfWindow(process.pid);
    const words = await run("/delete chat-old confirm");
    expect(words).toContain("1 background task still works with its messages in another window.");
    expect(words).toContain("stop it there with /tasks. Then delete the chat.");
    expect(await messagesOf(old.id)).toBe(2);
    const { pid } = spawnSync(process.execPath, ["-e", "0"]);
    await taskOfWindow(pid); // that window was killed, and its task with it
    expect(await run("/delete chat-old confirm")).toContain("Deleted");
    expect(await messagesOf(old.id)).toBe(0);
  });

  it("the chat that a window was opened with goes, and the task that it runs for another chat still holds that one", async () => {
    const { old, run, messagesOf, taskOfWindow } = await chats();
    await taskOfWindow(process.pid);
    expect(await run("/delete chat-kept confirm")).toContain('Deleted "a kept needle"');
    expect(await run("/delete chat-old confirm")).toContain(
      "1 background task still works with its messages in another window.",
    );
    expect(await messagesOf(old.id)).toBe(2);
  });

  it("takes its finished tasks out of the records of other chats, whichever goes first, and leaves theirs", async () => {
    for (const order of [
      ["chat-kept", "chat-old"],
      ["chat-old", "chat-kept"],
    ]) {
      const { store, run, kept, holding } = await chats();
      const task = {
        task: "count the ZEBRAS",
        expert: "Researcher",
        status: "done",
        carriedTurns: 1,
        startedAt: "2026-12-26T10:00:00.000Z",
      };
      await persistBackgroundTaskRecords(store, kept.id, [
        { ...task, id: "bg-1", chat: "chat-old" },
        { ...task, id: "bg-2", chat: "chat-open", task: "count the QUAGGAS" },
      ] as never);
      for (const chat of order) expect(await run(`/delete ${chat} confirm`)).toContain("Deleted");
      expect(holding("ZEBRAS")).toEqual([]);
      expect(holding("QUAGGAS")).not.toEqual([]); // of a chat that is still there
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("without the word confirm, or for a chat that is not there, nothing goes", async () => {
    const { old, open, run, messagesOf } = await chats();
    for (const line of ["/delete chat-old", "/delete chat-old yes", "/delete"]) {
      await run(line);
      expect(await messagesOf(old.id)).toBe(2);
      expect(await messagesOf(open.id)).toBe(2);
    }
    expect(await run("/delete chat-gone confirm")).toContain(
      'There is no saved chat "chat-gone" in this folder.',
    );
    expect(JSON.parse(await run("/delete chat-gone confirm --json"))).toEqual({
      delete: {
        ok: false,
        transcriptCleared: false,
        reason: "not_found",
        removedMessages: 0,
        sessionId: "chat-gone",
        memoryPreserved: true,
      },
    });
    expect(JSON.parse(await run("/delete chat-old confirm --json"))).toMatchObject({
      delete: { ok: true, transcriptCleared: true, removedMessages: 2, sessionId: "chat-old" },
    });
  });

  it("a name with blanks stands in quotation marks", () => {
    expect(deleteLine("chat-1")).toBe("/delete chat-1 confirm");
    expect(deleteLine("one two")).toBe('/delete "one two" confirm');
    expect(deleteLine("7")).toBe('/delete "7" confirm');
  });
});
