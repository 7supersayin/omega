import { describe, expect, it, beforeEach } from "vitest";
import {
  captureProviderRateLimitSnapshot,
  clearProviderRateLimitSnapshots,
  getProviderRateLimitSnapshot,
} from "./provider-rate-limit-snapshot.js";

describe("provider rate-limit snapshots", () => {
  beforeEach(() => clearProviderRateLimitSnapshots());
  it("captures Anthropic request/token headers on a successful response", () => {
    const response = new Response("{}", {
      status: 200,
      headers: {
        "anthropic-ratelimit-requests-limit": "100",
        "anthropic-ratelimit-requests-remaining": "42",
        "anthropic-ratelimit-requests-reset": "60",
        "anthropic-ratelimit-input-tokens-limit": "100000",
        "anthropic-ratelimit-input-tokens-remaining": "90000",
      },
    });
    const snapshot = captureProviderRateLimitSnapshot(
      "anthropic",
      "claude",
      response,
      1_700_000_000_000,
    );
    if (snapshot === undefined) throw new Error("expected snapshot");
    expect(snapshot.capturedAt).toBe(1_700_000_000_000);
    expect(snapshot.buckets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "requests",
          limit: 100,
          remaining: 42,
          resetAt: 1_700_000_060_000,
        }),
        expect.objectContaining({ name: "tokens", limit: 100000, remaining: 90000 }),
      ]),
    );
  });
  it("captures Codex primary/secondary windows and cooldown from retry-after", () => {
    const response = new Response(JSON.stringify({ error: { resets_in_seconds: 9 } }), {
      status: 429,
      headers: {
        "x-codex-primary-used-percent": "42",
        "x-codex-primary-reset-after-seconds": "300",
        "x-codex-secondary-used-percent": "71",
        "x-codex-secondary-reset-after-seconds": "3600",
        "retry-after": "4",
      },
    });
    const snapshot = captureProviderRateLimitSnapshot(
      "openai",
      "codex",
      response,
      1_700_000_000_000,
    );
    if (snapshot === undefined) throw new Error("expected snapshot");
    expect(snapshot.buckets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "codex-primary",
          usedPercent: 42,
          resetAt: 1_700_000_300_000,
        }),
        expect.objectContaining({
          name: "codex-secondary",
          usedPercent: 71,
          resetAt: 1_700_003_600_000,
        }),
      ]),
    );
    expect(snapshot.cooldownUntil).toBe(1_700_000_004_000);
  });
  it("captures a body-only 429 reset without consuming the response", async () => {
    const response = new Response(JSON.stringify({ resets_in_seconds: 9 }), { status: 429 });
    expect(
      captureProviderRateLimitSnapshot("gemini", "flash", response, 1_700_000_000_000),
    ).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getProviderRateLimitSnapshot("gemini", "flash")?.cooldownUntil).toBeGreaterThanOrEqual(
      1_700_000_009_000,
    );
    expect(await response.json()).toEqual({ resets_in_seconds: 9 });
  });
  it("captures generic daily Gemini limit headers", () => {
    const response = new Response("{}", {
      status: 200,
      headers: {
        "x-ratelimit-limit-requests-per-day": "1500",
        "x-ratelimit-remaining": "1499",
        "x-ratelimit-reset": "1700000100",
      },
    });
    expect(
      captureProviderRateLimitSnapshot("gemini", "gemini-2", response, 1_700_000_000_000),
    ).toMatchObject({
      buckets: [expect.objectContaining({ name: "requests", limit: 1500, remaining: 1499 })],
    });
  });
});

it("captures unified Anthropic utilization and one-hour reset variants", () => {
  const response = new Response("{}", {
    status: 200,
    headers: {
      "anthropic-ratelimit-unified-5h-utilization": "0.42",
      "anthropic-ratelimit-unified-5h-reset": "60",
      "anthropic-ratelimit-unified-7d-utilization": "71",
      "anthropic-ratelimit-unified-7d-reset": "120",
      "x-ratelimit-limit-requests-1h": "10",
      "x-ratelimit-remaining-requests-1h": "8",
      "x-ratelimit-reset-requests-1h": "60",
    },
  });
  const snapshot = captureProviderRateLimitSnapshot(
    "anthropic",
    "claude",
    response,
    1_700_000_000_000,
  );
  if (snapshot === undefined) throw new Error("expected snapshot");
  expect(snapshot.buckets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "unified-5h", usedPercent: 42 }),
      expect.objectContaining({ name: "unified-7d", usedPercent: 71 }),
      expect.objectContaining({ name: "requests", limit: 10, remaining: 8 }),
    ]),
  );
});

it("accepts HTTP-date Retry-After on a 429", () => {
  const date = new Date(1_700_000_004_000).toUTCString();
  const response = new Response("{}", { status: 429, headers: { "retry-after": date } });
  expect(
    captureProviderRateLimitSnapshot("openai", "date", response, 1_700_000_000_000)?.cooldownUntil,
  ).toBe(Date.parse(date));
});

it("parses December HTTP-date Retry-After without mistaking 29 Dec for 29 days", () => {
  const date = "Tue, 29 Dec 2026 15:10:00 GMT";
  const response = new Response("{}", {
    status: 429,
    headers: {
      "retry-after": date,
      "x-ratelimit-reset-requests": "1m30s",
      authorization: "Bearer should-never-be-stored",
      cookie: "session=secret-cookie",
    },
  });
  const snapshot = captureProviderRateLimitSnapshot(
    "openai",
    "dec-date",
    response,
    Date.parse("Tue, 29 Dec 2026 15:00:00 GMT"),
  );
  if (snapshot === undefined) throw new Error("expected snapshot");
  expect(snapshot.cooldownUntil).toBe(Date.parse(date));
  expect(snapshot.buckets[0]?.resetAt).toBe(Date.parse("Tue, 29 Dec 2026 15:01:30 GMT"));
  expect(JSON.stringify(snapshot)).not.toContain("should-never-be-stored");
  expect(JSON.stringify(snapshot)).not.toContain("secret-cookie");
});

it("rejects negative, infinite, and overflowing reset values and bounds nested body traversal", async () => {
  const response = new Response(JSON.stringify({ resets_in_seconds: -1 }), {
    status: 429,
    headers: {
      "retry-after": "Infinity",
      "x-codex-primary-reset-after-seconds": "Infinity",
      "x-codex-secondary-reset-after-seconds": "999999999d",
    },
  });
  const snapshot = captureProviderRateLimitSnapshot(
    "openai",
    "malformed",
    response,
    1_700_000_000_000,
  );
  expect(snapshot).toBeUndefined();
  let nested: unknown = { resets_in_seconds: 9 };
  for (let i = 0; i < 20; i += 1) nested = { nested };
  const deep = new Response(JSON.stringify(nested), { status: 429 });
  expect(
    captureProviderRateLimitSnapshot("openai", "deep", deep, 1_700_000_000_000),
  ).toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(getProviderRateLimitSnapshot("openai", "deep")).toBeUndefined();
});
