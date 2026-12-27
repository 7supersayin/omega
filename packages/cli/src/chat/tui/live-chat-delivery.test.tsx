import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createTuiTurnQueue, type TuiTurnQueue } from "./turn-queue.js";
import {
  createSteerRegistry,
  formatSteerIdleNotice,
  formatSteerRegisteredReceipt,
  type SteerTarget,
  type TuiSteerAck,
} from "../steer-delivery.js";
import { applyTuiEvent, initialTuiState } from "./state.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

vi.mock("../reusable-login.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reusable-login.js")>()),
  detectReusableLogins: () => [],
  detectReusableLoginEntries: () => [],
}));

const { render, cleanup } = createTrackedInkRenderer();
afterEach(() => {
  cleanup();
});

const READY_STATUS: TuiStatus = {
  model: "claude-opus-4-8",
  branch: "main",
  sandbox: true,
  turn: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  busy: false,
  statusLabel: "ready",
} as TuiStatus;

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/gu, "");
}

function createHarnessController(
  turnQueue: TuiTurnQueue,
  options: { readonly steerable?: () => boolean } = {},
) {
  let handlers: TuiEventHandlers | undefined;
  let busy = false;
  const submitted: string[] = [];
  const registry = createSteerRegistry();
  const canSteer = (): boolean => busy && (options.steerable?.() ?? true);

  const register = (
    target: SteerTarget,
    text: string,
    display?: string,
    echoId?: string,
  ): TuiSteerAck => {
    const body = text.trim();
    if (body.length === 0 || !canSteer()) {
      return { registered: false, receipt: formatSteerIdleNotice() };
    }
    registry.register({
      ownerId: 1,
      text: body,
      ...(display !== undefined ? { display } : {}),
      ...(echoId !== undefined ? { echoId } : {}),
      target,
      nowMs: Date.now(),
    });
    return { registered: true, receipt: formatSteerRegisteredReceipt(target) };
  };

  const controller = {
    turnQueue,
    start(h: TuiEventHandlers) {
      handlers = h;
      h.onStatus({ statusLabel: "ready", busy: false });
    },
    submit(text: string) {
      submitted.push(text);
      busy = true;
      handlers?.onStatus({ busy: true, statusLabel: "agent working" });
    },
    interrupt() {
      busy = false;
      handlers?.onStatus({ busy: false, statusLabel: "interrupted" });
    },
    resolveApproval() {},
    stop() {},
    steer: (text: string, display?: string, echoId?: string) =>
      register({ kind: "turn" }, text, display, echoId),
    steerMember: (role: string, text: string, display?: string, echoId?: string) =>
      register({ kind: "society", role }, text, display, echoId),
    canSteerNow: canSteer,
    takePendingSteers: () => registry.flush().map((item) => item.text),
    takePendingSteerRecords: () => registry.flush(),
  } as unknown as ChatTuiController;

  return {
    controller,
    submitted,
    registry,
    handlers: () => handlers,
    deliverSteers() {
      const taken = registry.deliverTurnBoundary(1);
      for (const delivery of taken) {
        if (delivery.steer.echoId !== undefined) {
          handlers?.onLocalEchoUpdate?.(delivery.steer.echoId, "delivered");
        }
      }
      return taken;
    },
    settleTurn(reply: string) {
      busy = false;
      handlers?.onStreamDelta(reply);
      handlers?.onStreamEnd();
      handlers?.onStatus({ busy: false, statusLabel: "ready", settledTurn: true });
    },
  };
}

