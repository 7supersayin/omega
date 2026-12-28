/** The pages as the chat has them: opened by the hook, with the keys of a terminal, in the place of the chat above the message box. */
import { Box, Text } from "ink";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { KeepsPaste } from "../picker-input.js";
import { marginOf } from "../page.js";
import { defaultTuiTheme } from "../theme.js";
import { useTeamBoard, type TeamBoardHandle, type TeamBoardSeams } from "../use-team-board.js";
import { TeamBoard } from "./TeamBoard.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);
// The pages are loaded late; how long the first loading takes on a busy machine is no matter here.
beforeAll(async () => void (await import("./TeamBoardScreen.js")), 60_000);
const ESC = "\u001b";
const DOWN = "\u001b[B";
const UP = "\u001b[A";
const rest = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The page stands there, and hears the keys, which begins a moment after it is drawn. */
const opened = async (frame: () => string, words = "What it does"): Promise<void> => {
  await vi.waitFor(() => expect(frame()).toContain(words));
  await rest(40);
};

/** As wide as the terminal of the tests. */
const [COLUMNS, ROWS, HEIGHT, TOP] = [100, 34, 22, 1];

function chat(more: Partial<TeamBoardSeams> = {}) {
  let team!: TeamBoardHandle;
  const calls: string[] = [];
  const kept: string[] = [];
  const seams: TeamBoardSeams = {
    chat: () => "chat",
    place: undefined,
    messages: () => [],
    control: undefined,
    say: (text) => calls.push(`say ${text}`),
    copy: () => {},
    stopAll: () => calls.push("stop all"),
    stopLane: (id) => calls.push(`stop ${id}`),
    openTask: (id) => calls.push(`task ${id}`),
    ...more,
  };
  let isReached = false;
  function Chat() {
    team = useTeamBoard(seams);
    return (
      <KeepsPaste.Provider value={(text) => kept.push(text)}>
        <Box flexDirection="column">
          <Text>the row above</Text>
          {team.open && team.board !== undefined ? (
            <TeamBoard
              theme={defaultTuiTheme}
              board={team.board}
              view={team.view}
              columns={COLUMNS}
              rows={ROWS}
              height={HEIGHT}
              top={TOP}
              others={0}
              elsewhere={team.elsewhere}
              part={team.part}
              controls={() => isReached}
              onEffect={team.onEffect}
            />
          ) : (
            <Text>only the chat</Text>
          )}
          <Text>the message box</Text>
        </Box>
      </KeepsPaste.Provider>
    );
  }
  const { lastFrame, stdin } = render(<Chat />);
  let sequence = 0;
  const event = (runId: string, kind: string, name: string, data: object): void =>
    team.onEvent({
      protocol: "omega-society-tree-event/v0",
      runId,
      sequence: sequence++,
      timestamp: new Date().toISOString(),
      kind,
      nodeId: "root",
      metadata: { memberId: name, subtaskId: name, taskId: `task-${name}`, ...data },
    } as SocietyBoardEvent);
  const lines = (): string[] => (lastFrame() ?? "").split("\n").map((line) => line.trimEnd());
  /** One message of the person, with a team of its own. */
  const swarm = (runId: string, names: readonly string[]): number => {
    team.onStatus({ busy: true });
    for (const name of names)
      event(runId, "agent.task.delegated", name, { objective: `Look at ${name}` });
    return team.boards.message!.startedAt;
  };
  return {
    team: () => team,
    calls,
    kept,
    stdin,
    event,
    lines,
    swarm,
    frame: () => lastFrame() ?? "",
    reach: (on: boolean) => {
      isReached = on;
    },
  };
}

