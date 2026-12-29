import { expect, it } from "vitest";
import { MADE_UP_AT } from "./agent-groups.js";
import { drawJobPage, pressJobPage, type PageScreen } from "./job-page.js";
import { pagesOnBoards, screenOf, textOf } from "./job-page.test-helper.js";
import { pageAt, pageFor } from "./job-view.js";
import { layOutSide } from "./right-side.js";
import { TeamBoards } from "./team-boards.js";

it("rolls up three levels and opens a nested agent in a thousand-agent job", () => {
  const boards = new TeamBoards(() => ({ text: "Process all shards", at: MADE_UP_AT - 10000 }));
  boards.messageBegan();
  let sequence = 0;
  const tell = (
    nodeId: string,
    kind: "agent.society.expanded" | "agent.task.delegated",
    metadata: Record<string, string>,
  ) => {
    sequence++;
    boards.event({
      protocol: "omega-society-tree-event/v0",
      runId: "shards",
      nodeId,
      sequence,
      timestamp: new Date(MADE_UP_AT - 9000 + sequence).toISOString(),
      kind,
      metadata,
    } as Parameters<TeamBoards["event"]>[0]);
  };
  tell("root", "agent.society.expanded", { goal: "Process all shards" });
  for (let i = 0; i < 16; i++) {
    const parent = `batch-${i}`;
    tell(parent, "agent.society.expanded", { parentId: "root", goal: `Batch ${i}` });
    tell(parent, "agent.task.delegated", {
      memberId: parent,
      subtaskId: parent,
      objective: `Combine batch ${i}`,
    });
    const unit = `team-${i}`;
    tell(unit, "agent.society.expanded", { parentId: parent, goal: `Transform batch ${i}` });
    for (let j = 0; j < 64; j++) {
      const part = `file-${i}-${j}`;
      tell(unit, "agent.task.delegated", {
        memberId: part,
        subtaskId: part,
        objective: `Transform ${part}`,
      });
    }
  }
  const pages = pagesOnBoards(boards);
  const start = performance.now();
  const now = pages.now();
  const rollupMs = performance.now() - start;
  const job = now.jobs[0]!;
  const screen = screenOf(pages, pageFor(pageAt(job.open)));
  const frame = drawJobPage(screen);
  const side = layOutSide(now, { columns: 46, rows: 34 });
  const frameMs = performance.now() - start;
  expect(now.jobs).toHaveLength(1);
  expect(job.numbers).toMatchObject({ all: 1040, working: 1040 });
  expect(job.parts).toHaveLength(16);
  expect(job.parts?.every((part) => part.numbers.all === 65)).toBe(true);
  expect(frame.rows.map(textOf).join("\n")).toContain("Batch");
  expect(side.rows.length).toBeGreaterThan(0);
  const open = (page: PageScreen) => ({
    ...page,
    view: pressJobPage(page, "", { return: true }).view as PageScreen["view"],
  });
  const batch = open(screen);
  const leader = open(batch);
  expect(drawJobPage(leader).rows.map(textOf).join("\n")).toContain("Combine batch 0");
  const next = pressJobPage(batch, "", { downArrow: true });
  const leaf = open({ ...batch, view: next.view as PageScreen["view"] });
  expect(batch.view.page?.at.is).toBe("some");
  expect(leaf.view.page?.at.is).toBe("agent");
  expect(drawJobPage(leaf).rows.map(textOf).join("\n")).toContain("Transform file-");
  console.info({ rollupMs, frameMs });
  expect(rollupMs).toBeLessThan(50);
  expect(frameMs).toBeLessThan(100);
});
