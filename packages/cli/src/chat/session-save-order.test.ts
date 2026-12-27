import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { ChatSessionStoreV2 } from "./session-store-v2.js";

it("the first two saves of a chat that was just opened keep their order", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "omega-save-order-"));
  const open = (round: number) =>
    new ChatSessionStoreV2(path.join(folder, `${round}`, ".omega", "chat-sessions.json"), {
      notify: () => undefined,
    });
  try {
    for (let round = 0; round < 20; round += 1) {
      const { id } = await open(round).create({
        agent: { id: "example", name: "Example", instructions: "", model: "example" },
        input: { input: "example" },
      });
      const store = open(round);
      const running = store.update(id, { status: "running" });
      await Promise.all([running, store.update(id, { status: "failed", error: "example" })]);
      expect((await open(round).get(id))?.status, `round ${round}`).toBe("failed");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
});
