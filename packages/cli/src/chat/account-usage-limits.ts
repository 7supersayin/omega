import { profileConnectStore } from "./profiles.js";
import { readCodexCredential } from "../connect/foreign-readers.js";
import { RedactedSecret } from "../connect/redacted-secret.js";
import type { ConnectCredential } from "../connect/store.js";

export interface UsageWindow {
  readonly name: string;
  readonly usedPercent?: number;
  readonly resetAt?: string;
}

export interface UsageCredits {
  readonly balance?: number;
  readonly unlimited?: boolean;
  readonly currency?: string;
  readonly limit?: number;
  readonly used?: number;
}

export interface UsageAccount {
  readonly provider: string;
  readonly plan?: string;
  readonly source: string;
  readonly windows: readonly UsageWindow[];
  readonly credits?: UsageCredits;
  readonly unavailableReason?: string;
}

export interface RateLimitBucket {
  readonly name: string;
  readonly limit?: number;
  readonly remaining?: number;
  readonly resetAt?: string;
  readonly unit?: string;
  readonly usedPercent?: number;
}

export interface UsageRateLimits {
  readonly buckets: readonly RateLimitBucket[];
  readonly cooldownUntil?: string;
}

export interface AccountUsageLimitsSnapshot {
  readonly session?: Record<string, unknown>;
  readonly account: UsageAccount;
  readonly rateLimits: UsageRateLimits;
  readonly fetchedAt: string;
}

/** Stable alias used by standalone and interactive usage surfaces. */
export type AccountUsageLimitsReport = AccountUsageLimitsSnapshot;

export interface FetchAccountUsageLimitsOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly refresh?: boolean;
  readonly provider?: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly token?: string | RedactedSecret;
  readonly accountId?: string;
  readonly credential?: ConnectCredential;
  readonly timeoutMs?: number;
  readonly rateLimits?: UsageRateLimits;
}

const CACHE_TTL_MS = 30_000;
const MAX_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 1_048_576;
const cache = new Map<string, { at: number; value: AccountUsageLimitsSnapshot }>();

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function finite(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value)))
    return Number(value);
  return undefined;
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function reveal(token: string | RedactedSecret | undefined): string | undefined {
  if (token === undefined) return undefined;
  return token instanceof RedactedSecret ? token.reveal() : token;
}
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "configured proxy";
  }
}
function isoReset(value: unknown): string | undefined {
  const s = nonEmpty(value);
  if (s !== undefined) {
    const d = new Date(s);
    if (!Number.isNaN(d.valueOf())) return d.toISOString();
  }
  const n = finite(value);
  if (n !== undefined) {
    const d = new Date(n < 100_000_000_000 ? n * 1000 : n);
    if (!Number.isNaN(d.valueOf())) return d.toISOString();
  }
  return undefined;
}
function percent(value: unknown): number | undefined {
  const n = finite(value);
  return n === undefined ? undefined : Math.max(0, Math.min(100, n));
}
function bearerHeaders(
  token: string | undefined,
  extra: Record<string, string> = {},
): Record<string, string> {
  return token === undefined ? { ...extra } : { Authorization: `Bearer ${token}`, ...extra };
}
function endpoint(base: string, path: string): string {
  return `${base.replace(/\/$/u, "")}${path}`;
}
function providerName(
  provider: string | undefined,
  credential: ConnectCredential | undefined,
): string {
  return provider ?? credential?.vendor ?? "unknown";
}
function safeStatus(status: number): string {
  return `account usage request returned HTTP ${status}`;
}

