/** Whose words a chat reads from memory, with everything that stands before the store in a chat, put together as live-controller.ts does it. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProvenanceStampingMemoryStore, type MemoryStore } from "@omega/core";
import { createChatMemoryStore } from "./chat-memory-policy.js";
import { withChatUserMemory } from "./chat-user-memory.js";
import { withoutDeletedChats } from "./deleted-chat-memory.js";
import { withOwnWordsOnly } from "./own-words-memory.js";
import { withRankedRecall } from "./ranked-recall.js";

const FIND_LIVE = Symbol.for("omega.memory.findLive");
type Stored = Parameters<MemoryStore["put"]>[0];

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "omega-whose-words-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const open = (): MemoryStore =>
  createChatMemoryStore(path.join(folder, "memory.json"), {}, false, false);
/** The memory of a chat of `user`; `hadUsers`: somebody has used this project with a user name. */
const memoryOf = (user: string | undefined, hadUsers: boolean): MemoryStore =>
  withRankedRecall(
    withoutDeletedChats(
      withOwnWordsOnly(
        withChatUserMemory(
          createProvenanceStampingMemoryStore(open(), {
            source: "conversation",
            writerAgentId: "chat",
          }),
          user,
          undefined,
          () => hadUsers,
        ),
      ),
    ),
  );
const keep = (record: object): Promise<{ readonly id: string }> =>
  open().put({
    tags: [],
    importance: 0.5,
    agentId: "chat",
    workspaceId: "p",
    projectId: "p",
    scope: "workspace",
    ...record,
  } as unknown as Stored);
/** A line that a chat kept by itself, in an earlier release that did not save whose it is. */
const keptIn = (sourceRunId: string) => ({ learned: true, via: "lead-in", sourceRunId });

/** The names of the records that come out, by every way in which a chat asks its memory for more than one record. */
async function seenBy(memory: MemoryStore): Promise<string[]> {
  const search = (text: string, limit: number, ownerId?: string) =>
    memory.search({
      text,
      limit,
      scopes: ["user", "workspace"],
      workspaceId: "p",
      projectId: "p",
      agentId: "chat",
      ...(ownerId === undefined ? {} : { ownerId }),
    } as Parameters<MemoryStore["search"]>[0]);
  const answers: unknown[] = [
    await memory.list(),
    await memory.list("user"),
    await memory.list("workspace"),
  ];
  for (const text of ["zebra", "zebra tea at noon", "zebra shoes size 44", "zebra pills at eight"])
    for (const owner of [undefined, "alice", "bob"])
      for (const limit of [1, 50]) answers.push(await search(text, limit, owner));
  const findLive = (memory as unknown as Record<symbol, unknown>)[FIND_LIVE];
  expect(typeof findLive).toBe("function");
  answers.push(await (findLive as (keep: () => boolean) => unknown).call(memory, () => true));
  return [...new Set(JSON.stringify(answers).match(/\b[A-Z]+-[A-Z-]+\b/gu) ?? [])].sort();
}

const OF_THE_PROJECT = ["PROJECT-FACT", "PROJECT-LINE", "PROJECT-TURN"];

describe("a project that people use with their names", () => {
  beforeEach(async () => {
    await keep({
      scope: "user",
      ownerId: "alice",
      kind: "episodic",
      content: "ALICE-TURN remember zebra tea at noon",
      metadata: { runId: "run-a" },
    });
    await keep({
      kind: "episodic",
      content: "PROJECT-TURN remember zebra lamps",
      metadata: { runId: "run-n" },
    });
    const hers = await keep({
      kind: "procedural",
      content: "ALICE-LINE zebra tea at noon",
      metadata: keptIn("run-a"),
    });
    const ours = await keep({
      kind: "procedural",
      content: "PROJECT-LINE zebra lamps are green",
      metadata: keptIn("run-n"),
    });
    await keep({
      kind: "procedural",
      content: "GONE-LINE zebra pills at eight",
      metadata: keptIn("run-gone"),
    });
    await keep({
      kind: "semantic",
      content: "ALICE-DREAM zebra tea habits",
      metadata: { consolidatedFrom: [hers.id, ours.id] },
    });
    await keep({
      kind: "semantic",
      content: "GONE-DREAM zebra summary",
      metadata: { consolidatedFrom: ["not-there"] },
    });
    await keep({
      scope: "user",
      ownerId: "bob",
      kind: "semantic",
      content: "BOB-FACT zebra shoes size 44",
    });
    await keep({ kind: "semantic", content: "PROJECT-FACT zebra build uses node 22" });
  });

  it.each([
    ["alice", "alice", ["ALICE-DREAM", "ALICE-LINE", "ALICE-TURN", ...OF_THE_PROJECT]],
    ["bob", "bob", ["BOB-FACT", ...OF_THE_PROJECT]],
    ["nobody", undefined, OF_THE_PROJECT],
    ["an empty name", "", OF_THE_PROJECT],
  ])("a chat of %s reads its own words and the project's", async (_name, user, words) => {
    for (const hadUsers of [false, true])
      expect(await seenBy(memoryOf(user, hadUsers))).toEqual(words);
  });
});

describe("a project whose memory names nobody", () => {
  beforeEach(() =>
    keep({
      kind: "procedural",
      content: "GONE-LINE zebra pills at eight",
      metadata: keptIn("run-gone"),
    }),
  );

  it.each([undefined, "bob"])(
    "a line whose turn is gone is the project's only when nobody ever gave a name, chat of %s",
    async (user) => {
      expect(await seenBy(memoryOf(user, false))).toEqual(["GONE-LINE"]);
      expect(await seenBy(memoryOf(user, true))).toEqual([]);
    },
  );
});
