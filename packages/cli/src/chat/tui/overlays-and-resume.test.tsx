import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Box, Text } from "ink";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { cellWidth } from "../cell-width.js";
import type { ChatSessionSummary } from "../session-controls.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { KeepsPaste } from "./picker-input.js";
import { type Job, madeUpJobs, sumOf } from "./agent-groups.js";
import { RowsBelow } from "./rows-below.js";
import { TeamBoards } from "./team-boards.js";
import type { TeamLogPlace } from "./team-log.js";
import { defaultTuiTheme as theme } from "./theme.js";
import { toolOutputSessionDirectory } from "./tool-output-artifacts.js";
import type { TuiMessage, TuiModelOption } from "./types.js";
import { useTeamBoard, type TeamBoardHandle } from "./use-team-board.js";
import { EffortPicker } from "./components/EffortPicker.js";
import { ModelPicker } from "./components/ModelPicker.js";
import { PermissionPicker } from "./components/PermissionPicker.js";
import { ScrollSpeedList } from "./components/ScrollSpeedList.js";
import { SessionPicker } from "./components/SessionPicker.js";
import {
  filterSlashEntries,
  slashMenuAction,
  type SlashMenuEntry,
} from "./components/SlashMenu.js";
import { SpeedPicker } from "./components/SpeedPicker.js";
import { ToolsExplorerOverlay } from "./components/ToolsExplorerOverlay.js";
import { mentionMenuAction } from "./components/mention-menu.js";