describe("a page in the place of the chat", () => {
  it("opens the swarm that was asked for, not the newest, and the box below it stays where it is", async () => {
    const { team, swarm, frame, lines, stdin } = chat();
    const first = swarm("one", ["tax", "mail"]);
    const [group] = team().boards.message!.roots;
    team().onStatus({ busy: false });
    await rest(5);
    swarm("two", ["german", "french"]);
    team().openBoard({ board: first, group: group!.id });
    await opened(frame, "Tax");
    expect(frame()).not.toContain("German");
    expect(team().openPage()).toMatchObject({ board: first, group: group!.id });
    expect(lines()).toHaveLength(1 + HEIGHT + 1);
    expect(lines().at(-1)).toBe("the message box");
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toMatch(/Chat › .* › (?:Tax|Mail)/u));
    expect(lines()).toHaveLength(1 + HEIGHT + 1);
    stdin.write(ESC);
    await opened(frame);
    stdin.write(ESC);
    await vi.waitFor(() => expect(frame()).toContain("only the chat"));
    expect(team().openPage()).toBeUndefined();
  });

  it("an Esc counts, also when an arrow or Enter comes in the same read", async () => {
    for (const behind of [DOWN, "\r", `${UP}\r`]) {
      const { team, swarm, frame, stdin, calls } = chat();
      swarm("one", ["tax", "mail"]);
      team().openBoard();
      await opened(frame);
      stdin.write("\r");
      await vi.waitFor(() => expect(frame()).toMatch(/› (?:Tax|Mail)/u));
      stdin.write(`${ESC}${behind}`);
      await opened(frame);
      await rest(60);
      expect(frame()).toContain("What it does");
      expect(calls).toEqual([]);
      cleanup();
    }
  });

  it("a click goes by the rows of the page, wherever the page begins", async () => {
    const { team, swarm, frame, lines, stdin } = chat();
    swarm("one", ["tax", "mail"]);
    team().openBoard();
    await opened(frame);
    const click = (words: string): void => {
      const row = lines().findIndex((line) => line.includes(words));
      stdin.write(`${ESC}[<0;${lines()[row]!.indexOf(words) + 1};${row + 1}M`);
    };
    click("Mail ");
    await vi.waitFor(() => expect(frame()).toContain("› Mail"));
    expect(marginOf(COLUMNS)).toBeGreaterThan(0);
    click("Chat ›");
    await vi.waitFor(() => expect(frame()).toContain("only the chat"));
  });

  it("whoever needs you, a failure and the end are drawn at once, other steps once a second", async () => {
    const { team, swarm, frame, event } = chat();
    swarm("one", ["tax", "mail"]);
    team().openBoard();
    await opened(frame);
    await rest(1_100);
    const drawn = Date.now();
    event("one", "agent.task.completed", "mail", {
      ok: false,
      summary: "executor-error:the input is too long",
    });
    await vi.waitFor(() => expect(frame()).toContain("Too much for this model to read"), {
      interval: 10,
    });
    expect(Date.now() - drawn).toBeLessThan(400);
  });

  it("the words for a part that is done again stand in the message box once the page is closed", async () => {
    const { team, swarm, frame, event, stdin, kept } = chat();
    swarm("one", ["tax", "mail"]);
    event("one", "agent.task.completed", "mail", {
      ok: false,
      summary: "executor-error:the input is too long",
    });
    team().openBoard();
    await opened(frame, "Too much for this model");
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("❯ Do this part again"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("only the chat"));
    expect(kept).toEqual(["Do this part again: Look at mail"]);
  });

  it("`Write to it` reaches the agent, and the page says when it has read the words", async () => {
    const steer = vi.fn(async () => ({ status: "delivered" }));
    const none = () => true;
    const control = { pause: none, resume: none, stop: none, hold: none, release: none, steer };
    const { team, swarm, frame, stdin, reach } = chat({ control });
    reach(true);
    swarm("one", ["tax", "mail"]);
    team().openBoard();
    await opened(frame);
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("❯ Write to it"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toMatch(/To (?:Tax|Mail): /u));
    for (const letter of "look at q and x too") stdin.write(letter);
    await vi.waitFor(() => expect(frame()).toContain("look at q and x too"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toMatch(/(?:Tax|Mail) has read this/u));
    expect(steer).toHaveBeenCalledWith(expect.stringMatching(/^task-/u), "look at q and x too");
    expect(frame()).toMatch(/You +look at q and x too/u);
  });

  it("restores unsent words into the input box when `Write to it` does not reach the agent", async () => {
    const steer = vi.fn(async () => ({ status: "failed" }));
    const none = () => true;
    const control = { pause: none, resume: none, stop: none, hold: none, release: none, steer };
    const { team, swarm, frame, stdin, reach } = chat({ control });
    reach(true);
    swarm("one", ["tax", "mail"]);
    team().openBoard();
    await opened(frame);
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("❯ Write to it"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toMatch(/To (?:Tax|Mail): /u));
    for (const letter of "keep my draft") stdin.write(letter);
    await vi.waitFor(() => expect(frame()).toContain("keep my draft"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("Your words did not reach"));
    // Unsent words are restored into the agent's write prompt instead of being lost.
    expect(frame()).toMatch(/To (?:Tax|Mail): keep my draft/u);
  });

  it("`Pause it` and `Hold the team` reach the control, and a refusal is said (OME-3322)", async () => {
    const yes = () => true;
    const pause = vi.fn(yes);
    const hold = vi.fn(() => false);
    const steer = vi.fn(async () => ({ status: "delivered" }));
    const control = { pause, resume: yes, stop: yes, hold, release: yes, steer };
    const { team, swarm, frame, stdin, reach } = chat({ control });
    reach(true);
    swarm("one", ["tax", "mail"]);
    team().openBoard();
    await opened(frame);
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("❯ Write to it"));
    stdin.write(DOWN);
    await vi.waitFor(() => expect(frame()).toContain("❯ Pause it"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("stops before its next task"));
    expect(pause.mock.calls).toEqual([[expect.stringMatching(/^task-/u)]]);
    stdin.write(ESC);
    await opened(frame);
    // Up from the first agent is the last row, the stop; the one above it holds.
    for (let tries = 0; tries < 6 && !frame().includes("❯ Hold the team"); tries += 1) {
      stdin.write(UP);
      await rest(60);
    }
    await vi.waitFor(() => expect(frame()).toContain("❯ Hold the team"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("The team could not be held."));
    expect(hold).toHaveBeenCalledTimes(1);
  });

  it("ignores out-of-bounds mouse clicks cleanly without crashing or changing page", async () => {
    const { team, swarm, frame, stdin } = chat();
    swarm("one", ["tax", "mail"]);
    team().openBoard();
    await opened(frame);
    const before = frame();
    // SGR mouse press far beyond 100x32 viewport (e.g. stale coords after resize).
    stdin.write("\x1b[<0;250;90M");
    await rest(40);
    expect(frame()).toBe(before);
  });

  it("everything that runs stands on one page, and a stop beside the chat ends only its own tasks", async () => {
    const { team, frame, stdin, calls } = chat();
    for (const [id, task] of [
      ["bg-1", "Look at the tax table"],
      ["bg-2", "Read all mails"],
    ] as const) {
      team().onWatch({ kind: "lane", at: Date.now(), id, role: "Researcher", task, by: "you" });
      team().onWatch({ kind: "lane-turn", at: Date.now(), id });
    }
    team().openBoard();
    await opened(frame, "Chat › everything");
    expect(frame()).toMatch(/2 working/u);
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("❯ Stop only this one"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toMatch(/Stop the agent “[^”]+”\?/u));
    expect(frame()).toContain("❯ No, keep it");
    // Typed on before one can have read it.
    stdin.write(DOWN);
    stdin.write("\r");
    await rest(60);
    expect(calls).toEqual([]);
    await rest(650);
    stdin.write("\r");
    await vi.waitFor(() => expect(calls).toEqual(["stop bg-1"]));
    await vi.waitFor(() => expect(frame()).toMatch(/stopping|being stopped/u));
  });
});
