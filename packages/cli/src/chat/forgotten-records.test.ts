/** `/forget undo` brings back what the agent's `forget` erased, as it does for the command. Made-up memories only. */
import { InMemoryMemoryStore } from "@omega/core";
import { expect, it } from "vitest";
import { createForgottenRecords } from "./forgotten-records.js";
import { createChatMemoryTools } from "./memory-tools.js";
import { createMemoryTransparencySlashCommand } from "./memory-transparency-surface.js";
import { forgetCardLines, forgetCardSummary } from "./status-tool-card-summary.js";

const PLACE = { workspaceId: "shop", agentId: "omega-chat" };
const BOAT = "The user's boat is called Swift.";
const DOOR = "The user's door is red.";
const LUNCH = "The user has lunch at noon.";

function chat(canUndo = true) {
  const memory = new InMemoryMemoryStore();
  const forgotten = createForgottenRecords();
  const tools = createChatMemoryTools({
    memory,
    ...PLACE,
    ...(canUndo ? { onForgotten: forgotten.keep } : {}),
  });
  const call = async (name: string, input: object, runId = "run-1"): Promise<unknown> =>
    await tools.find((tool) => tool.name === name)!.execute(input as never, { runId } as never);
  let shown = "";
  const command = createMemoryTransparencySlashCommand({
    memory,
    forgottenRecords: forgotten,
    ...{ projectId: PLACE.workspaceId, sessionId: "s", agentId: PLACE.agentId, json: false },
    io: { stdout: { write: (text: string) => ((shown += text), true) } } as never,
  });
  return {
    remember: async (...facts: string[]) => {
      for (const fact of facts) await call("remember", { fact });
    },
    forget: async (query: string, runId?: string) =>
      (await call("forget", { query }, runId)) as { ok: boolean; note: string; undo?: string },
    type: async (line: string) => {
      shown = "";
      await command.run(line, undefined as never);
      return shown;
    },
    stored: async () => (await memory.list()).map(({ content }) => content).sort(),
  };
}

it("brings back what the agent erased in one answer, and only once", async () => {
  const { remember, forget, type, stored } = chat();
  await remember(BOAT, DOOR, LUNCH);
  await forget(BOAT);
  const out = await forget(DOOR);
  expect(out).toMatchObject({ ok: true, undo: "/forget undo" });
  expect(out.note).toContain("/forget undo");
  expect(await stored()).toEqual([LUNCH]);
  expect(await type("/forget undo")).toContain("Restored 2 forgotten facts");
  expect(await stored()).toEqual([BOAT, DOOR, LUNCH].sort());
  expect(await type("/forget undo")).toContain("Nothing to undo");
  expect(await stored()).toHaveLength(3);
});

it("brings back the last forget only, whoever made it", async () => {
  const { remember, forget, type, stored } = chat();
  await remember(BOAT, DOOR, LUNCH);
  await forget(BOAT, "run-1");
  await forget(DOOR, "run-2");
  await type("/forget undo");
  expect(await stored()).toEqual([DOOR, LUNCH].sort());
  await forget(DOOR, "run-3");
  await type("/forget lunch --yes");
  await type("/forget undo");
  expect(await stored()).toEqual([LUNCH]);
});

it("the same request typed again is one undo, and each fact comes back once", async () => {
  const { remember, type, stored } = chat();
  await remember(BOAT, DOOR, LUNCH);
  await type("/forget the user's boat --yes");
  await remember(BOAT);
  await type("/forget The user's  boat --yes");
  expect(await type("/forget undo")).toContain("Restored 1 forgotten fact");
  expect(await stored()).toEqual([BOAT, DOOR, LUNCH].sort());
  expect(await type("/forget undo")).toContain("Nothing to undo");
});

it("keeps the last forget when a later one erased nothing", async () => {
  const { remember, forget, type, stored } = chat();
  await remember(BOAT, LUNCH);
  await forget(BOAT, "run-1");
  expect(await forget("lunch", "run-2")).toMatchObject({ ok: false });
  await type("/forget undo");
  expect(await stored()).toEqual([BOAT, LUNCH].sort());
});

it("says on the card and to the agent whether it can be undone", async () => {
  const open = chat();
  await open.remember(BOAT);
  const out = (await open.forget(BOAT)) as never;
  expect(forgetCardLines(out)).toEqual([
    `erased: “${BOAT}”`,
    "/forget undo brings this memory back, as long as this chat is open",
  ]);
  const single = chat(false);
  await single.remember(BOAT);
  const final = await single.forget(BOAT);
  expect(final.note).not.toContain("undo");
  expect(forgetCardSummary(final as never)).toBe(`erased for good: “${BOAT}”`);
});