const { render, cleanup } = createTrackedInkRenderer();
const dirs: string[] = [];
afterEach(() => {
  cleanup();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const UP = "\u001b[A";
const DOWN = "\u001b[B";
const ENTER = "\r";
const ESC = "\u001b";
const stripAnsi = (s: string | undefined): string =>
  (s ?? "").replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
const settle = (ms = 35): Promise<void> => new Promise((r) => setTimeout(r, ms));
const assertFits = (frame: string | undefined, columns: number): void => {
  for (const line of stripAnsi(frame).split("\n")) {
    expect(cellWidth(line)).toBeLessThanOrEqual(columns);
  }
};

describe("Interactive overlays: Up, Down, Enter, and Esc work everywhere with zero dead ends", () => {
  it("SlashMenu (/) and MentionMenu (@) support instant filtering plus Up, Down, Enter, Esc", () => {
    const entries: readonly SlashMenuEntry[] = [
      { name: "/model", summary: "switch model" },
      { name: "/mode", summary: "switch permission mode" },
      { name: "/memory", summary: "inspect project memory" },
      { name: "/sessions", summary: "resume a saved chat" },
    ];
    const filtered = filterSlashEntries("/mo", entries);
    expect(filtered.map((e) => e.name)).toEqual(["/model", "/mode"]);
    expect(slashMenuAction("", { downArrow: true }, 0, filtered.length)).toEqual({
      kind: "move",
      index: 1,
    });
    expect(slashMenuAction("", { upArrow: true }, 1, filtered.length)).toEqual({
      kind: "move",
      index: 0,
    });
    expect(slashMenuAction("", { return: true }, 1, filtered.length)).toEqual({
      kind: "apply",
      index: 1,
    });
    expect(slashMenuAction("", { escape: true }, 0, filtered.length)).toEqual({ kind: "dismiss" });

    expect(mentionMenuAction("", { downArrow: true }, 0, 3)).toEqual({ kind: "move", index: 1 });
    expect(mentionMenuAction("", { upArrow: true }, 1, 3)).toEqual({ kind: "move", index: 0 });
    expect(mentionMenuAction("", { return: true }, 2, 3)).toEqual({ kind: "apply", index: 2 });
    expect(mentionMenuAction("", { escape: true }, 2, 3)).toEqual({ kind: "dismiss" });
  });

  it("EffortPicker, PermissionPicker, SpeedPicker, and ScrollSpeedList honor explicit columns and Up/Down/Enter/Esc", async () => {
    const columns = 60;

    // /effort
    const onEffort = vi.fn();
    const onEffortCancel = vi.fn();
    const effort = render(
      <EffortPicker
        theme={theme}
        columns={columns}
        model="gpt-5"
        levels={[
          { value: "low", summary: "faster replies" },
          { value: "medium", summary: "balanced" },
          { value: "high", summary: "deeper reasoning" },
        ]}
        current="low"
        onLevel={onEffort}
        onCancel={onEffortCancel}
      />,
    );
    await settle();
    assertFits(effort.lastFrame(), columns);
    effort.stdin.write(DOWN);
    await settle();
    effort.stdin.write(ENTER);
    await settle();
    expect(onEffort).toHaveBeenCalledWith("medium");
    effort.unmount();

    // /mode — Full Access confirmation defaults to safe No, Esc goes back cleanly, second Esc closes
    const onLevel = vi.fn();
    const onModeCancel = vi.fn();
    const perm = render(
      <PermissionPicker
        theme={theme}
        columns={columns}
        rows={24}
        current="default"
        yeses={() => []}
        onTakeBack={() => ""}
        onLevel={onLevel}
        onCancel={onModeCancel}
        onText={() => {}}
      />,
    );
    await settle();
    assertFits(perm.lastFrame(), columns);
    perm.stdin.write(DOWN);
    await settle();
    perm.stdin.write(DOWN);
    await settle();
    perm.stdin.write(DOWN);
    await settle();
    perm.stdin.write(ENTER);
    await settle();
    expect(stripAnsi(perm.lastFrame())).toContain("Turn it on?");
    assertFits(perm.lastFrame(), columns);
    perm.stdin.write(ESC);
    await settle();
    expect(onLevel).not.toHaveBeenCalled();
    expect(stripAnsi(perm.lastFrame())).toContain("What may Omega do without asking?");
    perm.stdin.write(ESC);
    await settle();
    expect(onModeCancel).toHaveBeenCalledTimes(1);
    perm.unmount();

    // /fast
    const onSpeed = vi.fn();
    const speed = render(
      <SpeedPicker
        theme={theme}
        columns={columns}
        speed={{ on: false, short: "quicker answers", says: "Fast mode uses priority routing." }}
        onSpeed={onSpeed}
        onModels={() => {}}
        onCancel={() => {}}
      />,
    );
    await settle();
    assertFits(speed.lastFrame(), columns);
    speed.stdin.write(DOWN);
    await settle();
    speed.stdin.write(ENTER);
    await settle();
    expect(onSpeed).toHaveBeenCalledWith(true);
    speed.unmount();

    // /scroll-speed
    const onScrollCancel = vi.fn();
    const scroll = render(
      <ScrollSpeedList
        theme={theme}
        columns={columns}
        set={undefined}
        usual={3}
        canTry={true}
        room={6}
        onMark={() => {}}
        onChoose={() => {}}
        onCancel={onScrollCancel}
      />,
    );
    await settle();
    assertFits(scroll.lastFrame(), columns);
    scroll.stdin.write(ESC);
    await settle();
    expect(onScrollCancel).toHaveBeenCalledTimes(1);
    scroll.unmount();
  });

  it("ToolsExplorerOverlay clears search on first Esc, closes on second Esc, and wraps Up/Down", async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const tools = [
      {
        id: "github.pr",
        name: "github.pr",
        connector: "github",
        category: "code",
        description: "Open PR",
      },
      {
        id: "stripe.bill",
        name: "stripe.bill",
        connector: "stripe",
        category: "billing",
        description: "Create invoice",
      },
      {
        id: "slack.post",
        name: "slack.post",
        connector: "slack",
        category: "chat",
        description: "Post message",
      },
    ];
    const ui = render(
      <ToolsExplorerOverlay
        theme={theme}
        columns={64}
        tools={tools}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    await settle();
    ui.stdin.write("stripe");
    await settle();
    expect(stripAnsi(ui.lastFrame())).toContain("stripe.bill");
    expect(stripAnsi(ui.lastFrame())).not.toContain("github.pr");

    ui.stdin.write(ESC);
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(stripAnsi(ui.lastFrame())).toContain("github.pr");

    ui.stdin.write(UP);
    await settle();
    ui.stdin.write(ENTER);
    await settle();
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "slack.post" }));
    ui.unmount();

    const ui2 = render(
      <ToolsExplorerOverlay
        theme={theme}
        columns={64}
        tools={tools}
        onSelect={vi.fn()}
        onClose={onClose}
      />,
    );
    await settle();
    ui2.stdin.write(ESC);
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ModelPicker and SessionPicker filter instantly, clear search on first Esc, and select with Up/Down/Enter", async () => {
    const models: readonly TuiModelOption[] = [
      { vendor: "openai", label: "OpenAI", defaultModel: "gpt-5", configured: true, via: "env" },
      {
        vendor: "anthropic",
        label: "Anthropic",
        defaultModel: "claude-sonnet-4-5",
        configured: true,
        via: "env",
      },
    ];
    const onCancelModel = vi.fn();
    const mp = render(
      <ModelPicker
        theme={theme}
        options={models}
        columns={80}
        terminalRows={28}
        env={{ HOME: "/nowhere" }}
        onSelect={vi.fn()}
        onSelectModel={vi.fn()}
        onKeep={vi.fn()}
        onLogin={vi.fn()}
        onCancel={onCancelModel}
      />,
    );
    await settle();
    mp.stdin.write("claude");
    await settle();
    mp.stdin.write(ESC);
    await settle();
    expect(onCancelModel).not.toHaveBeenCalled();
    mp.stdin.write(ESC);
    await settle();
    expect(onCancelModel).toHaveBeenCalledTimes(1);
    mp.unmount();

    const sessions: readonly ChatSessionSummary[] = [
      {
        id: "chat-a",
        title: "Alpha build",
        turns: 4,
        createdAt: "2026-06-23T10:00:00Z",
        current: true,
      },
      {
        id: "chat-b",
        title: "Neon District swarm",
        turns: 12,
        createdAt: "2026-06-22T09:00:00Z",
        current: false,
      },
    ];
    const onResume = vi.fn();
    const onSessionCancel = vi.fn();
    const sp = render(
      <SessionPicker
        theme={theme}
        sessions={sessions}
        now={Date.parse("2026-06-23T12:00:00Z")}
        columns={80}
        rows={24}
        onResume={onResume}
        onCancel={onSessionCancel}
      />,
    );
    await settle();
    sp.stdin.write("neon");
    await settle();
    expect(stripAnsi(sp.lastFrame())).toContain("Neon District swarm");
    sp.stdin.write(ENTER);
    await settle();
    expect(onResume).toHaveBeenCalledWith("chat-b");
  });
});

