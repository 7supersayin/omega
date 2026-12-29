import { describe, expect, it, beforeEach } from "vitest";
import { captureProviderRateLimitSnapshot, clearProviderRateLimitSnapshots, getProviderRateLimitSnapshot } from "./provider-rate-limit-snapshot.js";

describe("provider rate-limit snapshots", () => {
  beforeEach(() => clearProviderRateLimitSnapshots());
  it("captures Anthropic request/token headers on a successful response", () => {
    const response = new Response("{}", { status: 200, headers: {
      "anthropic-ratelimit-requests-limit": "100", "anthropic-ratelimit-requests-remaining": "42", "anthropic-ratelimit-requests-reset": "60",
      "anthropic-ratelimit-input-tokens-limit": "100000", "anthropic-ratelimit-input-tokens-remaining": "90000"
    }});
    const snapshot = captureProviderRateLimitSnapshot("anthropic", "claude", response, 1_700_000_000_000)!;
    expect(snapshot.capturedAt).toBe(1_700_000_000_000);
    expect(snapshot.buckets).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "requests", limit: 100, remaining: 42, resetAt: 1_700_000_060_000 }),
      expect.objectContaining({ name: "tokens", limit: 100000, remaining: 90000 })
    ]));
  });
  it("captures Codex primary/secondary windows and cooldown from retry-after", () => {
    const response = new Response(JSON.stringify({ error: { resets_in_seconds: 9 } }), { status: 429, headers: {
      "x-codex-primary-used-percent": "42", "x-codex-primary-reset-after-seconds": "300", "x-codex-secondary-used-percent": "71", "x-codex-secondary-reset-after-seconds": "3600", "retry-after": "4"
    }});
    const snapshot = captureProviderRateLimitSnapshot("openai", "codex", response, 1_700_000_000_000)!;
    expect(snapshot.buckets).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "codex-primary", usedPercent: 42, resetAt: 1_700_000_300_000 }),
      expect.objectContaining({ name: "codex-secondary", usedPercent: 71, resetAt: 1_700_003_600_000 })
    ]));
    expect(snapshot.cooldownUntil).toBe(1_700_000_004_000);
  });
  it("captures a body-only 429 reset without consuming the response", async () => {
    const response = new Response(JSON.stringify({ resets_in_seconds: 9 }), { status: 429 });
    expect(captureProviderRateLimitSnapshot("gemini", "flash", response, 1_700_000_000_000)).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getProviderRateLimitSnapshot("gemini", "flash")?.cooldownUntil).toBeGreaterThanOrEqual(1_700_000_009_000);
    expect(await response.json()).toEqual({ resets_in_seconds: 9 });
  });
  it("captures generic daily Gemini limit headers", () => {
    const response = new Response("{}", { status: 200, headers: { "x-ratelimit-limit-requests-per-day": "1500", "x-ratelimit-remaining": "1499", "x-ratelimit-reset": "1700000100" }});
    expect(captureProviderRateLimitSnapshot("gemini", "gemini-2", response, 1_700_000_000_000)).toMatchObject({ buckets: [expect.objectContaining({ name: "requests", limit: 1500, remaining: 1499 })] });
  });
});
