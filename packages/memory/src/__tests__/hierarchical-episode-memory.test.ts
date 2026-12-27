import { describe, expect, it } from "vitest";
import { HierarchicalEpisodeMemory } from "../hierarchical-episode-memory.js";

describe("HierarchicalEpisodeMemory", () => {
  it("distills multi-step trajectories into compact state nodes and operational learnings", async () => {
    const mem = new HierarchicalEpisodeMemory();
    const res = await mem.ingestEpisode("session-1", [
      { step: 1, entity: "cache-service", action: "restart_cache", observation: "timeout error", outcome: "failure", stateDelta: { status: "down" } },
      { step: 2, entity: "cache-service", action: "flush_and_start", observation: "cache healthy", outcome: "success", stateDelta: { status: "up", port: 6379 } },
      { step: 3, entity: "worker-pool", action: "scale_workers", observation: "scaled to 4", outcome: "success", stateDelta: { workers: 4 } },
    ]);

    expect(res.stateNodes).toHaveLength(2);
    expect(res.learnings).toHaveLength(1);
    expect(res.compressionRatio).toBeGreaterThan(1);

    const ctx = mem.retrieveCompactContext({ query: "cache-service recovery", maxChars: 600, topK: 5 });
    expect(ctx.charCount).toBeLessThanOrEqual(600);
    expect(ctx.stateNodes.length).toBeGreaterThan(0);
    expect(ctx.learnings.length).toBe(1);
  });
});