describe("/sessions resume: smooth swarm board restoration with zero lag or stale bleed", () => {
  it("RowsBelow.forget() clears #handAt so resumed session swarm rows appear immediately after pressing Enter in /sessions", () => {
    let clock = 100_000;
    let version = 1;
    let currentJobs: readonly Job[] = [];
    const [sampleJob] = madeUpJobs("two swarms").jobs;
    const below = new RowsBelow({
      clock: () => clock,
      isBoxEmpty: () => true,
      jobs: () => ({ version, jobs: currentJobs, sum: sumOf(currentJobs) }),
    });

    below.resize({ most: 3, hasRightSide: false, opened: undefined });
    below.hand();
    below.forget();
    clock += 10;
    version += 1;
    currentJobs = [{ ...sampleJob!, startedAt: clock - 60_000, endedAt: clock - 10_000 }];
    below.tick();

    expect(below.isThere()).toBe(true);
    expect(below.rows().length).toBeGreaterThan(0);
  });

  it("useTeamBoard drops Session A open board on switch, restores Session B 12-agent swarm across transient empty transcript, and clears only on a new message", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-resume-board-"));
    dirs.push(root);
    const dirOf = (chatId: string): string =>
      toolOutputSessionDirectory(path.join(root, "tool-output"), chatId);

    const placeB: TeamLogPlace = { directory: () => dirOf("chat-B"), mask: (s) => s };
    const writerBoards = new TeamBoards(
      () => ({ text: "Build Neon District with 12 agents", at: 1_000 }),
      placeB,
    );
    writerBoards.messageBegan();
    let seq = 0;
    const makeEvt = (
      runId: string,
      kind: string,
      name: string,
      ts: number,
      data: Record<string, unknown>,
    ): SocietyBoardEvent =>
      ({
        protocol: "omega-society-tree-event/v0",
        runId,
        sequence: seq++,
        timestamp: new Date(ts).toISOString(),
        kind,
        nodeId: "root",
        metadata: { memberId: name, subtaskId: name, taskId: "task-" + name, ...data },
      }) as SocietyBoardEvent;

    for (let i = 1; i <= 12; i += 1) {
      const id = "agent-" + i;
      writerBoards.event(
        makeEvt("run-b", "agent.task.delegated", id, 1_000 + i * 10, {
          objective: "Work on module " + i,
        }),
      );
      writerBoards.event(
        makeEvt("run-b", "agent.task.completed", id, 2_000 + i * 10, {
          ok: true,
          summary: "Finished module " + i,
        }),
      );
    }
    writerBoards.messageEnded("ended", "All 12 modules built.");
    writerBoards.leaving();

    let activeChat = "chat-A";
    let msgs: readonly TuiMessage[] = [{ id: "u-live-1", role: "user", text: "Check chat A" }];
    let team!: TeamBoardHandle;

    const place: TeamLogPlace = {
      directory: () => dirOf(activeChat),
      mask: (s) => s,
    };

    function Harness({ rev }: { readonly rev: number }) {
      team = useTeamBoard({
        chat: () => activeChat,
        place,
        messages: () => msgs,
        control: undefined,
        say: () => {},
        copy: () => {},
        stopAll: () => {},
        stopLane: () => {},
      });
      return (
        <KeepsPaste.Provider value={() => {}}>
          <Box>
            <Text>
              {rev +
                ":" +
                activeChat +
                ":" +
                (team.open ? "open" : "closed") +
                ":" +
                team.boards.boards.length}
            </Text>
          </Box>
        </KeepsPaste.Provider>
      );
    }

    const ui = render(<Harness rev={1} />);
    await settle();

    team.onStatus({ busy: true });
    team.onEvent(
      makeEvt("run-a", "agent.task.delegated", "alpha", 5_000, { objective: "Working in chat A" }),
    );
    team.onEvent(
      makeEvt("run-a", "agent.task.completed", "alpha", 5_500, {
        ok: true,
        summary: "Done in chat A",
      }),
    );
    team.onStatus({ busy: false });
    team.openBoard();
    await settle();
    expect(team.open).toBe(true);
    expect(team.boards.boards).toHaveLength(1);

    activeChat = "chat-B";
    msgs = [];
    ui.rerender(<Harness rev={2} />);
    await settle();

    expect(team.open).toBe(false);
    expect(team.boards.boards).toHaveLength(0);

    team.boards.openedAgain(() => {});
    await vi.waitFor(() => expect(team.boards.fromBefore).toBeDefined());
    expect([...(team.boards.fromBefore?.current() ?? [])]).toHaveLength(12);

    ui.rerender(<Harness rev={3} />);
    await settle();
    expect(team.boards.fromBefore).toBeDefined();

    msgs = [{ id: "resumed-1", role: "user", text: "Build Neon District with 12 agents" }];
    ui.rerender(<Harness rev={4} />);
    await settle();
    expect(team.boards.fromBefore).toBeDefined();

    msgs = [...msgs, { id: "u-live-2", role: "user", text: "Now add sound effects" }];
    ui.rerender(<Harness rev={5} />);
    await settle();
    expect(team.boards.fromBefore).toBeUndefined();

    // /clear in the same chat (wish drops from u-live-2 to undefined) clears last ended team row cleanly
    team.onStatus({ busy: true });
    team.onEvent(
      makeEvt("run-b2", "agent.task.delegated", "beta", 9_000, { objective: "Add audio" }),
    );
    team.onEvent(
      makeEvt("run-b2", "agent.task.completed", "beta", 9_500, {
        ok: true,
        summary: "Audio ready",
      }),
    );
    team.onStatus({ busy: false });
    await settle();
    expect(team.boards.ofNewest).toBeDefined();
    msgs = [];
    ui.rerender(<Harness rev={6} />);
    await settle();
    expect(team.boards.ofNewest).toBeUndefined();
  });
});
