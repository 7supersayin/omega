/** Where an agent writes, on its page and beside the list: one row, in every window. */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SocietyMemberWorktree } from "../../society/contract.js";
import { type TeamWatchEvent, tellWorktree } from "../../society/member-watch.js";
import { TeamBoards } from "./team-boards.js";
import { cells } from "./team-cells.js";
import { drawTeam, FIRST_VIEW, type TeamView, worktreeWords } from "./team-draw.js";
import { openedView } from "./team-keys.js";
import { maskedTexts } from "./team-log.js";
import { cleaned, keptTeams } from "./team-recorded.test-helper.js";
import type { TeamBoardModel } from "./team-rows.js";

const START = Date.parse("2026-12-29T10:00:00.000Z");
/** As long as git gets them here: 48 characters for the swarm, 48 for the part, and the id. */
const LONG = `omega/chat/swarm-${"a1b2c3d4".repeat(5)}-9/${"write-the-physics-module-".repeat(2).slice(0, 44)}-7f3a9c21`;
const SHORT = "omega/chat/swarm-1f/physics-2c";
const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

type News = Partial<Extract<TeamWatchEvent, { kind: "worktree" }>>;

function team(directory?: string) {
  const boards = new TeamBoards(
    () => ({ text: "Build the game", at: START }),
    ...(directory === undefined ? [] : [{ directory: () => directory, mask: maskedTexts }]),
  );
  boards.messageBegan();
  const to = cleaned({
    onSocietyBoardEvent: (event) => boards.event(event),
    onTeamWatch: (event) => boards.watch(event),
  });
  let sequence = 0;
  const event = (kind: string, memberId: string, data: object, ms: number): void =>
    to.onSocietyBoardEvent({
      protocol: "omega-society-tree-event/v0",
      runId: "r",
      sequence: sequence++,
      timestamp: new Date(START + ms).toISOString(),
      kind,
      nodeId: "n",
      metadata: { memberId, subtaskId: `s-${memberId}`, ...data },
    });
  const of = (memberId: string) => ({
    teamId: "n",
    memberId,
    partId: `s-${memberId}`,
    task: "",
  });
  for (const one of ["physics", "audio"])
    event("agent.task.delegated", one, { objective: `Write src/${one}.js` }, 0);
  for (let at = 0; at < 12; at += 1) {
    const step = {
      at: START + 100 + at,
      of: of("physics"),
      id: `s${at}`,
      words: { doing: "writing", did: "wrote", subject: `src/physics-${at}.js` },
    };
    to.onTeamWatch({ kind: "step", ...step });
    to.onTeamWatch({ kind: "step-end", ...step, ok: true, output: "3 lines" });
  }
  const worktree = (more: News = {}): void =>
    to.onTeamWatch({
      kind: "worktree",
      at: START + 200,
      of: of("physics"),
      branch: SHORT,
      is: "working",
      ...more,
    });
  const board = (): TeamBoardModel => boards.newest!;
  const physics = () => [...board().helpers.values()].find((one) => one.memberId === "physics")!;
  return { boards, event, worktree, board, physics };
}

const lines = (board: TeamBoardModel, columns: number, rows: number, view: Partial<TeamView>) =>
  drawTeam({
    board,
    now: START + 5_000,
    columns,
    rows,
    controls: false,
    others: 0,
    view: { ...openedView({ ...FIRST_VIEW }, { board }), ...view },
  }).rows.map((row) => row.map(({ text }) => text).join(""));