async function jsonRequest(
  url: string,
  init: RequestInit,
  fetchImpl: typeof globalThis.fetch,
  timeoutMs: number,
): Promise<{ response?: Response; body?: unknown; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.min(MAX_TIMEOUT_MS, Math.max(1, timeoutMs)),
  );
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    let body: unknown;
    try {
      const declaredLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES)
        throw new Error("response too large");
      if (response.body === null) body = undefined;
      else {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          total += part.value.byteLength;
          if (total > MAX_RESPONSE_BYTES) {
            await reader.cancel();
            throw new Error("response too large");
          }
          chunks.push(part.value);
        }
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        body = JSON.parse(new TextDecoder().decode(bytes));
      }
    } catch {
      body = undefined;
    }
    if (!response.ok) return { response, body, error: safeStatus(response.status) };
    return { response, body };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.name === "AbortError"
          ? "account usage request timed out"
          : "account usage request failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseCodex(body: unknown, source: string): UsageAccount {
  const root = object(body) ?? {};
  const limits = object(root.rate_limit);
  const windows: UsageWindow[] = [];
  for (const [key, label] of [
    ["primary_window", "Session (5h)"],
    ["secondary_window", "Weekly"],
  ] as const) {
    const window = object(limits?.[key]);
    if (window === undefined) continue;
    const usedPercent = percent(window.used_percent);
    const resetAt = isoReset(window.reset_at);
    if (usedPercent !== undefined || resetAt !== undefined)
      windows.push({
        name: label,
        ...(usedPercent === undefined ? {} : { usedPercent }),
        ...(resetAt === undefined ? {} : { resetAt }),
      });
  }
  const credits = object(root.credits);
  const creditValue =
    credits === undefined
      ? undefined
      : (() => {
          const balance = finite(credits.balance);
          const currency = nonEmpty(credits.currency);
          return {
            ...(balance === undefined ? {} : { balance }),
            ...(credits.unlimited === true ? { unlimited: true } : {}),
            ...(currency === undefined ? {} : { currency }),
          };
        })();
  const plan = nonEmpty(root.plan_type);
  return {
    provider: "openai",
    ...(plan === undefined ? {} : { plan }),
    source,
    windows,
    ...(creditValue === undefined ? {} : { credits: creditValue }),
  };
}

function parseAnthropic(body: unknown): UsageAccount {
  const root = object(body) ?? {};
  const windows: UsageWindow[] = [];
  for (const [key, label] of [
    ["five_hour", "Session (5h)"],
    ["seven_day", "Weekly"],
    ["seven_day_opus", "Opus (weekly)"],
    ["seven_day_sonnet", "Sonnet (weekly)"],
  ] as const) {
    const window = object(root[key]);
    if (window === undefined) continue;
    const usedPercent = percent(window.utilization);
    const resetAt = isoReset(window.resets_at ?? window.reset_at);
    if (usedPercent !== undefined || resetAt !== undefined)
      windows.push({
        name: label,
        ...(usedPercent === undefined ? {} : { usedPercent }),
        ...(resetAt === undefined ? {} : { resetAt }),
      });
  }
  const extra = object(root.extra_usage);
  const credits =
    extra === undefined
      ? undefined
      : (() => {
          const used = finite(extra.used_credits);
          const limit = finite(extra.monthly_limit);
          const currency = nonEmpty(extra.currency);
          return {
            ...(used === undefined ? {} : { used }),
            ...(limit === undefined ? {} : { limit }),
            ...(currency === undefined ? {} : { currency }),
          };
        })();
  return {
    provider: "anthropic",
    source: "anthropic-oauth",
    windows,
    ...(credits === undefined ? {} : { credits }),
  };
}

