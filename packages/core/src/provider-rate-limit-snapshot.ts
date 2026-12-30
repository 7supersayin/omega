/**
 * Passive, value-free rate-limit evidence captured from provider responses.
 * This store intentionally keeps only numeric allowance/reset fields and never
 * retains headers, response bodies, credentials, or other diagnostic text.
 */

/** A single numeric rate-limit allowance or utilization bucket parsed from provider response headers. */
export interface ProviderRateLimitBucket {
  readonly name: string;
  readonly limit?: number;
  readonly remaining?: number;
  readonly resetAt?: number;
  readonly usedPercent?: number;
}

/** Passive, value-free snapshot of rate-limit buckets and cooldown timers captured for one provider and model. */
export interface ProviderRateLimitSnapshot {
  readonly provider: string;
  readonly model: string;
  readonly capturedAt: number;
  readonly buckets: readonly ProviderRateLimitBucket[];
  readonly cooldownUntil?: number;
}

const snapshots = new Map<string, ProviderRateLimitSnapshot>();
const MAX_RESPONSE_BYTES = 1_048_576;
const MAX_RESET_MS = 366 * 24 * 60 * 60 * 1000;
const MAX_BODY_DEPTH = 8;
const MAX_BODY_ENTRIES = 200;

const finiteNonNegative = (value: unknown): number | undefined => {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

function unixMs(value: unknown): number | undefined {
  const n = finiteNonNegative(value);
  if (n === undefined) return undefined;
  return n >= 100_000_000_000 ? n : n >= 1_000_000_000 ? n * 1_000 : undefined;
}

function durationMs(value: unknown): number | undefined {
  const n = finiteNonNegative(value);
  if (n !== undefined) {
    const duration = n * 1000;
    return Number.isFinite(duration) && duration <= MAX_RESET_MS ? duration : undefined;
  }
  if (typeof value !== "string") return undefined;
  if (!/^(?:\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d))+\s*$/iu.test(value)) return undefined;
  let total = 0;
  let matched = false;
  for (const [, amount, unit] of value.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/giu)) {
    matched = true;
    const multiplier =
      unit?.toLowerCase() === "ms"
        ? 1
        : unit?.toLowerCase() === "s"
          ? 1000
          : unit?.toLowerCase() === "m"
            ? 60_000
            : unit?.toLowerCase() === "h"
              ? 3_600_000
              : 86_400_000;
    total += Number(amount) * multiplier;
    if (!Number.isFinite(total) || total > MAX_RESET_MS) return undefined;
  }
  return matched && Number.isFinite(total) ? total : undefined;
}
function httpDate(value: string): number | undefined {
  if (
    !/^[A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}(?::\d{2})?\s+GMT$/u.test(
      value.trim(),
    )
  )
    return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
function validResetAt(value: number): number | undefined {
  return Number.isFinite(value) && value >= 0 && Number.isFinite(new Date(value).getTime())
    ? value
    : undefined;
}
function boundedReset(value: number, now: number): number | undefined {
  return validResetAt(value) !== undefined && value <= now + MAX_RESET_MS ? value : undefined;
}

function headerNumber(headers: Headers, names: readonly string[]): number | undefined {
  for (const name of names) {
    const value = headers.get(name);
    const parsed = finiteNonNegative(value);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function resetFromHeaders(headers: Headers, now: number): number | undefined {
  const retry = headers.get("retry-after");
  const retryDuration = durationMs(retry);
  if (retryDuration !== undefined) return boundedReset(now + retryDuration, now);
  if (retry !== null && retry.trim() !== "") {
    const retryDate = httpDate(retry);
    const bounded = boundedReset(retryDate ?? Number.NaN, now);
    if (bounded !== undefined) return bounded;
  }
  const reset = headerNumber(headers, [
    "x-ratelimit-reset-at",
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
    "x-ratelimit-reset",
    "anthropic-ratelimit-requests-reset",
    "anthropic-ratelimit-tokens-reset",
    "anthropic-ratelimit-input-tokens-reset",
    "anthropic-ratelimit-output-tokens-reset",
    "x-codex-primary-reset-after-seconds",
    "x-codex-secondary-reset-after-seconds",
  ]);
  if (reset !== undefined) {
    if (reset >= 1_000_000_000) return boundedReset(unixMs(reset) ?? Number.NaN, now);
    const duration = durationMs(reset);
    return duration === undefined ? undefined : boundedReset(now + duration, now);
  }
  for (const name of [
    "retry-after",
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
    "anthropic-ratelimit-requests-reset",
    "anthropic-ratelimit-tokens-reset",
  ]) {
    const value = headers.get(name);
    const duration = durationMs(value);
    if (duration !== undefined) return boundedReset(now + duration, now);
    if (value !== null && value.trim() !== "") {
      const date = httpDate(value);
      const bounded = boundedReset(date ?? Number.NaN, now);
      if (bounded !== undefined) return bounded;
    }
  }
  return undefined;
}

function bodyReset(body: unknown, now: number): number | undefined {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: body, depth: 0 }];
  const visited = new WeakSet<object>();
  let entries = 0;
  while (stack.length > 0 && entries < MAX_BODY_ENTRIES) {
    const current = stack.pop();
    if (current === undefined || current.value === null || typeof current.value !== "object")
      continue;
    const value = current.value as object;
    if (visited.has(value)) continue;
    visited.add(value);
    entries += 1;
    for (const [key, nestedValue] of Object.entries(value)) {
      const normalized = key.toLowerCase().replace(/[- ]/gu, "_");
      if (
        normalized === "resets_in_seconds" ||
        normalized === "reset_in_seconds" ||
        normalized === "retry_after"
      ) {
        const duration = durationMs(nestedValue);
        if (duration !== undefined) return boundedReset(now + duration, now);
      }
      if (normalized === "resets_at" || normalized === "reset_at" || normalized === "reset") {
        const at =
          unixMs(nestedValue) ??
          (typeof nestedValue === "string" ? httpDate(nestedValue) : undefined);
        if (at !== undefined) {
          const bounded = boundedReset(at, now);
          if (bounded !== undefined) return bounded;
        }
      }
      if (current.depth < MAX_BODY_DEPTH && nestedValue !== null && typeof nestedValue === "object")
        stack.push({ value: nestedValue, depth: current.depth + 1 });
    }
  }
  return undefined;
}

function bucket(
  name: string,
  headers: Headers,
  now: number,
  limitNames: readonly string[],
  remainingNames: readonly string[],
  resetNames: readonly string[],
): ProviderRateLimitBucket | undefined {
  const limit = headerNumber(headers, limitNames);
  const remaining = headerNumber(headers, remainingNames);
  const resetAt = resetNames
    .map((name) => headers.get(name))
    .map((value) => {
      if (value === null || value.trim() === "") return undefined;
      const numeric = finiteNonNegative(value);
      if (numeric !== undefined)
        return numeric >= 1_000_000_000
          ? boundedReset(unixMs(numeric) ?? Number.NaN, now)
          : (() => {
              const duration = durationMs(numeric);
              return duration === undefined ? undefined : boundedReset(now + duration, now);
            })();
      const duration = durationMs(value);
      if (duration !== undefined) return boundedReset(now + duration, now);
      return boundedReset(httpDate(value) ?? Number.NaN, now);
    })
    .find((value): value is number => value !== undefined);
  if (limit === undefined && remaining === undefined && resetAt === undefined) return undefined;
  const usedPercent =
    limit !== undefined && remaining !== undefined && limit > 0
      ? Math.max(0, Math.min(100, ((limit - remaining) / limit) * 100))
      : undefined;
  return {
    name,
    ...(limit !== undefined ? { limit } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(resetAt !== undefined ? { resetAt } : {}),
    ...(usedPercent !== undefined ? { usedPercent } : {}),
  };
}

/** Parse standard rate-limit headers (and bounded 429 reset fields) from a provider response into the in-memory store. */
export function captureProviderRateLimitSnapshot(
  provider: string,
  model: string,
  response: Response,
  now = Date.now(),
): ProviderRateLimitSnapshot | undefined {
  const capturedAt = Number.isFinite(now) ? now : Date.now();
  const headers = response.headers;
  const buckets: ProviderRateLimitBucket[] = [];
  const requests = bucket(
    "requests",
    headers,
    capturedAt,
    [
      "x-ratelimit-limit-requests",
      "x-ratelimit-limit-requests-1h",
      "anthropic-ratelimit-requests-limit",
      "x-ratelimit-limit-requests-per-day",
      "x-ratelimit-limit",
    ],
    [
      "x-ratelimit-remaining-requests",
      "x-ratelimit-remaining-requests-1h",
      "anthropic-ratelimit-requests-remaining",
      "x-ratelimit-remaining",
      "x-ratelimit-remaining-requests-per-day",
    ],
    [
      "x-ratelimit-reset-requests",
      "x-ratelimit-reset-requests-1h",
      "anthropic-ratelimit-requests-reset",
      "x-ratelimit-reset",
    ],
  );
  const tokens = bucket(
    "tokens",
    headers,
    capturedAt,
    [
      "x-ratelimit-limit-tokens",
      "x-ratelimit-limit-tokens-1h",
      "anthropic-ratelimit-tokens-limit",
      "anthropic-ratelimit-input-tokens-limit",
      "anthropic-ratelimit-output-tokens-limit",
    ],
    [
      "x-ratelimit-remaining-tokens",
      "x-ratelimit-remaining-tokens-1h",
      "anthropic-ratelimit-tokens-remaining",
      "anthropic-ratelimit-input-tokens-remaining",
      "anthropic-ratelimit-output-tokens-remaining",
    ],
    [
      "x-ratelimit-reset-tokens",
      "x-ratelimit-reset-tokens-1h",
      "anthropic-ratelimit-tokens-reset",
      "anthropic-ratelimit-input-tokens-reset",
      "anthropic-ratelimit-output-tokens-reset",
    ],
  );
  if (requests !== undefined) buckets.push(requests);
  if (tokens !== undefined) buckets.push(tokens);
  const anthropicInput = bucket(
    "input-tokens",
    headers,
    capturedAt,
    ["anthropic-ratelimit-input-tokens-limit"],
    ["anthropic-ratelimit-input-tokens-remaining"],
    ["anthropic-ratelimit-input-tokens-reset"],
  );
  const anthropicOutput = bucket(
    "output-tokens",
    headers,
    capturedAt,
    ["anthropic-ratelimit-output-tokens-limit"],
    ["anthropic-ratelimit-output-tokens-remaining"],
    ["anthropic-ratelimit-output-tokens-reset"],
  );
  if (anthropicInput !== undefined) buckets.push(anthropicInput);
  if (anthropicOutput !== undefined) buckets.push(anthropicOutput);
  for (const [name, utilizationHeader, resetHeader] of [
    [
      "unified-5h",
      "anthropic-ratelimit-unified-5h-utilization",
      "anthropic-ratelimit-unified-5h-reset",
    ],
    [
      "unified-7d",
      "anthropic-ratelimit-unified-7d-utilization",
      "anthropic-ratelimit-unified-7d-reset",
    ],
  ] as const) {
    const raw = headerNumber(headers, [utilizationHeader]);
    const resetValue = headers.get(resetHeader);
    const numericReset = resetValue === null ? undefined : finiteNonNegative(resetValue);
    const durationReset = resetValue === null ? undefined : durationMs(resetValue);
    const resetAt =
      resetValue === null
        ? undefined
        : numericReset !== undefined
          ? numericReset < 1_000_000_000
            ? (() => {
                const duration = durationMs(numericReset);
                return duration === undefined
                  ? undefined
                  : boundedReset(capturedAt + duration, capturedAt);
              })()
            : boundedReset(unixMs(resetValue) ?? Number.NaN, capturedAt)
          : durationReset !== undefined
            ? boundedReset(capturedAt + durationReset, capturedAt)
            : boundedReset(httpDate(resetValue) ?? Number.NaN, capturedAt);
    if (raw !== undefined || resetAt !== undefined) {
      const usedPercent =
        raw === undefined ? undefined : Math.max(0, Math.min(100, raw <= 1 ? raw * 100 : raw));
      buckets.push({
        name,
        ...(usedPercent === undefined ? {} : { usedPercent }),
        ...(resetAt === undefined || !Number.isFinite(resetAt) ? {} : { resetAt }),
      });
    }
  }
  const codexPrimaryUsed = headerNumber(headers, ["x-codex-primary-used-percent"]);
  const codexPrimaryReset = headerNumber(headers, ["x-codex-primary-reset-after-seconds"]);
  if (codexPrimaryUsed !== undefined || codexPrimaryReset !== undefined)
    buckets.push({
      name: "codex-primary",
      ...(codexPrimaryUsed !== undefined
        ? { usedPercent: Math.max(0, Math.min(100, codexPrimaryUsed)) }
        : {}),
      ...(codexPrimaryReset !== undefined
        ? (() => {
            const duration = durationMs(codexPrimaryReset);
            const resetAt =
              duration === undefined ? undefined : boundedReset(capturedAt + duration, capturedAt);
            return resetAt === undefined ? {} : { resetAt };
          })()
        : {}),
    });
  const codexSecondaryUsed = headerNumber(headers, ["x-codex-secondary-used-percent"]);
  const codexSecondaryReset = headerNumber(headers, ["x-codex-secondary-reset-after-seconds"]);
  if (codexSecondaryUsed !== undefined || codexSecondaryReset !== undefined)
    buckets.push({
      name: "codex-secondary",
      ...(codexSecondaryUsed !== undefined
        ? { usedPercent: Math.max(0, Math.min(100, codexSecondaryUsed)) }
        : {}),
      ...(codexSecondaryReset !== undefined
        ? (() => {
            const duration = durationMs(codexSecondaryReset);
            const resetAt =
              duration === undefined ? undefined : boundedReset(capturedAt + duration, capturedAt);
            return resetAt === undefined ? {} : { resetAt };
          })()
        : {}),
    });
  const cooldown = response.status === 429 ? resetFromHeaders(headers, capturedAt) : undefined;
  let snapshot: ProviderRateLimitSnapshot | undefined =
    buckets.length === 0 && cooldown === undefined
      ? undefined
      : Object.freeze({
          provider,
          model,
          capturedAt,
          buckets: Object.freeze(buckets),
          ...(cooldown !== undefined ? { cooldownUntil: cooldown } : {}),
        });
  if (snapshot !== undefined) snapshots.set(`${provider}\0${model}`, snapshot);
  // 429 bodies often carry the only reset field. Read a clone asynchronously so normal response consumption is untouched.
  if (response.status === 429) {
    void (async () => {
      const clone = response.clone();
      const declaredLength = Number(clone.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) return;
      if (clone.body === null) return;
      const reader = clone.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          return;
        }
        chunks.push(part.value);
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const body = JSON.parse(new TextDecoder().decode(bytes));
      const reset = bodyReset(body, capturedAt);
      if (reset === undefined) return;
      const current = snapshots.get(`${provider}\0${model}`);
      if (current === undefined) {
        snapshot = Object.freeze({
          provider,
          model,
          capturedAt,
          buckets: Object.freeze(buckets),
          cooldownUntil: reset,
        });
        snapshots.set(`${provider}\0${model}`, snapshot);
      } else {
        snapshots.set(`${provider}\0${model}`, Object.freeze({ ...current, cooldownUntil: reset }));
      }
    })().catch(() => undefined);
  }
  return snapshot;
}

/** Return the most recently captured rate-limit snapshot for a provider and model, if any. */
export function getProviderRateLimitSnapshot(
  provider: string,
  model: string,
): ProviderRateLimitSnapshot | undefined {
  return snapshots.get(`${provider}\0${model}`);
}

/** Return all passive provider rate-limit snapshots currently held in memory. */
export function listProviderRateLimitSnapshots(): readonly ProviderRateLimitSnapshot[] {
  return [...snapshots.values()];
}

/** Clear all captured provider rate-limit snapshots from the in-memory store. */
export function clearProviderRateLimitSnapshots(): void {
  snapshots.clear();
}