describe("the row of a worktree", () => {
  it.each([
    [80, 24],
    [80, 18],
    [120, 24],
    [221, 61],
  ])("is one row on the page of its agent at %ix%i, and no step goes for it", (columns, rows) => {
    for (const shows of ["team", "both"] as const) {
      const { board, physics, worktree } = team();
      const view = { shows, reader: { kind: "helper", id: physics().id } } as Partial<TeamView>;
      const before = lines(board(), columns, rows, view);
      expect(before.join("\n")).not.toContain("Branch");
      worktree({ branch: LONG, path: `/tmp/omega-chat-worktrees/${"deep/".repeat(12)}x` });
      const after = lines(board(), columns, rows, view);
      expect(after).toHaveLength(before.length);
      expect(after.filter((line) => line.includes("Branch"))).toHaveLength(1);
      for (const line of after) expect(cells(line)).toBeLessThanOrEqual(columns);
      // The end of the branch tells whose it is, and the newest step still stands there.
      expect(after.find((line) => line.includes("Branch"))).toContain("7f3a9c21");
      expect(after.join("\n")).toContain("src/physics-11.js");
    }
  });

  it("stands beside the list for the chosen agent, never in the list", () => {
    const { board, physics, worktree } = team();
    worktree();
    const beside = lines(board(), 120, 40, { shows: "both", chosen: physics().id });
    expect(beside.filter((line) => line.includes(SHORT))).toHaveLength(1);
    const list = lines(board(), 80, 18, { shows: "team" });
    expect(list.join("\n")).not.toContain("omega/chat");
  });

  it("is not there for an agent that only reads", () => {
    const { board, worktree } = team();
    worktree();
    const audio = [...board().helpers.values()].find((one) => one.memberId === "audio")!;
    expect(worktreeWords(audio, 80)).toBeUndefined();
    expect(
      lines(board(), 80, 24, { shows: "team", reader: { kind: "helper", id: audio.id } }).join(""),
    ).not.toContain("Branch");
  });

  it.each<[SocietyMemberWorktree["state"], string]>([
    ["working", SHORT],
    ["saved", `${SHORT} · saved`],
    ["conflict", `${SHORT} · conflict, kept`],
    ["kept", `${SHORT} · kept`],
    ["merged", "joined with the work of the others"],
    ["unchanged", "nothing was changed on it"],
  ])("says what became of it: %s", (is, words) => {
    const { physics, worktree } = team();
    worktree({ is });
    expect(worktreeWords(physics(), 69)).toBe(words);
  });

  it("names the checkout only where all of it has room, and never cuts what became of it", () => {
    const { physics, worktree } = team();
    worktree({ is: "conflict", path: "/tmp/trees/physics" });
    expect(worktreeWords(physics(), 80)).toBe(`${SHORT} · conflict, kept · /tmp/trees/physics`);
    expect(worktreeWords(physics(), 60)).toBe(`${SHORT} · conflict, kept`);
    worktree({ is: "conflict", branch: LONG });
    const narrow = worktreeWords(physics(), 40)!;
    expect(cells(narrow)).toBeLessThanOrEqual(40);
    expect(narrow).toMatch(/^….*7f3a9c21 · conflict, kept$/u);
  });

  it("holds nothing that moves a cursor", () => {
    const { physics, worktree } = team();
    worktree({ branch: "omega/\u001b[2Jx\nyes", path: "/tmp/\u001b]0;title\u0007a" });
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what must not come through.
    expect(worktreeWords(physics(), 200)).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/u);
  });
});

describe("news of a worktree", () => {
  it("that come after the team has ended still count, today and on another day", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "omega-team-worktree-"));
    made.push(folder);
    const directory = path.join(folder, "chat", "teams");
    const { boards, board, event, physics, worktree } = team(directory);
    worktree({ path: "/tmp/trees/physics" });
    for (const one of ["physics", "audio"])
      event("agent.task.completed", one, { ok: true, summary: "It is written." }, 1_000);
    boards.messageEnded("ended", "Done.");
    const standing = () => {
      const { end, endedAt, begunAt, heardAt } = physics();
      return { end, endedAt, begunAt, heardAt };
    };
    const before = standing();
    expect(before.end).toBe("done");
    expect(board().endedAt).toBeDefined();
    worktree({ is: "conflict", path: "/tmp/trees/physics", at: START + 9_000 });
    // The agent has ended: that does not change, and it does not seem to work again.
    expect(standing()).toEqual(before);
    expect(worktreeWords(physics(), 80)).toBe(`${SHORT} · conflict, kept · /tmp/trees/physics`);

    // What waits to be written is written after a moment.
    await vi.waitFor(() =>
      expect(
        readdirSync(directory).map((file) => readFileSync(path.join(directory, file), "utf8")),
      ).toEqual([expect.stringContaining('"is":"conflict"')]),
    );
    const [again] = keptTeams({ directory: () => directory, mask: maskedTexts });
    const kept = [...again!.helpers.values()].find((one) => one.memberId === "physics")!;
    // The branch is there on another day; the checkout may be gone.
    expect(worktreeWords(kept, 80)).toBe(`${SHORT} · conflict, kept`);
    for (const file of readdirSync(directory))
      expect(readFileSync(path.join(directory, file), "utf8")).not.toContain("/tmp/trees");
  });

  it("name a checkout only while it is there, and nobody without an agent", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "omega-team-worktree-"));
    made.push(folder);
    const told: TeamWatchEvent[] = [];
    const tell = (state: SocietyMemberWorktree["state"], worktreePath: string, memberId?: string) =>
      tellWorktree((event) => told.push(event), {
        partId: "p",
        teamId: "n",
        ...(memberId === undefined ? {} : { memberId }),
        worktree: {
          worktreePath,
          branch: SHORT,
          state,
          changedFiles: [],
          changedFileCount: 0,
          diffStat: "",
        },
      });
    tell("conflict", folder, "m");
    tell("conflict", path.join(folder, "gone"), "m");
    tell("saved", folder, "m");
    tell("working", folder);
    expect(told.map((event) => (event.kind === "worktree" ? event.path : "?"))).toEqual([
      folder,
      undefined,
      undefined,
    ]);
  });
});
