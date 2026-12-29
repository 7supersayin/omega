import { describe, expect, it, vi, beforeEach } from "vitest";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { __testing, fetchAccountUsageLimits, formatAccountUsageLimitsText } from "./account-usage-limits.js";

describe("account usage limits", () => {
  beforeEach(() => __testing.clearCache());

  it("parses Codex primary and secondary windows and credits", () => {
    const result = __testing.parseCodex({ plan_type: "pro", rate_limit: { primary_window: { used_percent: 42, reset_at: 1700000000 }, secondary_window: { used_percent: "71", reset_at: "2026-12-30T05:30:00Z" } }, credits: { balance: 12.5, unlimited: false } }, "test");
    expect(result).toMatchObject({ provider: "openai", plan: "pro", windows: [{ name: "Session (5h)", usedPercent: 42 }, { name: "Weekly", usedPercent: 71 }], credits: { balance: 12.5 } });
  });

  it("parses Anthropic OAuth windows and extra usage without Claude identity", () => {
    const result = __testing.parseAnthropic({ five_hour: { utilization: 42, resets_at: "2026-12-30T19:58:00Z" }, seven_day: { utilization: 71, resets_at: "2026-12-31T05:30:00Z" }, extra_usage: { used_credits: 3, monthly_limit: 10, currency: "USD" } });
    expect(result).toMatchObject({ provider: "anthropic", windows: [{ name: "Session (5h)", usedPercent: 42 }, { name: "Weekly", usedPercent: 71 }], credits: { used: 3, limit: 10, currency: "USD" } });
  });

  it("parses OpenRouter credit balance and key reset", () => {
    const result = __testing.parseOpenRouter({ total_credits: 100, total_usage: 22, daily_spend: 5, weekly_spend: 20, monthly_spend: 22 }, { limit: 100, limit_remaining: 78, limit_reset: "2026-12-31T05:30:00Z" });
    expect(result).toMatchObject({ provider: "openrouter", credits: { balance: 78, limit: 100, used: 22 }, windows: [{ name: "Daily" }, { name: "Weekly" }, { name: "Monthly" }] });
    expect(result.windows.every((w) => w.resetAt === "2026-12-31T05:30:00.000Z")).toBe(true);
  });

  it("captures safe response headers and never serializes token", async () => {
    const token = "super-secret-token-value";
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${token}`);
      expect(new Headers(init?.headers).get("User-Agent")).toBeNull();
      return new Response(JSON.stringify({ plan_type: "pro", rate_limit: { primary_window: { used_percent: 1, reset_at: 1700000000 } } }), { status: 200, headers: { "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "99", "x-ratelimit-reset-requests": "1700000000" } });
    });
    const result = await fetchAccountUsageLimits({ provider: "openai", token: new RedactedSecret(token, "test"), fetch: fetchMock, refresh: true });
    expect(result.account.plan).toBe("pro");
    expect(JSON.stringify(result)).not.toContain(token);
    expect(result.rateLimits.buckets[0]).toMatchObject({ name: "requests", limit: 100, remaining: 99 });
  });

  it("uses wham endpoint and account binding for Codex", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://chatgpt.com/backend-api/codex/wham/usage");
      const headers = new Headers(init?.headers);
      expect(headers.get("ChatGPT-Account-Id")).toBe("acct");
      return new Response(JSON.stringify({ plan_type: "plus" }), { status: 200 });
    });
    const result = await fetchAccountUsageLimits({ provider: "codex", accountId: "acct", token: "t", fetch: fetchMock, refresh: true });
    expect(result.account.plan).toBe("plus");
  });

  it("uses api/codex path for non-backend OpenAI base", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toBe("http://proxy.test/api/codex/usage");
      return new Response(JSON.stringify({ plan_type: "proxy" }), { status: 200 });
    });
    const result = await fetchAccountUsageLimits({ provider: "openai", baseUrl: "http://proxy.test", token: "t", fetch: fetchMock, refresh: true });
    expect(result.account.plan).toBe("proxy");
  });

  it("degrades Anthropic rejection to an honest fallback", async () => {
    const result = await fetchAccountUsageLimits({ provider: "anthropic", token: "t", fetch: async () => new Response("forbidden", { status: 403, headers: { "anthropic-ratelimit-requests-limit": "10", "anthropic-ratelimit-requests-remaining": "0", "retry-after": "2" } }), refresh: true });
    expect(result.account.unavailableReason).toMatch(/HTTP 403/);
    expect(result.rateLimits.buckets[0]).toMatchObject({ limit: 10, remaining: 0 });
  });

  it("skips remote calls in local-only mode", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const result = await fetchAccountUsageLimits({ provider: "openai", env: { OMEGA_LOCAL_ONLY: "1" }, fetch: fetchMock, refresh: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.account.unavailableReason).toMatch(/OMEGA_LOCAL_ONLY/);
  });

  it("caches for 30 seconds and refresh bypasses cache", async () => {
    let now = 1000; const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ plan_type: "p" }), { status: 200 }));
    await fetchAccountUsageLimits({ provider: "openai", token: "t", fetch: fetchMock, now: () => now, refresh: true });
    await fetchAccountUsageLimits({ provider: "openai", token: "t", fetch: fetchMock, now: () => now });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    now += 30_001; await fetchAccountUsageLimits({ provider: "openai", token: "t", fetch: fetchMock, now: () => now });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("interprets relative reset and cooldown headers without leaking values", () => {
    const now = Date.now();
    const result = __testing.parseHeaderRateLimits(new Headers({ "x-ratelimit-limit-requests": "10", "x-ratelimit-remaining-requests": "1", "x-ratelimit-reset-requests": "60", "retry-after": "2" }), "openai");
    expect(Date.parse(result.buckets[0]!.resetAt!) - now).toBeGreaterThanOrEqual(59_000);
    expect(Date.parse(result.cooldownUntil!) - now).toBeGreaterThanOrEqual(1_000);
  });

  it("formats compact progress bars and unavailable status", () => {
    const text = formatAccountUsageLimitsText({ account: { provider: "openai", source: "test", windows: [{ name: "Session (5h)", usedPercent: 42, resetAt: "2026-12-30T19:58:00Z" }], unavailableReason: "offline" }, rateLimits: { buckets: [] }, fetchedAt: "2026-12-30T00:00:00Z" });
    expect(text).toContain("[████░░░░░░]");
    expect(text).toContain("offline");
  });
});