const tick = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("Live busy chat message delivery (Section 3.1)", () => {
  it("Enter while busy echoes immediately with `waits` and drains once without double echo", async () => {
    const queue = createTuiTurnQueue();
    const harness = createHarnessController(queue);
    const app = render(
      <ChatApp controller={harness.controller} initialStatus={READY_STATUS} fullscreen />,
    );
    await tick();

    // Turn 1 starts and holds busy.
    app.stdin.write("build neon district");
    await tick();
    app.stdin.write("\r");
    await vi.waitFor(() => expect(harness.submitted).toEqual(["build neon district"]));

    // Enter while busy: message appears in transcript IMMEDIATELY with quiet `waits` label.
    app.stdin.write("why did few failed?");
    await tick();
    app.stdin.write("\r");
    await vi.waitFor(() => {
      const frame = stripAnsi(app.lastFrame() ?? "");
      expect(frame).toContain("why did few failed?");
      expect(frame).toContain("waits");
    });
    expect(harness.submitted).toEqual(["build neon district"]);

    // Turn 1 settles -> queued turn drains ONCE, clears `waits`, NEVER double-echoes.
    harness.settleTurn("Started the team.");
    await vi.waitFor(() => expect(harness.submitted).toEqual(["build neon district", "why did few failed?"]));
    await tick(60);

    const frameAfter = stripAnsi(app.lastFrame() ?? "");
    const matches = frameAfter.match(/why did few failed\?/gu) ?? [];
    expect(matches).toHaveLength(1);
    expect(frameAfter).not.toContain("waits");
  });

  it("Ctrl+S while busy echoes user words immediately with `Omega has it` and clears on steer delivery", async () => {
    const queue = createTuiTurnQueue();
    const harness = createHarnessController(queue, { steerable: () => true });
    const app = render(
      <ChatApp controller={harness.controller} initialStatus={READY_STATUS} fullscreen />,
    );
    await tick();

    app.stdin.write("start work");
    await tick();
    app.stdin.write("\r");
    await vi.waitFor(() => expect(harness.submitted).toEqual(["start work"]));

    // Ctrl+S while busy: user words MUST appear in transcript immediately with `Omega has it`.
    app.stdin.write("focus on physics and tell me status");
    await tick();
    app.stdin.write("\x13"); // Ctrl+S
    await vi.waitFor(() => {
      const frame = stripAnsi(app.lastFrame() ?? "");
      expect(frame).toContain("focus on physics and tell me status");
      expect(frame).toContain("Omega has it");
    });

    // Deliver steer -> label clears, user words remain in transcript (never lost!).
    const delivered = harness.deliverSteers();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.steer.text).toBe("focus on physics and tell me status");
    await vi.waitFor(() => {
      const frame = stripAnsi(app.lastFrame() ?? "");
      expect(frame).toContain("focus on physics and tell me status");
      expect(frame).not.toContain("Omega has it");
    });
  });

  it("Ctrl+S with empty composer promotes queued row in place without duplicating it", async () => {
    const queue = createTuiTurnQueue();
    const harness = createHarnessController(queue, { steerable: () => true });
    const app = render(
      <ChatApp controller={harness.controller} initialStatus={READY_STATUS} fullscreen />,
    );
    await tick();

    app.stdin.write("first turn");
    await tick();
    app.stdin.write("\r");
    await vi.waitFor(() => expect(harness.submitted).toEqual(["first turn"]));

    // Queue via Enter -> echoed once with `waits`.
    app.stdin.write("check weather module");
    await tick();
    app.stdin.write("\r");
    await vi.waitFor(() => {
      const frame = stripAnsi(app.lastFrame() ?? "");
      expect(frame).toContain("check weather module");
      expect(frame).toContain("waits");
    });

    // Ctrl+S on empty composer -> promotes the SAME row to `Omega has it`, no duplicate row!
    app.stdin.write("\x13");
    await vi.waitFor(() => {
      const frame = stripAnsi(app.lastFrame() ?? "");
      expect(frame).toContain("Omega has it");
      expect(frame).not.toContain("waits");
    });
    const frame = stripAnsi(app.lastFrame() ?? "");
    expect(frame.match(/check weather module/gu) ?? []).toHaveLength(1);
    expect(queue.size()).toBe(0);
  });

  it("Ctrl+S while non-steerable falls back honestly to `waits` with a single user row", async () => {
    const queue = createTuiTurnQueue();
    const harness = createHarnessController(queue, { steerable: () => false });
    const app = render(
      <ChatApp controller={harness.controller} initialStatus={READY_STATUS} fullscreen />,
    );
    await tick();

    app.stdin.write("run shell");
    await tick();
    app.stdin.write("\r");
    await vi.waitFor(() => expect(harness.submitted).toEqual(["run shell"]));

    app.stdin.write("after shell finishes");
    await tick();
    app.stdin.write("\x13");
    await vi.waitFor(() => {
      const frame = stripAnsi(app.lastFrame() ?? "");
      expect(frame).toContain("after shell finishes");
      expect(frame).toContain("waits");
    });
    expect(queue.size()).toBe(1);
    harness.settleTurn("Done.");
    await vi.waitFor(() =>
      expect(harness.submitted).toEqual(["run shell", "after shell finishes"]),
    );
    await tick(60);
    const frameAfter = stripAnsi(app.lastFrame() ?? "");
    expect(frameAfter.match(/after shell finishes/gu) ?? []).toHaveLength(1);
    expect(frameAfter).not.toContain("waits");
  });

  it("Esc before delivery marks queued and undelivered steer rows `back in the box` and restores composer", async () => {
    const queue = createTuiTurnQueue();
    const harness = createHarnessController(queue, { steerable: () => true });
    const app = render(
      <ChatApp controller={harness.controller} initialStatus={READY_STATUS} fullscreen />,
    );
    await tick();

    app.stdin.write("slow work");
    await tick();
    app.stdin.write("\r");
    await vi.waitFor(() => expect(harness.submitted).toEqual(["slow work"]));

    // Queue a message with Enter (`waits`), then steer another with Ctrl+S (`Omega has it`).
    app.stdin.write("queued question");
    await tick();
    app.stdin.write("\r");
    await vi.waitFor(() => expect(stripAnsi(app.lastFrame() ?? "")).toContain("waits"));

    app.stdin.write("steered note");
    await tick();
    app.stdin.write("\x13");
    await vi.waitFor(() => expect(stripAnsi(app.lastFrame() ?? "")).toContain("Omega has it"));

    // Esc interrupts and flushes both back to composer; transcript marks them `back in the box`.
    app.stdin.write("\x1b");
    await vi.waitFor(() => {
      const frame = stripAnsi(app.lastFrame() ?? "");
      expect(frame).toContain("back in the box");
      expect(frame).not.toContain("waits");
      expect(frame).not.toContain("Omega has it");
    });
    expect(queue.size()).toBe(0);
    expect(harness.submitted).toEqual(["slow work"]);
  });

  it("reducer keeps stable row id on updateLocalEcho (no duplicate row, compatible with scrolled-up New message)", () => {
    let state = initialTuiState(READY_STATUS);
    state = applyTuiEvent(state, {
      type: "localEcho",
      text: "why did few failed?",
      echoId: "echo-1",
      delivery: "waiting",
    });
    expect(state.messages).toHaveLength(1);
    const originalId = state.messages[0]!.id;
    expect(state.messages[0]!.delivery).toBe("waiting");

    // Same echoId via localEcho updates in place (idempotent).
    state = applyTuiEvent(state, {
      type: "localEcho",
      text: "why did few failed?",
      echoId: "echo-1",
      delivery: "steering",
      steered: true,
    });
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.id).toBe(originalId);
    expect(state.messages[0]!.delivery).toBe("steering");
    expect(state.messages[0]!.steered).toBe(true);

    // updateLocalEcho transitions to delivered in place, preserving id.
    const rewritesBefore = state.rowRewrites;
    state = applyTuiEvent(state, {
      type: "updateLocalEcho",
      echoId: "echo-1",
      delivery: "delivered",
    });
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.id).toBe(originalId);
    expect(state.messages[0]!.delivery).toBe("delivered");
    expect(state.rowRewrites).toBe(rewritesBefore + 1);

    // Subsequent assistant reply lands as a brand-new role:"assistant" message (triggers New message when scrolled up).
    state = applyTuiEvent(state, { type: "streamDelta", text: "police.js and weather.js hit a rate limit." });
    state = applyTuiEvent(state, { type: "streamEnd" });
    expect(state.messages).toHaveLength(2);
    expect(state.messages[1]!.role).toBe("assistant");
    expect(state.messages[1]!.text).toContain("police.js");
  });
});
