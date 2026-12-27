import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveTuiController } from "./live-controller.js";
import type { TuiEventHandlers, TuiMessage, TuiStatus } from "./types.js";

let home: string;
const open: Array<{ shutdown?: () => Promise<unknown>; stop: () => void }> = [];

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-long-horizon-"));
});

afterEach(async () => {
  for (const live of open.splice(0)) {
    await (live.shutdown?.() ?? Promise.resolve(live.stop()));
  }
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

function sseAnswer(text: string): Response {
  const usage = { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 };
  const chunk = (delta: object, finish_reason: string | null) =>
    `data: ${JSON.stringify({ id: "lh", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }], usage })}\n\n`;
  return new Response(
    `${chunk({ role: "assistant", content: text }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function dnsOutage(): never {
  throw Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.openai.com"), { code: "ENOTFOUND" }),
  });
}

async function bootSession(options: {
  readonly sessionId: string;
  readonly answer: (body: string, attempt: number) => Response | Promise<Response>;
  readonly extraArgs?: readonly string[];
}) {
  const asked: string[] = [];
  const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (init?.method !== "POST" || !/\/(?:chat\/completions|responses|messages)$/u.test(url)) {
      return new Response("{}", { status: 404 });
    }
    const body = String(init.body ?? "");
    asked.push(body);
    return options.answer(body, asked.length);
  }) as typeof fetch;
  vi.stubGlobal("fetch", fetchStub);

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    OMEGA_HOME: home,
    CODEX_HOME: path.join(home, "codex-empty"),
    OMEGA_TELEMETRY: "0",
    OMEGA_MODELS_DEV_REFRESH: "0",
    OPENROUTER_API_KEY: "fixture-key",
  };

  const live = createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), workspace: home, env, fetch: fetchStub },
    args: [
      "--backend",
      "openrouter",
      "--model",
      "openai/gpt-4o-mini",
      "--no-society-auto",
      "--session",
      options.sessionId,
      ...(options.extraArgs ?? []),
    ],
    workspaceRoot: home,
  });
  open.push(live);

  const messages: TuiMessage[] = [];
  const statusLabels: string[] = [];
  let settledCount = 0;
  let busy = false;

  const handlers: TuiEventHandlers = {
    onMessage: (message) => {
      messages.push(message);
    },
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: (status: Partial<TuiStatus>) => {
      if (typeof status.statusLabel === "string") statusLabels.push(status.statusLabel);
      if (typeof status.busy === "boolean") busy = status.busy;
      if (status.settledTurn === true) settledCount += 1;
    },
    onApproval: (request) => live.resolveApproval(request.id, "once"),
    onModelOptions: () => {},
    onExit: () => {},
  };

  await live.start(handlers);
  live.setWorkflowMode?.("direct");
  return {
    live,
    asked,
    messages,
    statusLabels,
    settledCount: () => settledCount,
    isBusy: () => busy,
  };
}

describe("long-horizon resilience (network-loss backoff + goal persistence across reopen)", () => {
  it("survives a simulated >2s network outage with calm Reconnecting HUD status and recovers cleanly", async () => {
    let calls = 0;
    const session = await bootSession({
      sessionId: "lh-net-recover",
      answer: () => {
        calls += 1;
        // Inner retry runs 4 attempts (~2s), then network-reconnect probes 2 more times (>2s total) before network returns.
        if (calls <= 6) dnsOutage();
        return sseAnswer("Network recovered and finished cleanly.");
      },
    });

    session.live.submit("finish the migration");
    await vi.waitFor(() => expect(session.settledCount()).toBe(1), { timeout: 30_000 });

    expect(calls).toBe(7);
    expect(session.statusLabels.some((label) => /Reconnecting · try 2…/u.test(label))).toBe(true);
    expect(
      session.messages.some(
        (m) => m.role === "assistant" && m.text.includes("Network recovered and finished cleanly."),
      ),
    ).toBe(true);
  }, 45_000);

  it("cancels immediately when Esc interrupts during network reconnection backoff", async () => {
    let calls = 0;
    const session = await bootSession({
      sessionId: "lh-net-esc",
      answer: () => {
        calls += 1;
        dnsOutage();
      },
    });

    session.live.submit("keep running overnight");
    await vi.waitFor(
      () =>
        expect(session.statusLabels.some((label) => /Reconnecting · try 1…/u.test(label))).toBe(
          true,
        ),
      { timeout: 20_000 },
    );

    const callsAtInterrupt = calls;
    session.live.interrupt();
    await vi.waitFor(() => expect(session.isBusy()).toBe(false), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    // Immediate cancel: zero additional reconnect probes fired after Esc.
    expect(calls).toBe(callsAtInterrupt);
  }, 30_000);

  it("preserves goal, rules, progress summary across close+reopen, hides internal prompts, never auto-starts, and continues where left off", async () => {
    const sessionId = "lh-goal-reopen";
    let round = 0;

    // 1. First session: set rules + start unbounded /goal run, finish round 1, then stop/close mid-horizon.
    const first = await bootSession({
      sessionId,
      answer: () => {
        round += 1;
        if (round === 1) {
          return sseAnswer("Migrated pages 1 through 10 to the new cart.");
        }
        return sseAnswer("Migrated pages 11 through 20 to the new cart.");
      },
    });

    await first.live.dispatchSlash?.("/side never touch prices.js");
    await first.live.dispatchSlash?.("/goal run move all 40 pages to the new cart");

    // Wait for round 1 to actually complete and record its progress, then stop/close mid-horizon.
    await vi.waitFor(
      () => expect(first.messages.some((m) => m.text.includes("goal iteration 1"))).toBe(true),
      { timeout: 20_000 },
    );
    await first.live.dispatchSlash?.("/goal stop");
    await first.live.shutdown?.();
    open.pop();

    // 2. Reopen the exact same session in a fresh controller instance!
    const reopened = await bootSession({
      sessionId,
      answer: () => sseAnswer("Continued from page 11 and finished all 40 pages cleanly."),
    });

    // Must NOT auto-start a paid turn on reopen!
    expect(reopened.asked).toHaveLength(0);

    // Must restore goal + progress + rules + "Continue where you left off", and hide internal goal-round scaffolding!
    const allTexts = reopened.messages.map((m) => m.text).join("\n");
    expect(allTexts).toContain("Goal: move all 40 pages to the new cart");
    expect(allTexts).toContain("Progress: Paused after");
    expect(allTexts).toContain("Completed: Migrated pages 1 through 10 to the new cart.");
    expect(allTexts).toContain("Rules kept: never touch prices.js");
    expect(allTexts).toContain("Continue where you left off");
    // Internal scaffold must never appear as a user message!
    const userTexts = reopened.messages
      .filter((m) => m.role === "user")
      .map((m) => m.text)
      .join("\n");
    expect(userTexts).toContain("move all 40 pages to the new cart");
    expect(userTexts).not.toContain("This is autonomous iteration");
    expect(userTexts).not.toContain("[[goal-met]]");

    // 3. Explicit continuation ("Continue where you left off") resumes the goal cleanly!
    expect(reopened.live.hasInterruptedTurn?.()).toBe(true);
    expect(reopened.live.resumeInterrupted?.()).toBe(true);
    await vi.waitFor(() => expect(reopened.settledCount()).toBeGreaterThanOrEqual(1), {
      timeout: 20_000,
    });
    expect(reopened.asked.length).toBeGreaterThanOrEqual(1);
    expect(reopened.asked[0]).toContain("move all 40 pages to the new cart");
    expect(reopened.asked[0]).toContain("never touch prices.js");
    await reopened.live.dispatchSlash?.("/goal stop");
  }, 60_000);
});
