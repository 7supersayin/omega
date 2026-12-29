import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRetryingModelProvider, type ModelProvider, type ModelRequest } from "@omega/core";
import { createChatActiveTurnActivity } from "../active-turn-activity.js";
import { modelSigns, noteHeldRequests, type ModelSigns } from "../held-request.js";
import { describeLiveActivity, fitLiveActivity } from "./live-activity.js";
import { createRunTally, type RunTally } from "./run-status.js";

const NOON = new Date(2026, 11, 28, 12, 0, 0).getTime();

describe("clean waiting words across full-screen, below-box, and line chat", () => {
  let tally: RunTally | undefined;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
    });
    vi.setSystemTime(NOON);
    tally = undefined;
  });

  afterEach(() => {
    tally?.dispose();
    vi.useRealTimers();
  });

  it("full-screen chat: clean single line during think/wait, zero premature 30s row, quiet 3m sentence", () => {
    let signs: ModelSigns | undefined;
    let notice: string | undefined;
    tally = createRunTally({
      modelName: () => "Opus 5.6",
      signs: () => signs,
      model: () => ({
        tone: "working",
        phase: "thinking",
        elapsed: "1s",
        hint: "",
        ...(notice === undefined ? {} : { notice }),
      }),
    });
    tally.fitTo({ columns: 100, rows: 40, calm: false, key: true });
    const row = () => tally!.getSnapshot().rows.find((r) => r.first)?.text ?? "";
    const below = () => {
      const rows = tally!.getSnapshot().rows;
      return rows.at(-1)?.first ? "" : (rows.at(-1)?.text ?? "");
    };

    // 1. Waiting without thinking signal: never claims "is thinking", never shows premature 30s advice
    tally.asked("build a realistic 3D game");
    tally.status({ busy: true, statusLabel: "thinking" });
    signs = { askedAt: NOON, thinks: false };
    notice = "no data for 30s";
    vi.advanceTimersByTime(30_000);
    expect(row()).toBe("Waiting for Opus 5.6 · 30s · Esc stops");
    expect(row()).not.toContain("is thinking");
    expect(below()).toBe("");
    expect(below()).not.toContain("Nothing has come back yet");
    expect(below()).not.toContain("Up and Enter");

    // 2. At 1m 40s with thinks=true: single clean thinking line, empty row below
    signs = { askedAt: NOON, thinks: true, lastAt: NOON };
    notice = "no data for 1m 40s";
    vi.advanceTimersByTime(70_000);
    expect(row()).toBe("Opus 5.6 is thinking · 1m 40s · Esc stops");
    expect(below()).toBe("");

    // 3. At 2m 59s: still empty below
    vi.advanceTimersByTime(79_000);
    expect(below()).toBe("");

    // 4. At 3m 00s: one quiet sentence
    vi.advanceTimersByTime(1_000);
    // Q4: live row omits duplicate "Esc stops" once the 3-minute sentence shows it below.
    expect(row()).toBe("Opus 5.6 is thinking · 3m 00s");
    expect(below()).toBe("A long thought can take minutes. Esc stops.");

    // 5. When Esc has another job, omit "Esc stops."
    tally.fitTo({ columns: 100, rows: 40, calm: false, key: true, escIsTaken: true });
    expect(below()).toBe("A long thought can take minutes.");
    tally.fitTo({ columns: 100, rows: 40, calm: false, key: true, escIsTaken: false });

    // 6. Mid-answer silence still reassures that written text stays on Esc
    tally.delta("Here is the plan: ");
    notice = "no data for 15s";
    vi.advanceTimersByTime(15_000);
    expect(below()).toBe("What is written stays when you press Esc");
  });

  it("below-box: clean thinking/waiting line under 3m (no premature 30s stall hint) and quiet 3m sentence", () => {
    let signs: ModelSigns | undefined;
    tally = createRunTally({
      modelName: () => "Opus 5.6",
      signs: () => signs,
      model: () => ({ tone: "working", phase: "thinking", elapsed: "1s", hint: "" }),
    });
    tally.fitTo({ columns: 100, rows: 40, calm: false, key: true });
    tally.asked("explain");
    tally.status({ busy: true, statusLabel: "thinking" });
    signs = { askedAt: NOON, thinks: false };

    vi.advanceTimersByTime(40_000);
    const about40 = tally.aboutModel(100);
    expect(about40).toBe("Waiting for Opus 5.6");
    const view40 = describeLiveActivity({
      aboutModel: about40!,
      awaitsFirstWord: tally.awaitsFirstWord(),
      now: NOON + 40_000,
      busySince: NOON,
      lastDataAt: NOON,
      statusLabel: "thinking",
      labelSince: NOON,
      tools: [],
      answerStreaming: false,
      outputChars: 0,
    });
    expect(view40.tone).not.toBe("stalled");
    expect(view40.hint).not.toContain("↑ to resend");

    signs = { askedAt: NOON, thinks: true, lastAt: NOON };
    vi.advanceTimersByTime(60_000); // 1m 40s
    expect(tally.aboutModel(100)).toBe("Opus 5.6 is thinking");

    vi.advanceTimersByTime(80_000); // 3m 00s
    const view180 = describeLiveActivity({
      aboutModel: tally.aboutModel(100)!,
      awaitsFirstWord: tally.awaitsFirstWord(),
      now: NOON + 180_000,
      busySince: NOON,
      lastDataAt: NOON,
      statusLabel: "thinking",
      labelSince: NOON,
      tools: [],
      answerStreaming: false,
      outputChars: 0,
    });
    const rendered = fitLiveActivity(view180, 120)
      .map((s) => s.text)
      .join("");
    expect(rendered).toContain("Opus 5.6 is thinking");
    expect(rendered).toContain("A long thought can take minutes. Esc stops.");
  });

  it("line chat: clean thinking/waiting words under 3m and exact quiet sentence at 3m", async () => {
    let nextEvent: (event: object) => void = () => undefined;
    const provider = {
      id: "anthropic",
      supports: ["text"],
      generate: async () => ({ content: "" }),
      stream: async function* () {
        for (;;) yield await new Promise<object>((resolve) => (nextEvent = resolve));
      },
    } as unknown as ModelProvider;
    const events = noteHeldRequests(
      createRetryingModelProvider(provider),
      () => true,
      () => "anthropic",
    ).stream!({ agent: { id: "chat" }, messages: [], tools: [] } as unknown as ModelRequest)[
      Symbol.asyncIterator
    ]();

    let latestLine = "";
    const io = {
      stdout: {
        isTTY: true,
        columns: 140,
        write: (text: string) => {
          if (text.trim() !== "") latestLine = text;
          return true;
        },
      },
      env: { NO_COLOR: "1" },
    };
    const activity = createChatActiveTurnActivity({
      io: io as never,
      enabled: true,
      turn: 1,
      model: "Opus 5.6",
      maxAttempts: 1,
      interruptHint: "Esc stops",
      getQueueSnapshot: () =>
        ({ totals: { nextTurnInputs: 0, afterTurnCommands: 0, loopCommands: 0 } }) as never,
    });
    activity.start();
    activity.set({ phase: "thinking", attempt: 1, detail: "generating" });
    void events.next();
    await vi.advanceTimersByTimeAsync(1_000);

    // Waiting without thinking signal at 30s: should NOT say "generating" or "is thinking"
    await vi.advanceTimersByTimeAsync(29_000);
    expect(latestLine).toContain("Waiting for Opus 5.6");
    expect(latestLine).not.toContain("generating");
    expect(latestLine).not.toContain("is thinking");

    // Receive thinking block at 31s
    nextEvent({
      kind: "model.stream.raw",
      raw: { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
    });
    await vi.advanceTimersByTimeAsync(0);
    void events.next();
    await vi.advanceTimersByTimeAsync(69_000); // 100s total, 69s since thinking sign
    expect(latestLine).toContain("Opus 5.6 is thinking");
    expect(latestLine).not.toContain("nothing more comes");

    // Advance past 3m of silence since last sign (180s after t=31s -> t=211s)
    await vi.advanceTimersByTimeAsync(112_000);
    expect(latestLine).toContain("A long thought can take minutes. Esc stops.");
    activity.stop();
  });

  it("clears stale Preparing the next step when a new request begins or the model starts thinking", () => {
    let signs: ModelSigns | undefined;
    let thinks = false;
    tally = createRunTally({
      modelName: () => "Opus 5.6",
      signs: () => signs,
      model: () => ({
        tone: "working",
        phase: "thinking",
        elapsed: "1s",
        hint: "",
        ...(thinks ? { thinks: true as const } : {}),
      }),
    });
    tally.fitTo({ columns: 100, rows: 40, calm: false, key: true });
    const row = () => tally!.getSnapshot().rows.find((r) => r.first)?.text ?? "";

    tally.asked("build a game");
    tally.status({ busy: true, statusLabel: "thinking" });
    signs = { askedAt: NOON, thinks: false };

    // Request 1 starts writing a tool call (shows Preparing the next step while active)
    tally.writing({ id: 1, name: "delegate_to_society", chars: 200 });
    vi.advanceTimersByTime(2_000);
    expect(row()).toContain("Preparing the next step");

    // Request 2 starts later (new signs.askedAt > call.since) even if writing(undefined) was missed
    vi.advanceTimersByTime(10_000);
    signs = { askedAt: NOON + 12_000, thinks: false };
    vi.advanceTimersByTime(30_000);
    expect(row()).toBe("Waiting for Opus 5.6 · 42s · Esc stops");
    expect(row()).not.toContain("Preparing the next step");

    // Request 2 reports thinking
    thinks = true;
    signs = { askedAt: NOON + 12_000, thinks: true, lastAt: NOON + 42_000 };
    vi.advanceTimersByTime(20_000);
    expect(row()).toBe("Opus 5.6 is thinking · 1m 02s · Esc stops");
    expect(row()).not.toContain("Preparing the next step");

    // Stale tool call with no new deltas for >= 15s while thinking also yields to thinking
    tally.writing({ id: 2, name: "delegate_to_society", chars: 120 });
    vi.advanceTimersByTime(2_000);
    expect(row()).toContain("Preparing the next step");
    vi.advanceTimersByTime(20_000);
    expect(row()).toBe("Opus 5.6 is thinking · 1m 24s · Esc stops");
  });

  it("stays calm across a 21s pause during streaming instead of flashing No new words", () => {
    const signs: ModelSigns = { askedAt: NOON, thinks: false, begun: true, lastAt: NOON };
    tally = createRunTally({
      modelName: () => "Opus 5.6",
      signs: () => signs,
      model: () => ({ tone: "working", phase: "writing", elapsed: "21s", hint: "" }),
    });
    tally.fitTo({ columns: 100, rows: 40, calm: false, key: true });
    const row = () => tally!.getSnapshot().rows.find((r) => r.first)?.text ?? "";

    tally.asked("write the browser engine");
    tally.status({ busy: true, statusLabel: "writing" });
    tally.delta("Building the layout tree now ");
    vi.advanceTimersByTime(21_000);
    expect(row()).toBe("Writing · 21s · Esc stops");
    expect(row()).not.toContain("No new words");

    vi.advanceTimersByTime(40_000); // 61s pause
    expect(row()).toBe("No new words for 1m 01s, still waiting for the rest · Esc stops");
  });
});
