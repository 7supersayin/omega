import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createFileBrain } from "./brain-store.js";

it("of ten answers to one goal that are saved one after the other, the last one is remembered", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "omega-save-order-"));
  const brain = createFileBrain(path.join(folder, ".omega", "brain"), false);
  try {
    for (let round = 0; round < 20; round += 1) {
      const goal = `example goal ${round}`;
      const save = (artifact: string) =>
        brain.contribute({
          goal,
          artifact,
          executionVerified: true,
          provenance: { source: "assistant-remember-tool" },
        });
      const saved = await Promise.all(Array.from({ length: 10 }, (_, n) => save(`answer ${n}`)));
      expect(saved.every(({ written }) => written)).toBe(true);
      const { verifiedSolutions } = await brain.recall({ text: goal });
      expect(verifiedSolutions, `round ${round}`).toEqual([{ goal, artifact: "answer 9" }]);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
});
