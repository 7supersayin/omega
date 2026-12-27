import { describe, expect, it } from "vitest";
import type { TeamHelper } from "./team-rows.js";
import { createAgentGroupsIndex } from "./agent-groups-index.js";

function helper(index: number, state: "working" | "waiting" | "done" | "failed" = "working"): TeamHelper {
  return {
    id: `helper-${index}`,
    team: `team-${index}`,
    memberId: `member-${index}`,
    partId: `part-${index % 5}`,
    taskId: undefined,
    name: `Agent ${index}`,
    role: index % 2 === 0 ? "builder" : "reviewer",
    task: `Update src/folder-${index % 10}/file-${index}.ts`,
    may: undefined,
    handedAt: 0,
    begunAt: 0,
    heardAt: 0,
    ...(state === "done" ? { end: "done" as const } : state === "failed" ? { end: "failed" as const } : {}),
    queued: state === "waiting",
    lane: undefined,
    teams: [],
    steps: [],
    stepCount: 0,
    changed: new Set(),
    asking: new Map(),
    asked: new Map(),
    answered: new Map(),
  } as unknown as TeamHelper;
}

describe("agent groups index", () => {
  it("aggregates states, folders, parts and lowercase search text", () => {
    const rows = [helper(0), helper(1, "waiting"), helper(2, "done"), helper(3, "failed")];
    const index = createAgentGroupsIndex().get(1, rows);
    expect(index.numbers).toMatchObject({ all: 4, working: 1, waiting: 1, done: 1, failed: 1 });
    expect(index.buckets.working).toEqual([rows[0]]);
    expect(index.parts.get("part-0")?.numbers.all).toBe(1);
    expect(index.folders.get("src")?.numbers.all).toBe(4);
    expect(index.folders.get("src/folder-2")?.numbers.all).toBe(1);
    expect(index.search("BUILDER")).toEqual([rows[0], rows[2]]);
    expect(index.search("FILE-3.TS")).toEqual([rows[3]]);
  });

  it.each([50, 200, 1_000])("keeps rollups, admission and queries fast for %s agents", (size) => {
    const rows = Array.from({ length: size }, (_, index) => helper(index, index % 7 === 0 ? "done" : index % 5 === 0 ? "failed" : index % 3 === 0 ? "waiting" : "working"));
    const cache = createAgentGroupsIndex();
    const started = performance.now();
    const index = cache.get(size, rows);
    const elapsed = performance.now() - started;
    expect(index.numbers.all).toBe(size);
    expect(index.admission).toMatchObject({
      requested: size,
      active: index.numbers.working,
      queued: index.numbers.waiting,
      done: index.numbers.done,
      failed: index.numbers.failed,
    });
    expect(index.parts.get("part-0")?.numbers.all).toBeGreaterThan(0);
    expect(index.partGroups).toBe(index.parts);
    expect(index.query("FILE-1.TS")).toContain(rows[1]);
    expect(index.prefix("agent")).toHaveLength(size);
    expect(index.query("agent", "prefix")).toBe(index.prefix("agent"));
    expect(index.retainSelectionKey(rows[Math.floor(size / 2)]!.id)).toBe(rows[Math.floor(size / 2)]!.id);
    expect(elapsed).toBeLessThan(size === 1_000 ? 250 : 100);
  });

  it("retains a stable selection key when rows are reordered or recreated", () => {
    const rows = Array.from({ length: 50 }, (_, index) => helper(index));
    const cache = createAgentGroupsIndex();
    const first = cache.get(1, rows);
    const selected = rows[23]!.id;
    const reordered = [...rows].reverse();
    const second = cache.get(2, reordered);
    expect(second.retainSelectionKey(selected)).toBe(selected);
    const recreated = reordered.map((row) => ({ ...row }));
    const third = cache.get(3, recreated);
    expect(third.retainSelectionKey(selected)).toBe(selected);
    expect(third.retainSelectionKey("removed")).toBe(recreated[0]!.id);
    expect(first.selectionKeys).toContain(selected);
  });

  it("returns the same snapshot on a version hit and reuses unchanged helper records", () => {
    const rows = Array.from({ length: 1_000 }, (_, index) => helper(index));
    const cache = createAgentGroupsIndex();
    const first = cache.get(10, rows);
    const hitStarted = performance.now();
    const hit = cache.get(10, rows);
    const hitMs = performance.now() - hitStarted;
    expect(hit).toBe(first);
    expect(hitMs).toBeLessThan(1);

    // Warm the JIT and map allocation paths before recording the incremental rebuild.
    for (let sample = 0; sample < 5; sample += 1) cache.get(10.5 + sample, rows);
    rows[17]!.end = "done";
    const rebuildStarted = performance.now();
    const changed = cache.get(20, rows);
    const rebuildMs = performance.now() - rebuildStarted;
    console.log("agent-groups-index benchmark", { hitMs, rebuildMs });
    expect(changed).not.toBe(first);
    expect(changed.numbers.done).toBe(1);
    expect(changed.numbers.working).toBe(999);
    expect(rebuildMs).toBeLessThan(20);
  });
});
