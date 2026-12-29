import { describe, expect, it } from "vitest";
import type { TeamHelper } from "./team-rows.js";
import { createAgentGroupsIndex, indexAgentGroups } from "./agent-groups-index.js";

function helper(
  index: number,
  state: "working" | "waiting" | "done" | "failed" = "working",
): TeamHelper {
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
    ...(state === "done"
      ? { end: "done" as const }
      : state === "failed"
        ? { end: "failed" as const }
        : {}),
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
    const rows = Array.from({ length: size }, (_, index) =>
      helper(
        index,
        index % 7 === 0
          ? "done"
          : index % 5 === 0
            ? "failed"
            : index % 3 === 0
              ? "waiting"
              : "working",
      ),
    );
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
    expect(index.retainSelectionKey(rows[Math.floor(size / 2)]!.id)).toBe(
      rows[Math.floor(size / 2)]!.id,
    );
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

  it("isolates shared indexAgentGroups cache across distinct teams with the same version", () => {
    const teamGroupA = { id: "team-a", runId: "run-a", nodeId: "node-a", parent: undefined };
    const teamGroupB = { id: "team-b", runId: "run-b", nodeId: "node-b", parent: undefined };
    const teamA = [
      { ...helper(0), id: "a-0", team: teamGroupA } as unknown as TeamHelper,
      { ...helper(1), id: "a-1", team: teamGroupA } as unknown as TeamHelper,
    ];
    const teamB = [{ ...helper(2), id: "b-0", team: teamGroupB } as unknown as TeamHelper];

    const firstA = indexAgentGroups(1, teamA);
    const firstB = indexAgentGroups(1, teamB);
    expect(firstA.all.map((h) => h.id)).toEqual(["a-0", "a-1"]);
    expect(firstB.all.map((h) => h.id)).toEqual(["b-0"]);
    // Same team with same version (even in a fresh array copy) hits its own team cache.
    expect(indexAgentGroups(1, [...teamA])).toBe(firstA);
    expect(indexAgentGroups(1, [...teamB])).toBe(firstB);

    // Separate plain arrays with non-object team fixtures and identical version never collide either.
    const plainA = [helper(10), helper(11)];
    const plainB = [helper(20)];
    const indexPlainA = indexAgentGroups(7, plainA);
    const indexPlainB = indexAgentGroups(7, plainB);
    expect(indexPlainA.all.map((h) => h.id)).toEqual(["helper-10", "helper-11"]);
    expect(indexPlainB.all.map((h) => h.id)).toEqual(["helper-20"]);
    expect(indexAgentGroups(7, plainA)).toBe(indexPlainA);
  });

  it("preserves replacement key by memberId and row index when an agent is replaced", () => {
    const cache = createAgentGroupsIndex();
    const initial = [helper(0), helper(1), helper(2), helper(3)];
    cache.get(1, initial);

    // Replace helper-2 with a new row id carrying the same memberId (even when reordered).
    const replacedSameMember = [
      initial[0]!,
      initial[1]!,
      initial[3]!,
      { ...helper(2), id: "helper-2-retry", memberId: "member-2" } as unknown as TeamHelper,
    ];
    const second = cache.get(2, replacedSameMember);
    expect(second.retainSelectionKey("helper-2")).toBe("helper-2-retry");

    // Replace index 1 (helper-1) with a fresh agent that has both a new id and a new memberId.
    const replacedSameSlot = [
      replacedSameMember[0]!,
      { ...helper(99), id: "helper-99", memberId: "member-99" } as unknown as TeamHelper,
      replacedSameMember[2]!,
      replacedSameMember[3]!,
    ];
    const third = cache.get(3, replacedSameSlot);
    expect(third.retainSelectionKey("helper-1")).toBe("helper-99");

    // Removing the last selected row clamps to the new last row index rather than jumping to row 0.
    const shrunk = [replacedSameSlot[0]!, replacedSameSlot[1]!, replacedSameSlot[2]!];
    const fourth = cache.get(4, shrunk);
    expect(fourth.retainSelectionKey("helper-2-retry")).toBe("helper-3");
  });
});