function parseOpenRouter(creditsBody: unknown, keyBody: unknown): UsageAccount {
  const creditsRoot = object(creditsBody) ?? {};
  const keyRoot = object(keyBody) ?? {};
  const credits = object(creditsRoot.data) ?? creditsRoot;
  const key = object(keyRoot.data) ?? keyRoot;
  const totalCredits = finite(credits.total_credits);
  const totalUsage = finite(credits.total_usage);
  const rawRemaining =
    totalCredits !== undefined && totalUsage !== undefined
      ? totalCredits - totalUsage
      : finite(key.limit_remaining);
  const remaining =
    rawRemaining === undefined ? undefined : Math.round(rawRemaining * 1_000_000) / 1_000_000;
  const limit = finite(key.limit) ?? totalCredits;
  const currency = nonEmpty(credits.currency);
  const creditValue: UsageCredits = {
    ...(remaining === undefined ? {} : { balance: remaining }),
    ...(limit === undefined ? {} : { limit }),
    ...(totalUsage === undefined ? {} : { used: totalUsage }),
    ...(currency === undefined ? {} : { currency }),
  };
  const windows: UsageWindow[] = [];
  for (const [fields, label] of [
    [["daily_spend", "usage_daily"], "Daily"],
    [["weekly_spend", "usage_weekly"], "Weekly"],
    [["monthly_spend", "usage_monthly"], "Monthly"],
  ] as const) {
    const value = fields
      .map((field) => finite(credits[field] ?? key[field]))
      .find((entry) => entry !== undefined);
    if (value !== undefined) {
      const usedPercent = limit && limit > 0 ? Math.min(100, (value / limit) * 100) : undefined;
      windows.push({ name: label, ...(usedPercent === undefined ? {} : { usedPercent }) });
    }
  }
  const resetAt = isoReset(key.limit_reset);
  return {
    provider: "openrouter",
    source: "openrouter-api",
    windows,
    credits: creditValue,
    ...(resetAt && windows.length ? { windows: windows.map((w) => ({ ...w, resetAt })) } : {}),
  };
}

function parseBodyCooldown(body: unknown, now = Date.now()): string | undefined {
  const root = object(body);
  if (root === undefined) return undefined;
  const seconds = finite(root.resets_in_seconds ?? root.reset_in_seconds ?? root.retry_after);
  if (seconds !== undefined && seconds >= 0) return new Date(now + seconds * 1000).toISOString();
  const direct = isoReset(root.resets_at ?? root.reset_at ?? root.reset);
  if (direct !== undefined) return direct;
  for (const value of Object.values(root)) {
    const nested = parseBodyCooldown(value, now);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function mergeRateLimitBody(rate: UsageRateLimits, body: unknown, status: number): UsageRateLimits {
  if (status !== 429) return rate;
  const cooldownUntil = parseBodyCooldown(body);
  return rate.cooldownUntil !== undefined || cooldownUntil === undefined
    ? rate
    : { ...rate, cooldownUntil };
}

function headerReset(value: string | undefined, now = Date.now()): string | undefined {
  if (value === undefined) return undefined;
  const numeric = finite(value);
  if (numeric !== undefined && numeric < 1_000_000_000)
    return new Date(now + numeric * 1000).toISOString();
  const trimmed = value.trim();
  if (/^(?:\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d))+\s*$/iu.test(trimmed)) {
    let totalMs = 0;
    for (const [, amount, rawUnit] of trimmed.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/giu)) {
      const unitName = rawUnit?.toLowerCase() as "ms" | "s" | "m" | "h" | "d" | undefined;
      if (unitName === undefined) continue;
      const unit = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[unitName];
      totalMs += Number(amount) * unit;
    }
    if (Number.isFinite(totalMs)) return new Date(now + totalMs).toISOString();
  }
  return isoReset(value);
}

