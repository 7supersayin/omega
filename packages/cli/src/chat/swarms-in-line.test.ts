import type { ToolCall } from "@omega/core";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { describe, expect, it } from "vitest";
import type { TeamWatchEvent } from "../society/member-watch.js";
import { SwarmsInLine } from "./swarms-in-line.js";
import {
  type JobsNow,
  jobFar,
  jobKindWords,
  jobsNow,
  jobStateWords,
  sumWords,
} from "./tui/agent-groups.js";
import { safeTuiHandlers } from "./tui/error-safety.js";
import { TeamBoards } from "./tui/team-boards.js";

const START = Date.parse("2026-12-27T10:00:00.000Z");
const swarm = (id: string, task: string | undefined, goals: readonly string[]): ToolCall => ({
  id,
  name: "delegate_to_society",
  arguments: {
    ...(task === undefined ? {} : { task }),
    children: goals.map((goal, index) => ({ id: `${id}-${index}`, goal })),
  },
});
const CHECKOUT = swarm("call-1", "make the checkout fast", ["read cart.js", "read tax.js"]);
const LANGUAGES = swarm("call-2", "find missing texts", ["german", "french", "polish"]);

/** A chat in which one message is answered, as the screen hears it. */
function chat() {
  const boards = new TeamBoards(() => ({ text: "two swarms, please", at: START }));
  const told: TeamWatchEvent[] = [];
  const { onTeamWatch } = safeTuiHandlers({
    onTeamWatch: (event: TeamWatchEvent) => {
      told.push(event);
      boards.watch(event);
    },
  } as never);
  const line = new SwarmsInLine((event) => onTeamWatch?.(event));
  boards.messageBegan();
  let sequence = 0;
  const event = (run: string, kind: string, metadata: Record<string, unknown>): void =>
    boards.event({
      protocol: "omega-society-tree-event/v0",
      runId: run,
      sequence: sequence++,
      timestamp: new Date(START + 1_000 + sequence).toISOString(),
      kind,
      nodeId: `${run}-node`,
      metadata,
    } as unknown as SocietyBoardEvent);
  const begins = (run: string, goal: string, parts: readonly string[]): void => {
    boards.watch({ kind: "forming", at: START + 900, way: run, talk: true });
    event(run, "agent.society.expanded", { goal });
    parts.forEach((objective, index) =>
      event(run, "agent.task.delegated", {
        memberId: `${run}-m${index}`,
        subtaskId: `${run}-s${index}`,
        taskId: `${run}-t${index}`,
        objective,
      }),
    );
  };
  const now = (): JobsNow => jobsNow(boards, [], START + 5_000);
  return { boards, line, told, begins, now };
}
const rows = ({ jobs }: JobsNow): string[] =>
  jobs.map((job) => {
    const { done, rest } = jobFar(job, START + 5_000);
    const what = job.waitsFor === undefined ? job.about : `${job.now?.who}${job.now?.does}`;
    return [job.name, jobKindWords(job), jobStateWords(job).words, what, `${done ?? ""} ${rest}`]
      .map((one) => one.trim())
      .join(" | ");
  });

describe("swarms of one answer that wait for each other", () => {
  it("shows the second one while the first works, and says for whom it waits", () => {
    const { line, begins, now } = chat();
    line.planned([CHECKOUT, LANGUAGES]);
    line.over("call-1", true);
    begins("run-1", "make the checkout fast", ["read cart.js", "read tax.js"]);
    const two = now();
    expect(rows(two)).toEqual([
      "make the checkout | swarm of 2 | 2 working | make the checkout fast | 0 of 2 done",
      "find missing texts | swarm of 3 | waiting | starts when make the checkout is done | 0 of 3 done",
    ]);
    expect(sumWords(two.sum).forms[0]).toBe("2 swarms, 2 agents working");
    // One row for one swarm: its agents take the place of the row that waited.
    line.over("call-2", true);
    expect(rows(now())[1]).toBe(
      "find missing texts | swarm of 3 | waiting | find missing texts | 0 of 3 done",
    );
    begins("run-2", "find missing texts", ["german", "french", "polish"]);
    expect(now().jobs.map(({ name, waitsFor }) => [name, waitsFor])).toEqual([
      ["make the checkout", undefined],
      ["find missing texts", undefined],
    ]);
  });

  it("tells nothing for one swarm, and nothing for other tools", () => {
    const { line, told } = chat();
    line.planned([CHECKOUT, { id: "r", name: "file_read", arguments: { path: "a" } }]);
    line.over("call-1", true);
    line.over("r", false);
    expect(told).toEqual([]);
  });

  it("goes when the person says no to it, and when Omega has answered without it", () => {
    for (const how of ["no", "answered"] as const) {
      const { boards, line, begins, now } = chat();
      line.planned([CHECKOUT, LANGUAGES]);
      begins("run-1", "make the checkout fast", ["read cart.js"]);
      expect(now().jobs).toHaveLength(2);
      if (how === "no") line.over("call-2", false);
      else boards.messageEnded("ended", "Here is what I found.");
      expect(now().jobs).toHaveLength(1);
    }
  });

  it("says stopped after a stop: it was asked for and never began", () => {
    const { boards, line, begins, now } = chat();
    line.planned([CHECKOUT, LANGUAGES]);
    begins("run-1", "make the checkout fast", ["read cart.js"]);
    boards.messageEnded("stopped by you", undefined);
    expect(rows(now())[1]).toBe(
      "find missing texts | swarm of 3 | 3 stopped | find missing texts | 0 of 3 done",
    );
  });

  it("gives no name that passes for Omega or for a state, and lets no sign of the terminal through", () => {
    const { line, begins, now } = chat();
    line.planned([
      CHECKOUT,
      swarm("call-2", "Omega asks: yes?", ["one", "two"]),
      swarm("call-3", "done", ["one", "two"]),
      swarm("call-4", "\u001b[31mred\u001b[0m roses", ["one", "two"]),
    ]);
    begins("run-1", "make the checkout fast", ["read cart.js"]);
    const names = now().jobs.map(({ name }) => name);
    expect(names).toHaveLength(4);
    expect(names.join(" ")).not.toMatch(/omega|\u001b|^done$/iu);
    expect(names).not.toContain("done");
    expect(new Set(names).size).toBe(4);
  });
});
