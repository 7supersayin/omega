/**
 * Real-time subagent cost rollup in the bottom-right footer (`StatusBar` reading `status.usedUsd`),
 * and exact total cost after swarm completion + session reload with zero double-counting.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { StatusBar } from "./components/StatusBar.js";
import { createLiveTuiController } from "./live-controller.js";
import { openSwarmChat, type SwarmChat, swarmCall } from "./swarm-chat.test-helper.js";
import { defaultTuiTheme } from "./theme.js";
import type { TuiMessage, TuiStatus } from "./types.js";

const FIRST = ["read cart.js", "read tax.js"] as const;
const CHECKOUT = swarmCall("call-1", "make the checkout fast", [...FIRST]);

function statusBarText(status: Partial<TuiStatus>): string {
  const full: TuiStatus = {
    model: "gpt-4o-mini",
    sandbox: false,
    turn: 1,
    inputTokens: status.inputTokens ?? 0,
    outputTokens: status.outputTokens ?? 0,
    costUsd: status.costUsd ?? 0,
    costPriced: status.costPriced ?? true,
    bgTasks: 0,
    busy: status.busy ?? false,
    statusLabel: status.statusLabel ?? "ready",
    ...(status.usedTokens !== undefined ? { usedTokens: status.usedTokens } : {}),
    ...(status.usedUsd !== undefined ? { usedUsd: status.usedUsd } : {}),
    ...(status.usedUsdIsPart !== undefined ? { usedUsdIsPart: status.usedUsdIsPart } : {}),
  };
  const { lastFrame, unmount } = render(
    <StatusBar theme={defaultTuiTheme} status={full} columns={120} />,
  );
  const frame = stripVTControlCharacters(lastFrame() ?? "");
  unmount();
  return frame;
}

async function readCostJson(chat: SwarmChat): Promise<{
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly usd?: number;
  readonly priced: boolean;
}> {
  const floor = chat.messages.length;
  chat.controller.dispatchSlash!("/cost --json");
  await vi.waitFor(
    () => {
      expect(chat.messages.slice(floor).some((m) => m.text.includes("omega-chat-cost/v0"))).toBe(
        true,
      );
    },
    { timeout: 15_000 },
  );
  const line = chat.messages
    .slice(floor)
    .flatMap((m) => m.text.split("\n"))
    .find((l) => l.includes("omega-chat-cost/v0"))!;
  return (
    JSON.parse(line) as {
      readonly cost: {
        readonly inputTokens: number;
        readonly outputTokens: number;
        readonly usd: number;
        readonly priced: boolean;
      };
    }
  ).cost;
}

describe("real-time subagent cost rollup in the TUI footer", () => {
  let chat: SwarmChat | undefined;
  let workspaceToClean: string | undefined;

  afterEach(async () => {
    if (chat !== undefined) {
      await chat.close();
      chat = undefined;
      workspaceToClean = undefined;
    } else if (workspaceToClean !== undefined) {
      const reopened = await openSwarmChat({
        reopen: workspaceToClean,
        replies: [],
        hasMoneyLimit: true,
      });
      await reopened.close();
      workspaceToClean = undefined;
    }
  });

  it("updates footer usedUsd immediately while subagents run and stays exact after completion and session reload", async () => {
    // 100k input + 20k output tokens per subagent makes each subagent call clearly visible in `$0.0x` footer formatting.
    const bigUsage = { inputTokens: 100_000, outputTokens: 20_000 };
    chat = await openSwarmChat({
      hasMoneyLimit: true,
      replies: [
        { calls: [CHECKOUT] },
        { text: "Swarm is running." },
        { text: "Both checkout agents finished." },
      ],
      member: (_request, goal) => ({
        after: goal,
        content: `${goal}: checked src/a.js`,
        usage: bigUsage,
      }),
    });
    workspaceToClean = chat.workspace;

    chat.send("check checkout performance");
    await chat.until(
      () => chat!.atWork(FIRST[0]) && chat!.atWork(FIRST[1]) && chat!.status.busy === false,
    );

    const beforeSubagentsUsd = chat.status.usedUsd ?? 0;
    const beforeSubagentsTokens = chat.status.usedTokens ?? 0;
    expect(beforeSubagentsUsd).toBeGreaterThan(0);
    expect(beforeSubagentsTokens).toBeGreaterThan(0);
    const footerBefore = statusBarText(chat.status);
    expect(footerBefore).toMatch(/\$\d+\.\d{2}/u);

    // Release ONLY the first subagent while the second subagent remains active in the swarm.
    chat.release(FIRST[0]);
    await chat.until(
      () =>
        (chat!.status.usedTokens ?? 0) >= beforeSubagentsTokens + 120_000 &&
        (chat!.status.usedUsd ?? 0) > beforeSubagentsUsd,
    );
    expect(chat.atWork(FIRST[1]), "second subagent is still running mid-swarm").toBe(true);
    const midSwarmUsd = chat.status.usedUsd!;
    expect(midSwarmUsd).toBeGreaterThan(beforeSubagentsUsd + 0.02);
    // Footer immediately renders the higher live dollar figure while the swarm is still running.
    const footerMid = statusBarText(chat.status);
    expect(footerMid).toContain(`$${midSwarmUsd.toFixed(2)}`);
    expect(footerMid).not.toBe(footerBefore);

    // Release the second subagent and wait for the follow-up turn to settle completely.
    chat.release(FIRST[1]);
    await chat.until(
      () =>
        chat!.answers().includes("Both checkout agents finished.") && chat!.status.busy === false,
    );
    await new Promise((resolve) => setTimeout(resolve, 150));

    const settledUsd = chat.status.usedUsd!;
    const settledTokens = chat.status.usedTokens!;
    const costBeforeClose = await readCostJson(chat);

    // Exact parity between footer usedUsd/usedTokens, status.costUsd, and canonical /cost ledger — zero double-counting.
    expect(settledUsd).toBeGreaterThan(midSwarmUsd + 0.02);
    expect(settledUsd).toBeCloseTo(chat.status.costUsd!, 8);
    expect(Number(settledUsd.toFixed(4))).toBeCloseTo(costBeforeClose.usd ?? 0, 4);
    expect(settledTokens).toBe(costBeforeClose.inputTokens + costBeforeClose.outputTokens);

    // Close and reopen the saved session from disk: footer totals must reload identically (zero drift / double-count).
    const workspace = chat.workspace;
    await chat.close({ keep: true });
    chat = undefined;

    const reopened = await openSwarmChat({
      reopen: workspace,
      hasMoneyLimit: true,
      replies: [{ text: "Session resumed cleanly." }],
    });
    chat = reopened;

    expect(reopened.status.usedUsd).toBeCloseTo(settledUsd, 8);
    expect(reopened.status.usedTokens).toBe(settledTokens);
    const footerReopened = statusBarText(reopened.status);
    expect(footerReopened).toContain(`$${settledUsd.toFixed(2)}`);

    // One more foreground turn after resume increments by that turn alone, matching /cost exactly.
    reopened.send("follow up");
    await reopened.until(
      () =>
        reopened.answers().includes("Session resumed cleanly.") && reopened.status.busy === false,
    );
    const costAfterResumeTurn = await readCostJson(reopened);
    expect(reopened.status.usedUsd).toBeCloseTo(reopened.status.costUsd!, 8);
    expect(Number(reopened.status.usedUsd!.toFixed(4))).toBeCloseTo(
      costAfterResumeTurn.usd ?? 0,
      4,
    );
    expect(reopened.status.usedTokens).toBe(
      costAfterResumeTurn.inputTokens + costAfterResumeTurn.outputTokens,
    );
    expect(costAfterResumeTurn.inputTokens + costAfterResumeTurn.outputTokens).toBe(
      settledTokens + 110,
    );
  }, 60_000);

  it("drops late spend callbacks from pre-/new subagents so old usage and cost never leak into a fresh session", async () => {
    const bigUsage = { inputTokens: 100_000, outputTokens: 20_000 };
    chat = await openSwarmChat({
      hasMoneyLimit: true,
      replies: [
        { calls: [CHECKOUT] },
        { text: "Swarm is running." },
        { text: "Fresh session reply." },
      ],
      member: (_request, goal) => ({
        after: goal,
        content: `${goal}: checked src/a.js`,
        usage: bigUsage,
      }),
    });
    workspaceToClean = chat.workspace;

    chat.send("check checkout performance");
    await chat.until(
      () => chat!.atWork(FIRST[0]) && chat!.atWork(FIRST[1]) && chat!.status.busy === false,
    );

    // Release subagent 1 so session 1 accumulates real cost and tokens.
    chat.release(FIRST[0]);
    await chat.until(
      () => (chat!.status.usedTokens ?? 0) >= 120_000 && (chat!.status.usedUsd ?? 0) > 0.02,
    );
    expect(chat.atWork(FIRST[1]), "second subagent is still running before /new").toBe(true);

    // Reset into a fresh session via /new while subagent 2 from the old session is still in flight.
    const msgFloor = chat.messages.length;
    chat.controller.dispatchSlash!("/new");
    await vi.waitFor(
      () => {
        expect(chat!.status.usedTokens).toBe(0);
        expect(chat!.status.costUsd).toBe(0);
        expect(chat!.status.usedUsd).toBeUndefined();
        expect(chat!.messages.length).toBeGreaterThan(msgFloor);
      },
      { timeout: 15_000 },
    );

    // Now release the old pre-/new subagent 2 (worth 120k tokens / >$0.02) and wait for its callbacks to settle.
    chat.release(FIRST[1]);
    await new Promise((resolve) => setTimeout(resolve, 400));

    // Fresh session must remain at exact zero — zero leaked tokens or dollars from the pre-/new subagent.
    expect(chat.status.usedTokens).toBe(0);
    expect(chat.status.usedUsd).toBeUndefined();
    expect(chat.status.costUsd).toBe(0);
    const costAfterLateCallback = await readCostJson(chat);
    expect(costAfterLateCallback.inputTokens).toBe(0);
    expect(costAfterLateCallback.outputTokens).toBe(0);
    expect(costAfterLateCallback.usd ?? 0).toBe(0);
    expect(costAfterLateCallback.priced).toBe(false);

    // A fresh turn in the new session counts ONLY its own 110 tokens (never the dropped 120k pre-/new subagent).
    chat.send("hello fresh session");
    await chat.until(
      () => chat!.answers().includes("Fresh session reply.") && chat!.status.busy === false,
    );
    const costAfterFreshTurn = await readCostJson(chat);
    expect(costAfterFreshTurn.inputTokens + costAfterFreshTurn.outputTokens).toBe(110);
    expect(chat.status.usedTokens).toBe(110);
    expect(chat.status.usedUsd).toBeCloseTo(chat.status.costUsd!, 8);
  }, 60_000);

  it("drops late foreground turn usage after /new so stale foreground calls never leak into a fresh session", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-fg-gen-"));
    const home = `${workspace}-home`;
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(workspace, "a.txt"), "hello\n", "utf8");
    vi.stubEnv("OMEGA_HOME", home);
    vi.stubEnv("OMEGA_BRAIN_DIR", path.join(home, "brain"));
    vi.stubEnv("OMEGA_CHAT_ORGANISM_AUTO", undefined);
    vi.stubEnv("OMEGA_CHAT_TOOL_SURFACE", undefined);
    recordDirectoryTrustDecision({
      workspaceRoot: workspace,
      decision: "trusted",
      sessionId: "fg-gen-trusted",
      env: process.env,
    });

    let releaseLateCall: (() => void) | undefined;
    let firstCallStarted = false;
    let calls = 0;
    const provider: ModelProvider = {
      id: "fixture",
      supports: ["text"],
      async generate(request: ModelRequest): Promise<ModelResponse> {
        calls += 1;
        if (calls === 1) {
          firstCallStarted = true;
          // Hold this foreground model call past interrupt() + /new, ignoring abort so it settles late.
          await new Promise<void>((resolve) => {
            releaseLateCall = resolve;
          });
          return {
            content: "Stale pre-/new foreground reply.",
            usage: { inputTokens: 12_000, outputTokens: 340 },
          };
        }
        return {
          content: `Fresh reply to ${request.messages.at(-1)?.content ?? ""}`,
          usage: { inputTokens: 100, outputTokens: 10 },
        };
      },
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
        const res = await this.generate(request);
        if (typeof res.content === "string" && res.content.length > 0) {
          yield { kind: "model.stream.delta", content: res.content };
        }
        yield { kind: "model.stream.completed", response: res };
      },
    };

    const messages: TuiMessage[] = [];
    const status: Partial<TuiStatus> = {};
    const controller = createLiveTuiController({
      io: { provider, memory: new InMemoryMemoryStore(), workspace },
      args: ["--model", "gpt-4o-mini", "--max-budget-usd", "50", "--session", "fg-gen-test"],
      workspaceRoot: workspace,
    });

    try {
      await controller.start({
        onMessage: (m) => messages.push(m),
        onStreamDelta: () => {},
        onStreamEnd: () => {},
        onTool: () => {},
        onThinking: () => {},
        onStatus: (next) => Object.assign(status, next),
        onModelOptions: () => {},
        onExit: () => {},
        onApproval: () => {},
        onApprovalResolved: () => {},
      });

      // Start a foreground turn whose model call hangs in-flight.
      controller.submit("run slow foreground analysis");
      await vi.waitFor(() => expect(firstCallStarted).toBe(true), { timeout: 10_000 });

      // Interrupt the foreground turn and immediately switch to a fresh /new session while the old call is still in-flight.
      controller.interrupt();
      await vi.waitFor(() => expect(status.busy).toBe(false), { timeout: 10_000 });

      const floor = messages.length;
      controller.dispatchSlash!("/new");
      await vi.waitFor(
        () => {
          expect(messages.length).toBeGreaterThan(floor);
          expect(status.usedTokens).toBe(0);
          expect(status.costUsd).toBe(0);
          expect(status.usedUsd).toBeUndefined();
        },
        { timeout: 15_000 },
      );

      // Now let the stale pre-/new foreground call resolve with 12,340 tokens ($0.002004 on gpt-4o-mini).
      releaseLateCall?.();
      await new Promise((resolve) => setTimeout(resolve, 400));

      // Fresh session must remain at exact zero — zero leaked foreground tokens or dollars.
      expect(status.usedTokens).toBe(0);
      expect(status.usedUsd).toBeUndefined();
      expect(status.costUsd).toBe(0);

      const costFloor = messages.length;
      controller.dispatchSlash!("/cost --json");
      await vi.waitFor(
        () =>
          expect(messages.slice(costFloor).some((m) => m.text.includes("omega-chat-cost/v0"))).toBe(
            true,
          ),
        { timeout: 15_000 },
      );
      const costLine = messages
        .slice(costFloor)
        .flatMap((m) => m.text.split("\n"))
        .find((l) => l.includes("omega-chat-cost/v0"))!;
      const costAfterLateFg = (
        JSON.parse(costLine) as {
          readonly cost: {
            readonly inputTokens: number;
            readonly outputTokens: number;
            readonly usd?: number;
            readonly priced: boolean;
          };
        }
      ).cost;
      expect(costAfterLateFg.inputTokens).toBe(0);
      expect(costAfterLateFg.outputTokens).toBe(0);
      expect(costAfterLateFg.usd ?? 0).toBe(0);
      expect(costAfterLateFg.priced).toBe(false);

      // Next fresh foreground turn counts ONLY its own 110 tokens.
      controller.submit("fresh question");
      await vi.waitFor(
        () =>
          expect(
            messages.some((m) => m.text.includes("Fresh reply to")) && status.busy === false,
          ).toBe(true),
        { timeout: 15_000 },
      );
      expect(status.usedTokens).toBe(110);
      expect(status.usedUsd).toBeCloseTo(status.costUsd!, 8);
    } finally {
      await (controller.shutdown?.() ?? controller.stop());
      vi.unstubAllEnvs();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});