function parseHeaderRateLimits(headers: Headers, provider: string): UsageRateLimits {
  const get = (name: string): string | undefined => nonEmpty(headers.get(name));
  const buckets: RateLimitBucket[] = [];
  const add = (
    name: string,
    limitName: string,
    remainingName: string,
    resetName: string,
    unit?: string,
  ) => {
    const limit = finite(get(limitName));
    const remaining = finite(get(remainingName));
    const reset = headerReset(get(resetName));
    if (limit !== undefined || remaining !== undefined || reset !== undefined)
      buckets.push({
        name,
        ...(limit === undefined ? {} : { limit }),
        ...(remaining === undefined ? {} : { remaining }),
        ...(reset === undefined ? {} : { resetAt: reset }),
        ...(unit === undefined ? {} : { unit }),
      });
  };
  if (provider === "anthropic") {
    add(
      "requests",
      "anthropic-ratelimit-requests-limit",
      "anthropic-ratelimit-requests-remaining",
      "anthropic-ratelimit-requests-reset",
      "requests",
    );
    add(
      "tokens",
      "anthropic-ratelimit-tokens-limit",
      "anthropic-ratelimit-tokens-remaining",
      "anthropic-ratelimit-tokens-reset",
      "tokens",
    );
    add(
      "input tokens",
      "anthropic-ratelimit-input-tokens-limit",
      "anthropic-ratelimit-input-tokens-remaining",
      "anthropic-ratelimit-input-tokens-reset",
      "tokens",
    );
    add(
      "output tokens",
      "anthropic-ratelimit-output-tokens-limit",
      "anthropic-ratelimit-output-tokens-remaining",
      "anthropic-ratelimit-output-tokens-reset",
      "tokens",
    );
    for (const [name, utilization, reset] of [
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
      const raw = finite(get(utilization));
      const usedPercent =
        raw === undefined ? undefined : Math.max(0, Math.min(100, raw <= 1 ? raw * 100 : raw));
      const resetAt = headerReset(get(reset));
      if (usedPercent !== undefined || resetAt !== undefined)
        buckets.push({
          name,
          ...(usedPercent === undefined
            ? {}
            : { usedPercent, limit: 100, remaining: 100 - usedPercent }),
          ...(resetAt === undefined ? {} : { resetAt }),
        });
    }
  } else {
    add(
      "requests",
      "x-ratelimit-limit-requests",
      "x-ratelimit-remaining-requests",
      "x-ratelimit-reset-requests",
      "requests",
    );
    add(
      "requests (1h)",
      "x-ratelimit-limit-requests-1h",
      "x-ratelimit-remaining-requests-1h",
      "x-ratelimit-reset-requests-1h",
      "requests",
    );
    add(
      "tokens",
      "x-ratelimit-limit-tokens",
      "x-ratelimit-remaining-tokens",
      "x-ratelimit-reset-tokens",
      "tokens",
    );
    add(
      "tokens (1h)",
      "x-ratelimit-limit-tokens-1h",
      "x-ratelimit-remaining-tokens-1h",
      "x-ratelimit-reset-tokens-1h",
      "tokens",
    );
    for (const [name, usedHeader, resetHeader] of [
      ["codex-primary", "x-codex-primary-used-percent", "x-codex-primary-reset-after-seconds"],
      [
        "codex-secondary",
        "x-codex-secondary-used-percent",
        "x-codex-secondary-reset-after-seconds",
      ],
    ] as const) {
      const used = finite(get(usedHeader));
      const reset = headerReset(get(resetHeader));
      if (used !== undefined || reset !== undefined)
        buckets.push({
          name,
          ...(used === undefined
            ? {}
            : { limit: 100, remaining: Math.max(0, 100 - used), unit: "percent" }),
          ...(reset === undefined ? {} : { resetAt: reset }),
        });
    }
  }
  const retry = get("retry-after");
  const cooldownUntil = retry === undefined ? undefined : headerReset(retry);
  return { buckets, ...(cooldownUntil === undefined ? {} : { cooldownUntil }) };
}

function localOnly(env: NodeJS.ProcessEnv): boolean {
  const value = env.OMEGA_LOCAL_ONLY?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function preferRateLimits(live: UsageRateLimits, fallback: UsageRateLimits): UsageRateLimits {
  const buckets = live.buckets.length > 0 ? live.buckets : fallback.buckets;
  const cooldownUntil = live.cooldownUntil ?? fallback.cooldownUntil;
  return { buckets, ...(cooldownUntil === undefined ? {} : { cooldownUntil }) };
}

function cacheKey(
  options: FetchAccountUsageLimitsOptions,
  credential: ConnectCredential | undefined,
  env: NodeJS.ProcessEnv,
): string {
  const accountId = options.accountId ?? credential?.meta?.chatgptAccountId ?? "";
  return `${providerName(options.provider, credential)}|${options.baseUrl ?? ""}|${options.model ?? ""}|${accountId}|${localOnly(env) ? "local" : "remote"}`;
}

/** Fetch account quota only when explicitly called. Results are cached for 30 seconds unless refresh is set. */
export async function fetchAccountUsageLimits(
  options: FetchAccountUsageLimitsOptions = {},
): Promise<AccountUsageLimitsSnapshot> {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  let credential = options.credential;
  if (credential === undefined) {
    try {
      const store = await profileConnectStore(env).load();
      const requested = options.provider === "codex" ? "openai" : options.provider;
      credential =
        requested === undefined
          ? (store.credentials["openai-chatgpt"] ??
            store.credentials.openai ??
            store.credentials.anthropic ??
            store.credentials.openrouter)
          : requested === "openai" || requested === "openai-chatgpt"
            ? (store.credentials["openai-chatgpt"] ?? store.credentials.openai)
            : store.credentials[requested as keyof typeof store.credentials];
    } catch {
      credential = undefined;
    }
  }
  if (
    credential === undefined &&
    (options.provider === undefined ||
      options.provider === "openai" ||
      options.provider === "openai-chatgpt" ||
      options.provider === "codex")
  ) {
    const foreign = await readCodexCredential(env.HOME === undefined ? {} : { home: env.HOME });
    if (foreign.ok) credential = foreign.credential;
  }
  const envOpenRouterKey =
    credential === undefined &&
    options.token === undefined &&
    (options.provider === undefined || options.provider.toLowerCase().includes("openrouter"))
      ? nonEmpty(env.OPENROUTER_API_KEY)
      : undefined;
  const rawProvider =
    options.provider ??
    credential?.vendor ??
    (envOpenRouterKey !== undefined ? "openrouter" : "unknown");
  const provider = rawProvider.toLowerCase().includes("anthropic")
    ? "anthropic"
    : rawProvider.toLowerCase().includes("openrouter")
      ? "openrouter"
      : rawProvider.toLowerCase().includes("openai") || rawProvider.toLowerCase().includes("codex")
        ? "openai"
        : rawProvider;
  const key = cacheKey(options, credential, env);
  const cached = cache.get(key);
  if (!options.refresh && cached !== undefined && now() - cached.at < CACHE_TTL_MS)
    return cached.value;
  const fetchedAt = new Date(now()).toISOString();
  let capturedRate: UsageRateLimits | undefined = options.rateLimits;
  if (capturedRate === undefined) {
    try {
      const core = await import("@omega/core");
      const wantedProvider = provider.toLowerCase();
      const snapshots = core
        .listProviderRateLimitSnapshots()
        .filter(
          (snapshot) =>
            snapshot.model === (options.model ?? snapshot.model) &&
            (snapshot.provider.toLowerCase() === wantedProvider ||
              wantedProvider.includes(snapshot.provider.toLowerCase())),
        );
      const latest = snapshots.sort((a, b) => b.capturedAt - a.capturedAt)[0];
      if (latest !== undefined) {
        capturedRate = {
          buckets: latest.buckets.map((bucket) => ({
            name: bucket.name,
            ...(bucket.limit === undefined ? {} : { limit: bucket.limit }),
            ...(bucket.remaining === undefined ? {} : { remaining: bucket.remaining }),
            ...(bucket.resetAt === undefined
              ? {}
              : { resetAt: new Date(bucket.resetAt).toISOString() }),
            ...(bucket.usedPercent === undefined ? {} : { usedPercent: bucket.usedPercent }),
          })),
          ...(latest.cooldownUntil === undefined
            ? {}
            : { cooldownUntil: new Date(latest.cooldownUntil).toISOString() }),
        };
      }
    } catch {
      /* core may be unavailable in a lightweight CLI path */
    }
  }
  const emptyRate = capturedRate ?? { buckets: [] };
  if (localOnly(env)) {
    const value: AccountUsageLimitsSnapshot = {
      account: {
        provider,
        source: "local",
        windows: [],
        unavailableReason: "OMEGA_LOCAL_ONLY is active; remote account usage was not fetched.",
      },
      rateLimits: emptyRate,
      fetchedAt,
    };
    cache.set(key, { at: now(), value });
    return value;
  }
  const token = reveal(
    options.token ??
      credential?.secret ??
      (envOpenRouterKey === undefined
        ? undefined
        : new RedactedSecret(envOpenRouterKey, "env:OPENROUTER_API_KEY")),
  );
  const accountId = options.accountId ?? credential?.meta?.chatgptAccountId;
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, options.timeoutMs ?? MAX_TIMEOUT_MS);
  let value: AccountUsageLimitsSnapshot;
  if (
    token === undefined &&
    (provider === "openai" ||
      provider === "openai-chatgpt" ||
      provider === "codex" ||
      provider === "anthropic" ||
      provider === "openrouter")
  ) {
    value = {
      account: {
        provider,
        source: "local",
        windows: [],
        unavailableReason: `No credentials configured for ${provider}; showing captured response-header limits instead.`,
      },
      rateLimits: emptyRate,
      fetchedAt,
    };
  } else if (provider === "openai" || provider === "openai-chatgpt" || provider === "codex") {
    const base = options.baseUrl ?? "https://chatgpt.com/backend-api/codex";
    const path = /backend-api/iu.test(base) ? "/wham/usage" : "/api/codex/usage";
    const result = await jsonRequest(
      endpoint(base, path),
      { headers: bearerHeaders(token, accountId ? { "ChatGPT-Account-Id": accountId } : {}) },
      fetchImpl,
      timeoutMs,
    );
    const rate = result.response
      ? preferRateLimits(
          mergeRateLimitBody(
            parseHeaderRateLimits(result.response.headers, "openai"),
            result.body,
            result.response.status,
          ),
          emptyRate,
        )
      : emptyRate;
    value =
      result.body !== undefined && result.error === undefined
        ? { account: parseCodex(result.body, "openai-oauth"), rateLimits: rate, fetchedAt }
        : {
            account: {
              provider: "openai",
              source: "openai-oauth",
              windows: [],
              unavailableReason: result.error ?? "OpenAI account usage unavailable.",
            },
            rateLimits: rate,
            fetchedAt,
          };
  } else if (provider === "anthropic") {
    const base = options.baseUrl ?? "https://api.anthropic.com";
    const result = await jsonRequest(
      endpoint(base, "/api/oauth/usage"),
      { headers: bearerHeaders(token, { "anthropic-beta": "oauth-2025-04-20" }) },
      fetchImpl,
      timeoutMs,
    );
    const rate = result.response
      ? preferRateLimits(
          mergeRateLimitBody(
            parseHeaderRateLimits(result.response.headers, "anthropic"),
            result.body,
            result.response.status,
          ),
          emptyRate,
        )
      : emptyRate;
    value =
      result.body !== undefined && result.error === undefined
        ? { account: parseAnthropic(result.body), rateLimits: rate, fetchedAt }
        : {
            account: {
              provider: "anthropic",
              source: "anthropic-oauth",
              windows: [],
              unavailableReason: `${result.error ?? "Anthropic account usage unavailable."}; showing captured response-header limits instead.`,
            },
            rateLimits: rate,
            fetchedAt,
          };
  } else if (provider === "openrouter") {
    const base =
      options.baseUrl ?? nonEmpty(env.OPENROUTER_BASE_URL) ?? "https://openrouter.ai/api/v1";
    const headers = bearerHeaders(token);
    const [credits, keyResult] = await Promise.all([
      jsonRequest(endpoint(base, "/credits"), { headers }, fetchImpl, timeoutMs),
      jsonRequest(endpoint(base, "/key"), { headers }, fetchImpl, timeoutMs),
    ]);
    const headerResponse = credits.response ?? keyResult.response;
    const rate = headerResponse
      ? preferRateLimits(
          mergeRateLimitBody(
            parseHeaderRateLimits(headerResponse.headers, "openrouter"),
            credits.body ?? keyResult.body,
            headerResponse.status,
          ),
          emptyRate,
        )
      : emptyRate;
    const creditsOk = credits.body !== undefined && credits.error === undefined;
    const keyOk = keyResult.body !== undefined && keyResult.error === undefined;
    value =
      creditsOk || keyOk
        ? {
            account: parseOpenRouter(
              creditsOk ? credits.body : undefined,
              keyOk ? keyResult.body : undefined,
            ),
            rateLimits: rate,
            fetchedAt,
          }
        : {
            account: {
              provider: "openrouter",
              source: "openrouter-api",
              windows: [],
              unavailableReason:
                credits.error ?? keyResult.error ?? "OpenRouter account usage unavailable.",
            },
            rateLimits: rate,
            fetchedAt,
          };
  } else {
    const base = options.baseUrl;
    value = {
      account: {
        provider,
        source: base ? `proxy via ${hostOf(base)}` : "proxy",
        windows: [],
        unavailableReason:
          "Proxy account usage endpoint is unavailable; showing captured response-header limits instead.",
      },
      rateLimits: emptyRate,
      fetchedAt,
    };
  }
  cache.set(key, { at: now(), value });
  return value;
}

function resetText(value: string | undefined, now = Date.now()): string {
  if (value === undefined) return "reset unknown";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "reset unknown";
  const minutes = Math.max(0, Math.ceil((date.valueOf() - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  const countdown = hours > 0 ? `${hours}h ${remainder}m` : `${remainder}m`;
  return `resets in ${countdown} (${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`;
}

export function formatAccountUsageLimitsText(snapshot: AccountUsageLimitsSnapshot): string {
  const lines = [
    `Account / Plan Limits (${snapshot.account.provider}${snapshot.account.plan ? ` · ${snapshot.account.plan}` : ""})`,
  ];
  for (const window of snapshot.account.windows) {
    const used =
      window.usedPercent === undefined ? "unknown" : `${Math.round(window.usedPercent)}% used`;
    const reset = resetText(window.resetAt);
    const filled = window.usedPercent === undefined ? 0 : Math.round(window.usedPercent / 10);
    lines.push(
      `${window.name.padEnd(16)} [${"█".repeat(filled)}${"░".repeat(10 - filled)}] ${used} · ${reset}`,
    );
  }
  const credits = snapshot.account.credits;
  if (credits !== undefined) {
    const suffix = credits.currency ? ` ${credits.currency}` : "";
    if (credits.unlimited) {
      lines.push("Credits          unlimited");
    } else if (credits.balance !== undefined) {
      const detail =
        credits.used !== undefined && credits.limit !== undefined
          ? ` (${credits.used}/${credits.limit} used)`
          : "";
      lines.push(`Credits          ${credits.balance}${suffix}${detail}`);
    } else if (credits.used !== undefined && credits.limit !== undefined) {
      lines.push(`Credits          ${credits.used}/${credits.limit}${suffix} used`);
    }
  }
  if (snapshot.account.unavailableReason)
    lines.push(`Unavailable      ${snapshot.account.unavailableReason}`);
  if (snapshot.rateLimits.buckets.length || snapshot.rateLimits.cooldownUntil !== undefined) {
    lines.push("Live Rate Limits");
    for (const bucket of snapshot.rateLimits.buckets) {
      const summary =
        bucket.remaining !== undefined || bucket.limit !== undefined
          ? `${bucket.remaining ?? "?"}/${bucket.limit ?? "?"}`
          : bucket.usedPercent !== undefined
            ? `${Math.round(bucket.usedPercent)}% used`
            : "?";
      lines.push(
        `  ${bucket.name}: ${summary}${bucket.resetAt ? ` · ${resetText(bucket.resetAt)}` : ""}`,
      );
    }
    if (snapshot.rateLimits.cooldownUntil !== undefined) {
      lines.push(`  cooldown: ${resetText(snapshot.rateLimits.cooldownUntil)}`);
    }
  }
  return lines.join("\n");
}

export const __testing = {
  parseCodex,
  parseAnthropic,
  parseOpenRouter,
  parseHeaderRateLimits,
  parseBodyCooldown,
  clearCache: () => cache.clear(),
};
