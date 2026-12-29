import { InMemoryMemoryStore, listActionEpisodes } from "@omega/core";
import { describe, expect, it } from "vitest";
import { recordClosedLoopActionEpisode } from "./living-memory-hook.js";

const WORDS = "the shop in the old town sells bread and cheese to people who come by boat ".repeat(
  12,
);
const KEY = `npm_${"aB3dE5gH7jK9mN2pQ4rS6tU8vW1xY3zA5bC7"}`;

describe("the note of a turn", () => {
  it("keeps no piece of a key where the message or the answer is cut", async () => {
    for (const [max, field] of [
      [400, "task"],
      [600, "summary"],
    ] as const)
      for (let before = max - 44; before < max; before += 1) {
        const text = `${WORDS.slice(0, before).trimEnd()} ${KEY} and more ${WORDS}`;
        const memory = new InMemoryMemoryStore();
        const tenant = {
          scope: "workspace" as const,
          workspaceId: "shop",
          agentId: "omega-chat",
          strict: false,
        };
        const done = await recordClosedLoopActionEpisode({
          enabled: true,
          memory,
          tenant,
          task: field === "task" ? text : "tell me about the shop",
          summary: field === "summary" ? text : "Done.",
          agentId: "omega-chat",
          outcome: "success",
          toolResults: [{ id: "1", name: "shell", ok: true, content: "ok" }] as never,
        });
        expect(done.recorded).toBe(true);
        const kept = JSON.stringify(await listActionEpisodes(memory, tenant));
        expect(kept).toContain(WORDS.slice(0, 60));
        for (let at = 4; at + 6 <= KEY.length; at += 1)
          expect(kept).not.toContain(KEY.slice(at, at + 6));
      }
  });
});
