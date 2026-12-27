import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { createLivingMemoryCoordinator } from "./living-memory-bridge.js";
import {
  cleanRecalledEpisodeText,
  filterUserFacingLessons,
  isInternalVerificationLesson,
  isMemoryOverviewQuestion,
} from "./memory-recall-clean.js";
import { createChatMemoryTools } from "./memory-tools.js";
import {
  createTrajectDbBridge,
  formatPriorTrajectoriesHint,
  type TrajectorySearchHit,
} from "./trajectdb-bridge.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HARNESS_JARGON =
  "Code files were modified with no passing test, lint, or typecheck command observed after the last edit.";

describe("memory recall cleanup & TrajectDB overview recall", () => {
  it("identifies internal verification telemetry while keeping real failure lessons", () => {
    expect(isInternalVerificationLesson(HARNESS_JARGON)).toBe(true);
    expect(isInternalVerificationLesson(`missing-verification-signal: ${HARNESS_JARGON}`)).toBe(true);
    expect(isInternalVerificationLesson("diff-budget-exceeded: 1200 lines")).toBe(true);
    expect(isInternalVerificationLesson("verification-command-failed: vitest failed")).toBe(false);
    expect(isInternalVerificationLesson("Check ping frames before closing stream")).toBe(false);

    expect(
      filterUserFacingLessons([
        `missing-verification-signal: ${HARNESS_JARGON}`,
        "Drain high-water mark before resuming socket",
      ]),
    ).toEqual(["Drain high-water mark before resuming socket"]);
  });

  it("cleans legacy episode records without touching user-saved facts", () => {
    const legacyEpisode =
      `Task [completed|verify:warn]: build a realistic GTA-like game | files=neon-district/game.js,neon-district/index.html | tools=file_write,delegate_to_society | lesson: ${HARNESS_JARGON}`;
    const cleaned = cleanRecalledEpisodeText(legacyEpisode);
    expect(cleaned).toBe(
      "Past work: build a realistic GTA-like game — files: neon-district/game.js, neon-district/index.html",
    );
    expect(cleaned).not.toContain("passing test");
    expect(cleaned).not.toContain("verify:warn");
    expect(cleaned).not.toContain("tools=");

    // Real lessons on failed work stay intact
    const failedEpisode =
      "Task [failed|verify:fail]: run game physics check | files=neon-district/physics.js | lesson: vitest failed on gravity step";
    expect(cleanRecalledEpisodeText(failedEpisode)).toBe(
      "Past work (failed): run game physics check — files: neon-district/physics.js — note: vitest failed on gravity step",
    );

    // Ordinary user-saved facts stay verbatim
    expect(cleanRecalledEpisodeText("I prefer TypeScript and concise answers.")).toBe(
      "I prefer TypeScript and concise answers.",
    );
  });

  it("scrubs legacy harness jargon when formatting TrajectDB prior trajectories", () => {
    const hits: TrajectorySearchHit[] = [
      {
        record: {
          id: "trj-neon-1",
          workspace: "/home/dev",
          goal: "Build a realistic AAA GTA-like game in neon-district",
          model: "gpt-6.3-astra",
          toolsUsed: ["file_write", "delegate_to_society"],
          filesChanged: ["neon-district/game.js", "neon-district/index.html"],
          verifyVerdict: "warn",
          status: "completed",
          lessons: [`missing-verification-signal: ${HARNESS_JARGON}`],
          tokens: { input: 1000, output: 500 },
          costUsd: 0.01,
          durationMs: 2500,
          timestamp: "2026-12-27T18:00:00Z",
        },
        score: 2.5,
        sameWorkspace: true,
        source: "local",
      },
    ];
    const hint = formatPriorTrajectoriesHint(hits);
    expect(hint).toBeDefined();
    expect(hint!).toContain("neon-district/game.js");
    expect(hint!).not.toContain("missing-verification-signal");
    expect(hint!).not.toContain("no passing test");
    expect(hint!).not.toContain("lesson=");
  });

  it("recalls recent workspace work cleanly from TrajectDB when asked \"what do you remember\"", async () => {
    expect(isMemoryOverviewQuestion("what do you remember")).toBe(true);
    expect(isMemoryOverviewQuestion("what do you remember?")).toBe(true);
    expect(isMemoryOverviewQuestion("What do you know about me?")).toBe(true);
    expect(isMemoryOverviewQuestion("Fix the physics collision bug")).toBe(false);

    const root = mkdtempSync(path.join(tmpdir(), "omega-tdb-overview-"));
    dirs.push(root);
    const storePath = path.join(root, "trajectories.jsonl");
    const ws = path.join(root, "home");
    const bridge = createTrajectDbBridge({
      workspaceRoot: ws,
      storePath,
      autoDetect: false,
      env: { OMEGA_HOME: root },
    });
    await bridge.recordTurn({
      workspace: ws,
      goal: "Build a realistic GTA-like game in neon-district",
      model: "gpt-6.3-astra",
      toolsUsed: ["delegate_to_society", "file_write"],
      filesChanged: ["neon-district/game.js", "neon-district/index.html"],
      verifyVerdict: "warn",
      status: "completed",
      lessons: [`missing-verification-signal: ${HARNESS_JARGON}`],
    });

    const recalled = await bridge.recallForPrompt("what do you remember", { workspace: ws });
    expect(recalled.hits).toHaveLength(1);
    expect(recalled.hits[0]!.record.goal).toContain("neon-district");
    expect(recalled.hint).toBeDefined();
    expect(recalled.hint!).toContain("neon-district/game.js");
    expect(recalled.hint!).not.toContain("no passing test");
    expect(recalled.hint!).not.toContain("missing-verification-signal");
  });

  it("keeps recall tool output clean for episodes and verbatim for user facts", async () => {
    const memory = new InMemoryMemoryStore();
    const dreamDir = mkdtempSync(path.join(tmpdir(), "omega-mem-clean-"));
    dirs.push(dreamDir);
    const coordinator = createLivingMemoryCoordinator({
      memory,
      projectId: "proj-neon",
      agentId: "omega-chat",
      dreamStateDir: dreamDir,
    });
    await coordinator.captureTaskEpisode({
      goal: "Build neon-district game",
      status: "completed",
      verifyVerdict: "warn",
      toolsUsed: ["file_write"],
      filesChanged: ["neon-district/game.js"],
      lessons: [HARNESS_JARGON],
      sessionId: "s-1",
    });
    // Also inject a legacy 1.15.3 episode directly to verify read-time scrubbing
    await memory.put({
      scope: "workspace",
      workspaceId: "proj-neon",
      agentId: "omega-chat",
      content: `Task [completed|verify:warn]: Upgrade neon-district physics | files=neon-district/physics.js | tools=file_edit | lesson: ${HARNESS_JARGON}`,
      tags: ["episode", "task-outcome"],
      importance: 0.5,
    });
    await memory.put({
      scope: "workspace",
      workspaceId: "proj-neon",
      agentId: "omega-chat",
      content: "Owner prefers realistic 3D graphics in neon-district.",
      tags: ["user-fact"],
      importance: 0.9,
    });

    const tools = createChatMemoryTools({
      memory,
      workspaceId: "proj-neon",
      agentId: "omega-chat",
      getSessionId: () => "s-2",
    });
    const recallTool = tools.find((t) => t.name === "recall")!;
    const out = (await recallTool.execute({ query: "neon-district" }, {} as never)) as {
      ok: boolean;
      memories: string[];
    };
    expect(out.ok).toBe(true);
    expect(out.memories.join("\n")).toContain("Owner prefers realistic 3D graphics in neon-district.");
    expect(out.memories.join("\n")).not.toContain("no passing test");
    expect(out.memories.join("\n")).not.toContain("verify:warn");

    const episodes = await coordinator.recallTaskEpisodes("Build neon-district game physics");
    expect(episodes.hint).toBeDefined();
    expect(episodes.hint!).not.toContain("no passing test");
    expect(episodes.hint!).not.toContain("verify:warn");
  });

  it("preserves full user notes longer than 140 chars in TrajectDB recall without premature truncation", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-recall-long-"));
    dirs.push(dir);
    const bridge = createTrajectDbBridge({
      workspaceRoot: dir,
      storePath: path.join(dir, "trajectories.jsonl"),
      autoDetect: false,
      persistConfig: false,
    });
    const longGoal = "My cousin Marek runs a pierogi food truck in Cork, Ireland every weekend near Marina Market and also caters private events on Thursday nights — remember his Cork phone and tax residency details for our bookkeeping.";
    await bridge.recordTurn({
      workspace: dir,
      model: "gpt-5",
      goal: longGoal,
      status: "completed",
      toolsUsed: ["remember"],
      filesChanged: [],
      verifyVerdict: "skipped",
      lessons: [],
    });
    const recalled = await bridge.recallForPrompt("What do you remember about my cousin Marek food truck in Cork?");
    expect(recalled.hint).toContain("Marina Market");
    expect(recalled.hint).toContain("bookkeeping");
  });

  it("recall returns an honest folder-scope note directing to session_search when 0 facts match", async () => {
    const memory = new InMemoryMemoryStore();
    const recall = createChatMemoryTools({ memory, workspaceId: "ws-bank-papers", agentId: "omega-chat" }).find((t) => t.name === "recall")!;
    const out = (await recall.execute({ query: "Cork pierogi food truck" }, {} as never)) as { found: number; note?: string };
    expect(out.found).toBe(0);
    expect(out.note).toContain("session_search");
  });
});
