/** The pages as the chat has them: opened by the hook, with the keys of a terminal, in the place of the chat above the message box. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Box, Text } from "ink";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { KeepsPaste } from "../picker-input.js";
import { marginOf } from "../page.js";
import { defaultTuiTheme } from "../theme.js";
import { useTeamBoard, type TeamBoardHandle, type TeamBoardSeams } from "../use-team-board.js";
import type { TuiMessage } from "../types.js";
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

  it("`Pause it` and `Hold the team` reach the control, and a refusal is said", async () => {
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

/** Up from the first row goes round the page: what can be done stands at its end. */
const goTo = async ({ stdin, frame }: ReturnType<typeof chat>, words: string): Promise<void> => {
  for (let tries = 0; tries < 12 && !frame().includes(`❯ ${words}`); tries += 1) {
    stdin.write(UP);
    await rest(60);
  }
  await vi.waitFor(() => expect(frame()).toContain(`❯ ${words}`));
};

/** What is loaded late, or counted for thousands, takes its time on a busy machine. */
const SLOW = { timeout: 15_000 };

describe("what a team said", () => {
  const said = "The rate is wrong.\nIt is 19 and not 16.";
  const withTalk = async (folder: string) => {
    const one = chat({ folder });
    one.swarm("one", ["tax", "mail"]);
    one.event("one", "agent.task.completed", "tax", { ok: true, summary: said });
    one.team().openBoard();
    await opened(one.frame);
    await goTo(one, "Save or shorten messages");
    one.stdin.write("\r");
    await vi.waitFor(() => expect(one.frame()).toContain("❯ Save them to a file"));
    return one;
  };

  it("goes whole into a new file that only its owner reads, and never over another one", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "team-"));
    try {
      const { stdin, frame } = await withTalk(folder);
      stdin.write("\r");
      await vi.waitFor(() => expect(readdirSync(folder)).toHaveLength(1), SLOW);
      await vi.waitFor(() => expect(frame()).toContain("Saved as "), SLOW);
      stdin.write("\r");
      await vi.waitFor(() => expect(readdirSync(folder)).toHaveLength(2), SLOW);
      for (const name of readdirSync(folder)) {
        expect(name).toMatch(/^team-[\d-]+\.md$/u);
        const file = path.join(folder, name);
        expect(readFileSync(file, "utf8")).toContain(said);
        if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  it("says so when there is no file", async () => {
    const { stdin, frame } = await withTalk(path.join(tmpdir(), "team-no-such-folder"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("Not saved in "), SLOW);
    expect(frame()).not.toContain("Saved as");
  }, 30_000);

  it("is shortened when the person asks for it, and what comes later is whole", async () => {
    const { stdin, frame, team, event } = await withTalk(tmpdir());
    const { feed } = team().boards.message!;
    stdin.write(DOWN);
    await vi.waitFor(() => expect(frame()).toContain("❯ Shorten them"));
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("1 message shortened to the first line"));
    expect(feed.kept.some(({ text }) => text.includes("19 and not 16"))).toBe(false);
    expect(feed.kept.some(({ text }) => text.startsWith("The rate is wrong."))).toBe(true);
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("They are short already"));
    event("one", "agent.task.completed", "mail", { ok: true, summary: said });
    expect(feed.kept.at(-1)?.text).toContain("19 and not 16");
  });
});

it("a lone agent after two swarms leads to both of them", async () => {
  const messages: TuiMessage[] = [];
  const one = chat({ messages: () => messages });
  const { team, swarm, event, frame, stdin } = one;
  for (const [run, names] of [
    ["one", ["tax", "mail"]],
    ["two", ["german", "french"]],
  ] as const) {
    messages.push({ id: run, role: "user", text: `Look at all of ${run}` });
    swarm(run, names);
    for (const name of names)
      event(run, "agent.task.completed", name, { ok: true, summary: "Nothing is wrong here." });
    team().onStatus({ busy: false });
    await rest(200);
  }
  messages.push({ id: "three", role: "user", text: "Look at the prices" });
  swarm("three", ["prices"]);
  await rest(200);
  team().openBoard();
  await opened(frame, "› prices");
  expect(frame()).toMatch(/Everything in this chat +2 from earlier/u);
  await goTo(one, "Everything in this chat");
  stdin.write("\r");
  await opened(frame, "Earlier in this chat");
  expect(frame()).toMatch(/all of two +done/u);
  expect(frame()).toMatch(/all of one +done/u);
  stdin.write(DOWN);
  await vi.waitFor(() => expect(frame()).toContain("❯ all of two"));
  stdin.write("\r");
  await vi.waitFor(() => expect(frame()).toMatch(/German +done/u));
});

it("the limit of money comes from the chat, and changes with it", async () => {
  let limit: number | undefined = 5;
  const { team, swarm, frame } = chat({ limitUsd: () => limit });
  swarm("one", ["tax", "mail"]);
  team().openBoard();
  await opened(frame);
  expect(frame()).toContain("chat limit $5.00");
  limit = 20;
  await vi.waitFor(() => expect(frame()).toContain("chat limit $20.00"), SLOW);
}, 30_000);

it("5,000 agents take no more rows than the page has", async () => {
  const { team, swarm, frame, lines, stdin } = chat();
  swarm(
    "one",
    Array.from({ length: 5_000 }, (_, index) => `n${index}`),
  );
  team().openBoard();
  await vi.waitFor(() => expect(frame()).toContain("5,000 working"), SLOW);
  await rest(40);
  expect(lines()).toHaveLength(1 + HEIGHT + 1);
  stdin.write(DOWN);
  await rest(60);
  expect(lines()).toHaveLength(1 + HEIGHT + 1);
  expect(lines().at(-1)).toBe("the message box");
}, 60_000);
