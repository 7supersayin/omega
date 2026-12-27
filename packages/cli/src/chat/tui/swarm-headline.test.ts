/** What the screen says of many agents while few of them work: only who works is said to work. */
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { expect, it } from "vitest";
import { TeamBoards } from "./team-boards.js";
import { teamChatRow, teamInRun, teamName } from "./team-draw.js";

const AT = Date.parse("2026-12-27T12:00:00Z");

/** A message whose team has `tasks` tasks. */
function message(text: string, tasks: number) {
  const boards = new TeamBoards(() => ({ text, at: AT }));
  boards.messageBegan();
  boards.watch({ kind: "forming", at: AT, way: "w", talk: true });
  boards.watch({ kind: "tasks", at: AT, runId: "run", tasks });
  let sequence = 0;
  const tell = (kind: string, part: number, metadata: object = {}): void =>
    boards.event({
      protocol: "omega-society-tree-event/v0",
      runId: "run",
      nodeId: "node",
      sequence: (sequence += 1),
      timestamp: new Date(AT + sequence).toISOString(),
      kind,
      metadata: {
        memberId: `m${part}`,
        subtaskId: `p${part}`,
        objective: `Write the page number ${part}`,
        ...metadata,
      },
    } as unknown as SocietyBoardEvent);
  return {
    boards,
    board: () => boards.boards[0]!,
    begins: (part: number) => tell("agent.task.delegated", part),
    ends: (part: number, ok = true) =>
      tell("agent.task.completed", part, {
        ok,
        summary: ok ? "The page is written." : "executor-error: 500",
      }),
    headline: () => teamInRun(boards.boards[0]!, () => ({}), false).headline?.(),
  };
}

it("never says that all 200 work while four do", () => {
  const { begins, ends, headline, board } = message("use 200 agents for this", 200);
  for (let part = 1; part <= 4; part += 1) begins(part);
  expect(headline()).toBe("4 agents work, 196 to come");
  for (let part = 1; part <= 36; part += 1) {
    ends(part, part !== 7);
    begins(part + 4);
    expect(headline()).toMatch(/^4 agents work,/u);
  }
  expect(headline()).toBe("4 agents work, 1 failed, 35 done, 160 to come");
  expect(teamName(board())).toBe("200 tasks");
  expect(board().mostAtOnce).toBe(4);
});

it("says that all work on it only when all do", () => {
  const { begins, ends, headline } = message("look at the shop", 3);
  for (const part of [1, 2, 3]) begins(part);
  expect(headline()).toBe("3 agents work on it");
  ends(2);
  expect(headline()).toBe("2 agents work, 1 done");
  ends(1);
  expect(headline()).toBe("1 agent works, 2 done");
  ends(3);
  expect(headline()).toBe("All 3 are done. Putting it together");
});

it("says while they work, and at the end, that the person asked for more", () => {
  const { boards, board, begins, ends } = message("use 200s of agents to create fast", 5);
  begins(1);
  expect(teamInRun(board(), () => ({}), false).fewer).toBe(
    "You asked for 200 agents: the work was split into 5 tasks",
  );
  for (let part = 1; part <= 5; part += 1) {
    if (part > 1) begins(part);
    ends(part);
  }
  boards.messageEnded("ended", "I used a 200-agent budget.");
  const row = teamChatRow(board(), {}, AT + 60_000, 140, "Ctrl+O")
    .map(({ text }) => text)
    .join("");
  expect(row).toMatch(
    /^Team +5 agents: 5 done · one after the other · you asked for 200 agents +Ctrl\+O shows it$/u,
  );
});

it("tasks of a plan that was laid aside are not to come", () => {
  const boards = new TeamBoards(() => ({ text: "use 200 agents for this", at: AT }));
  boards.messageBegan();
  boards.watch({ kind: "tasks", at: AT, runId: "background", tasks: 5 });
  boards.watch({ kind: "forming", at: AT, way: "other", talk: true });
  boards.watch({ kind: "tasks", at: AT, runId: "run", tasks: 12 });
  expect(boards.message!.toBegin).toBe(12);
  expect(boards.message!.hasPlan).toBe(false);
  // A team that works on the plan leaves it as it is.
  const planned = new TeamBoards(() => ({ text: "", at: AT }));
  planned.messageBegan();
  planned.watch({ kind: "tasks", at: AT, runId: "background", tasks: 5 });
  planned.watch({ kind: "forming", at: AT, way: "own", talk: true, planned: true, node: "n1" });
  expect(planned.message!.toBegin).toBe(4);
  expect(planned.message!.inHand).toEqual(["n1"]);
  planned.watch({ kind: "forming-over", at: AT, way: "own" });
  expect(planned.message!.inHand).toEqual([]);
});

it("an ordinary team has no word about a wish", () => {
  const { board, begins } = message("look at the shop with a team", 2);
  begins(1);
  expect(teamInRun(board(), () => ({}), false).fewer).toBeUndefined();
});
