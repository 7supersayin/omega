/**
 * Real-time subagent cost rollup in the bottom-right footer (`StatusBar` reading `status.usedUsd`),
 * and exact total cost after swarm completion + session reload with zero double-counting.
 */
import { stripVTControlCharacters } from "node:util";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StatusBar } from "./components/StatusBar.js";
import { openSwarmChat, type SwarmChat, swarmCall } from "./swarm-chat.test-helper.js";
import { defaultTuiTheme } from "./theme.js";
import type { TuiStatus } from "./types.js";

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
    <StatusBar
      theme={defaultTuiTheme}
      status={full}
      columns={120}
    />,
  );
  const frame = stripVTControlCharacters(lastFrame() ?? "");
  unmount();
  return frame;
}

async function readCostJson(chat: SwarmChat): Promise<{ readonly inputTokens: number; readonly outputTokens: number; readonly usd?: number; readonly priced: boolean }> {
  const floor = chat.messages.length;
  chat.controller.dispatchSlash!("/cost --json");
  await vi.waitFor(() => {
    expect(chat.messages.slice(floor).some((m) => m.text.includes("omega-chat-cost/v0"))).toBe(true);
  }, { timeout: 15_000 });
  const line = chat.messages
    .slice(floor)
    .flatMap((m) => m.text.split("\n"))
    .find((l) => l.includes("omega-chat-cost/v0"))!;
  return (JSON.parse(line) as { readonly cost: { readonly inputTokens: number; readonly outputTokens: number; readonly usd: number; readonly priced: boolean } }).cost;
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
      const reopened = await openSwarmChat({ reopen: workspaceToClean, replies: [], hasMoneyLimit: true });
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
      () => chat!.answers().includes("Both checkout agents finished.") && chat!.status.busy === false,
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
      () => reopened.answers().includes("Session resumed cleanly.") && reopened.status.busy === false,
    );
    const costAfterResumeTurn = await readCostJson(reopened);
    expect(reopened.status.usedUsd).toBeCloseTo(reopened.status.costUsd!, 8);
    expect(Number(reopened.status.usedUsd!.toFixed(4))).toBeCloseTo(costAfterResumeTurn.usd ?? 0, 4);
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
    await chat.until(() => (chat!.status.usedTokens ?? 0) >= 120_000 && (chat!.status.usedUsd ?? 0) > 0.02);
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
});
