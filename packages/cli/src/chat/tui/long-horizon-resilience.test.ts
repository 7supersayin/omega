import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RedactedSecret } from "../../connect/redacted-secret.js";
import { OmegaConnectStore } from "../../connect/store.js";
import { createLiveTuiController } from "./live-controller.js";
import type { TuiAccessQuestion, TuiEventHandlers, TuiMessage, TuiStatus } from "./types.js";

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
  const usage = { prompt_tokens: 1200, completion_tokens: 800, total_tokens: 2000 };
  const chunk = (delta: object, finish_reason: string | null) =>
    `data: ${JSON.stringify({ id: "lh", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }], usage })}\n\n`;
  return new Response(
    `${chunk({ role: "assistant", content: text }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function lastUserContent(body: string): string {
  const parsed = JSON.parse(body) as {
    readonly messages?: ReadonlyArray<{ readonly role?: string; readonly content?: unknown }>;
  };
  const users = (parsed.messages ?? []).filter((m) => m.role === "user");
  const last = users[users.length - 1];
  return typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "");
}

function networkOutage(code = "ENETUNREACH", host = "openrouter.ai"): never {
  throw Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error(`network error ${code} ${host}`), { code, hostname: host }),
  });
}

async function bootSession(options: {
  readonly sessionId: string;
  readonly answer: (body: string, attempt: number) => Response | Promise<Response>;
  readonly extraArgs?: readonly string[];
  readonly keyless?: boolean;
  readonly captureAccessQuestion?: boolean;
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
    ...(options.keyless === true ? {} : { OPENROUTER_API_KEY: "fixture-key" }),
  };

  const baseArgs =
    options.keyless === true
      ? ["--no-society-auto", "--session", options.sessionId]
      : [
          "--backend",
          "openrouter",
          "--model",
          "openai/gpt-4o-mini",
          "--no-society-auto",
          "--session",
          options.sessionId,
        ];

  const live = createLiveTuiController({
    io: { memory: new InMemoryMemoryStore(), workspace: home, env, fetch: fetchStub },
    args: [...baseArgs, ...(options.extraArgs ?? [])],
    workspaceRoot: home,
  });
  open.push(live);

  const messages: TuiMessage[] = [];
  const statusLabels: string[] = [];
  let settledCount = 0;
  let busy = false;
  let lastAccessQuestion: TuiAccessQuestion | undefined;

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
    ...(options.captureAccessQuestion === true
      ? {
          onAccessQuestion: (next) => {
            lastAccessQuestion = next;
          },
        }
      : {}),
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
    accessQuestion: () => lastAccessQuestion,
  };
}

describe("long-horizon resilience (network-loss backoff + goal persistence across reopen)", () => {
  it("survives a simulated mid-session >2s network outage with calm Reconnecting HUD status and recovers cleanly", async () => {
    let calls = 0;
    const session = await bootSession({
      sessionId: "lh-net-recover",
      answer: () => {
        calls += 1;
        // Turn 1 establishes a working session on this provider.
        if (calls === 1) return sseAnswer("Ready to migrate.");
        // Turn 2 hits a sustained outage (>2s: inner retry + 4 reconnect probes) before network returns.
        if (calls <= 9) networkOutage(calls % 2 === 0 ? "ENETUNREACH" : "ENOTFOUND");
        return sseAnswer("Network recovered and finished cleanly.");
      },
    });

    session.live.submit("start");
    await vi.waitFor(() => expect(session.settledCount()).toBe(1), { timeout: 20_000 });

    session.live.submit("finish the migration");
    await vi.waitFor(() => expect(session.settledCount()).toBe(2), { timeout: 45_000 });

    expect(calls).toBe(10);
    expect(session.statusLabels.some((label) => /Reconnecting · try 2…/u.test(label))).toBe(true);
    expect(
      session.messages.some(
        (m) => m.role === "assistant" && m.text.includes("Network recovered and finished cleanly."),
      ),
    ).toBe(true);
  }, 60_000);

  it("bounds ENOTFOUND before first successful call so an invalid host fails promptly instead of looping forever", async () => {
    let calls = 0;
    const session = await bootSession({
      sessionId: "lh-net-bounded-initial",
      answer: () => {
        calls += 1;
        networkOutage("ENOTFOUND", "nonexistent.invalid");
      },
    });

    session.live.submit("check invalid host");
    await vi.waitFor(() => expect(session.settledCount()).toBe(1), { timeout: 30_000 });

    // Bounded initial probes (inner transport retries + max 3 initial reconnect probes): fails cleanly and stops.
    expect(calls).toBeLessThanOrEqual(8);
    expect(session.isBusy()).toBe(false);
    expect(session.statusLabels.some((label) => /Reconnecting · try 3…/u.test(label))).toBe(true);
    expect(session.statusLabels.some((label) => /Reconnecting · try 4…/u.test(label))).toBe(false);
  }, 45_000);

  it("cancels immediately when Esc interrupts during network reconnection backoff", async () => {
    let calls = 0;
    const session = await bootSession({
      sessionId: "lh-net-esc",
      answer: () => {
        calls += 1;
        networkOutage("ENETUNREACH");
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

  it("preserves a full 500-char goal, rules, and progress across reopen without auto-starting, and continues on explicit /continue", async () => {
    const sessionId = "lh-goal-reopen";
    const longObjective =
      "Move all 40 checkout, billing, subscription, invoice, receipt, refund, tax, shipping, promo, gift-card, wallet, saved-cards, address-book, and order-history pages across packages/web and packages/mobile to the new cart API while keeping backwards-compatible telemetry, zero accessibility regressions, full test coverage across every route, and clean snapshots. CRITICAL RULE: DO NOT deploy to production.";
    expect(longObjective.length).toBeGreaterThan(350);

    let round = 0;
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
    await first.live.dispatchSlash?.(`/goal run ${longObjective}`);

    await vi.waitFor(
      () => expect(first.messages.some((m) => m.text.includes("goal iteration 1"))).toBe(true),
      { timeout: 20_000 },
    );
    await first.live.dispatchSlash?.("/goal stop");
    await first.live.shutdown?.();
    open.pop();

    const reopened = await bootSession({
      sessionId,
      answer: () => sseAnswer("Continued from page 11 and finished all 40 pages cleanly."),
    });

    // Must NOT auto-start and must NOT pollute resumeInterrupted() / hasInterruptedTurn()!
    expect(reopened.asked).toHaveLength(0);
    expect(reopened.live.hasInterruptedTurn?.()).toBe(false);
    expect(reopened.live.resumeInterrupted?.()).toBe(false);
    expect(reopened.asked).toHaveLength(0);

    const allTexts = reopened.messages.map((m) => m.text).join("\n");
    expect(allTexts).toContain("Goal: Move all 40 checkout");
    expect(allTexts).toContain("Progress: Paused after");
    expect(allTexts).toContain("Completed: Migrated pages 1 through 10 to the new cart.");
    expect(allTexts).toContain("Rules kept: never touch prices.js");
    expect(allTexts).toContain("Continue where you left off: run /goal resume or /continue.");
    expect(allTexts).not.toContain("press Enter");

    const userTexts = reopened.messages
      .filter((m) => m.role === "user")
      .map((m) => m.text)
      .join("\n");
    expect(userTexts).toContain("Move all 40 checkout");
    expect(userTexts).not.toContain("This is autonomous iteration");
    expect(userTexts).not.toContain("[[goal-met]]");

    // Explicit `/continue` resumes the paused goal with the FULL untruncated objective intact!
    await reopened.live.dispatchSlash?.("/continue");
    await vi.waitFor(() => expect(reopened.settledCount()).toBeGreaterThanOrEqual(1), {
      timeout: 20_000,
    });
    expect(reopened.asked.length).toBeGreaterThanOrEqual(1);
    expect(reopened.asked[0]).toContain("DO NOT deploy to production.");
    expect(reopened.asked[0]).toContain("never touch prices.js");
    await reopened.live.dispatchSlash?.("/goal stop");
  }, 60_000);

  it("never hijacks a new user message or auto-starts a paused goal when signing in from keyless mode", async () => {
    const sessionId = "lh-goal-no-hijack-signin";

    // 1. Create a session with a paused goal checkpoint, then close it.
    const first = await bootSession({
      sessionId,
      answer: () => sseAnswer("Migrated page 1."),
    });
    await first.live.dispatchSlash?.("/goal run migrate the legacy monolith");
    await vi.waitFor(
      () => expect(first.messages.some((m) => m.text.includes("goal iteration 1"))).toBe(true),
      { timeout: 20_000 },
    );
    await first.live.dispatchSlash?.("/goal stop");
    await first.live.shutdown?.();
    open.pop();

    // 2. Reopen keyless (no API key), type a brand-new unrelated message, then sign in & bind a model.
    const reopened = await bootSession({
      sessionId,
      keyless: true,
      answer: () => sseAnswer("package.json lists workspace scripts."),
    });
    expect(reopened.asked).toHaveLength(0);

    reopened.live.submit("explain package.json");
    expect(reopened.asked).toHaveLength(0);

    const store = new OmegaConnectStore({ dir: home });
    await store.setCredential({
      vendor: "openrouter",
      authMode: "apiKey",
      source: "login",
      secret: new RedactedSecret("fixture-openrouter-key", "openrouter"),
    });
    const switched = await reopened.live.switchModel?.("openrouter", "openai/gpt-4o-mini");
    expect(switched?.ok).toBe(true);

    await vi.waitFor(() => expect(reopened.settledCount()).toBe(1), { timeout: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(reopened.asked).toHaveLength(1);
    expect(lastUserContent(reopened.asked[0] ?? "{}")).toBe("explain package.json");
    expect(reopened.messages.some((m) => m.text.includes("Continuing where you left off"))).toBe(
      false,
    );
    expect(reopened.messages.some((m) => m.text.includes("goal iteration"))).toBe(false);
  }, 60_000);

  it("never auto-starts a paused goal when raising a spend limit on a normal user turn", async () => {
    const sessionId = "lh-goal-no-hijack-limit";

    const session = await bootSession({
      sessionId,
      extraArgs: ["--max-budget-usd", "0.0001"],
      captureAccessQuestion: true,
      answer: (body) => {
        if (body.includes("what is 2+2")) return sseAnswer("2+2 is 4.");
        return sseAnswer("Migrated page 1 cleanly.");
      },
    });

    // Run 1 goal round (consumes tiny budget), then explicitly stop the goal.
    await session.live.dispatchSlash?.("/goal run migrate the legacy billing engine");
    await vi.waitFor(
      () => expect(session.messages.some((m) => m.text.includes("goal iteration 1"))).toBe(true),
      { timeout: 20_000 },
    );
    await session.live.dispatchSlash?.("/goal stop");

    const askedBeforeNormal = session.asked.length;
    const settledBeforeNormal = session.settledCount();

    // Send a normal prompt -> blocked by spend limit -> raises accessQuestion.
    session.live.submit("what is 2+2?");
    await vi.waitFor(() => expect(session.accessQuestion()).toBeDefined(), { timeout: 15_000 });
    expect(session.asked.length).toBe(askedBeforeNormal);

    // Raise spend limit -> must run ONLY "what is 2+2?", NEVER restart the paused goal!
    session.live.raiseLimit?.(10);
    await vi.waitFor(() => expect(session.settledCount()).toBe(settledBeforeNormal + 1), {
      timeout: 20_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(session.asked.length).toBe(askedBeforeNormal + 1);
    expect(lastUserContent(session.asked.at(-1) ?? "{}")).toBe("what is 2+2?");

    // Explicit `/goal resume` still resumes the paused goal cleanly afterwards.
    await session.live.dispatchSlash?.("/goal resume");
    await vi.waitFor(
      () => expect(session.settledCount()).toBeGreaterThanOrEqual(settledBeforeNormal + 2),
      {
        timeout: 20_000,
      },
    );
    expect(lastUserContent(session.asked.at(-1) ?? "{}")).toContain(
      "migrate the legacy billing engine",
    );
    await session.live.dispatchSlash?.("/goal stop");
  }, 60_000);
});
