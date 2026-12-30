import { randomBytes, scryptSync } from "node:crypto";
import { profileConnectStore } from "./profiles.js";
import { readCodexCredential } from "../connect/foreign-readers.js";
import { otherServerFor } from "../connect/other-server.js";
import { discoverLocalToolProxies } from "../connect/proxy-discover.js";
import { RedactedSecret } from "../connect/redacted-secret.js";
import type { ConnectCredential } from "../connect/store.js";
const CACHE_KEY_SALT = randomBytes(16);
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
const MAX_RESET_MS = 366 * 24 * 60 * 60 * 1000;
const MAX_BODY_DEPTH = 8;
const MAX_BODY_ENTRIES = 200;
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
function boundedDate(value: number, now = Date.now()): string | undefined {
  if (!Number.isFinite(value) || value < 0 || value > now + MAX_RESET_MS) return undefined;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  return date.toISOString();
}
function finiteIso(value: number): string | undefined {
  if (!Number.isFinite(value) || value < 0) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
function isoReset(value: unknown, now = Date.now()): string | undefined {
  const s = nonEmpty(value);
  if (s !== undefined) {
    const date = new Date(s);
    return boundedDate(date.getTime(), now);
  }
  const n = finite(value);
  if (n === undefined) return undefined;
  const epoch = n < 100_000_000_000 ? n * 1000 : n;
  return Number.isFinite(epoch) ? boundedDate(epoch, now) : undefined;
}
function durationMs(value: unknown): number | undefined {
  const n = finite(value);
  if (n !== undefined) {
    const duration = n * 1000;
    return Number.isFinite(duration) && duration >= 0 && duration <= MAX_RESET_MS
      ? duration
      : undefined;
  }
  if (typeof value !== "string") return undefined;
  if (!/^(?:\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d))+\s*$/iu.test(value)) return undefined;
  let total = 0;
  for (const [, amount, rawUnit] of value.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/giu)) {
    const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[
      rawUnit?.toLowerCase() as "ms" | "s" | "m" | "h" | "d"
    ];
    total += Number(amount) * unit;
    if (!Number.isFinite(total) || total > MAX_RESET_MS) return undefined;
  }
  return Number.isFinite(total) && total >= 0 ? total : undefined;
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
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const PROVIDER_HOSTS: Record<string, readonly string[]> = {
  openai: ["chatgpt.com", "api.openai.com"],
  anthropic: ["api.anthropic.com"],
  openrouter: ["openrouter.ai"],
};
function validateUrl(raw: string, allowedHosts: readonly string[]): URL | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (!(url.protocol === "http:" || url.protocol === "https:")) return undefined;
  if (url.username || url.password || url.search || url.hash || url.hostname === "")
    return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/u, "");
  const loopback = LOOPBACK_HOSTS.has(host);
  if (!loopback && !allowedHosts.some((allowed) => host === allowed)) return undefined;
  if (!loopback && url.port && url.port !== (url.protocol === "https:" ? "443" : "80"))
    return undefined;
  return url;
}
function endpoint(base: string, path: string): string {
  return `${base.replace(/\/$/u, "")}${path}`;
}
function credentialFingerprint(token: string | undefined): string {
  if (token === undefined) return "none";
  // Keyed per-process digest for in-memory cache invalidation only.
  return scryptSync(token, CACHE_KEY_SALT, 8).toString("hex");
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
function envProxyHost(provider: string, env: NodeJS.ProcessEnv): string | undefined {
  if (provider === "anthropic") return otherServerFor("anthropic", env)?.host;
  if (provider === "openai") {
    const raw = (Object.hasOwn(env, "OPENAI_BASE_URL") ? env.OPENAI_BASE_URL : undefined)?.trim();
    if (!raw) return undefined;
    const address =
      URL.canParse(raw) && ["http:", "https:"].includes(new URL(raw).protocol)
        ? raw
        : `https://${raw}`;
    const host = URL.canParse(address) ? new URL(address).host.toLowerCase() : "";
    return host === "" || host === "api.openai.com" || host === "chatgpt.com" ? undefined : host;
  }
  return undefined;
}
function localToolProxyHost(provider: string, env: NodeJS.ProcessEnv): string | undefined {
  const tool = provider === "anthropic" ? "claude" : provider === "openai" ? "codex" : undefined;
  if (tool === undefined) return undefined;
  try {
    return discoverLocalToolProxies(env).proxies.find((proxy) => proxy.tool === tool)?.host;
  } catch {
    return undefined;
  }
}
function oauthAuthFailureReason(
  provider: "openai" | "anthropic",
  status: number,
  proxyHost: string | undefined,
): string {
  const label = provider === "anthropic" ? "Anthropic" : "OpenAI";
  if (proxyHost !== undefined)
    return `Proxy route (${proxyHost}) does not expose vendor OAuth quota windows (HTTP ${status}); showing captured response-header limits instead.`;
  return `Vendor OAuth quota windows unavailable (HTTP ${status} — requires a direct ${label} OAuth sign-in, not an API or proxy key); showing captured response-header limits instead.`;
}

async function jsonRequest(
  url: string,
  init: RequestInit,
  fetchImpl: typeof globalThis.fetch,
  timeoutMs: number,
  allowedHosts: readonly string[],
): Promise<{ response?: Response; body?: unknown; error?: string }> {
  const first = validateUrl(url, allowedHosts);
  if (first === undefined) return { error: "account usage request rejected invalid URL" };
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.min(MAX_TIMEOUT_MS, Math.max(1, timeoutMs)),
  );
  let current = first;
  const headers = new Headers(init.headers);
  try {
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const response = await fetchImpl(current.toString(), {
        ...init,
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location === null) return { response, error: safeStatus(response.status) };
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          return { response, error: "account usage request rejected invalid redirect" };
        }
        const validated = validateUrl(next.toString(), allowedHosts);
        if (validated === undefined)
          return { response, error: "account usage request rejected invalid redirect" };
        if (validated.origin !== current.origin) headers.delete("authorization");
        current = validated;
        continue;
      }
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
    }
    return { error: "account usage request followed too many redirects" };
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
    ...(remaining === undefined ? {} : { balance: Math.max(0, remaining) }),
    ...(limit === undefined ? {} : { limit: Math.max(0, limit) }),
    ...(totalUsage === undefined ? {} : { used: Math.max(0, totalUsage) }),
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
      const usedPercent = limit && limit > 0 ? percent((value / limit) * 100) : undefined;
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
  const stack: Array<{ value: unknown; depth: number }> = [{ value: body, depth: 0 }];
  const visited = new WeakSet<object>();
  let entries = 0;
  while (stack.length > 0 && entries < MAX_BODY_ENTRIES) {
    const current = stack.pop();
    if (current === undefined) continue;
    const root = object(current.value);
    if (root === undefined || visited.has(root)) continue;
    visited.add(root);
    entries += 1;
    const duration = durationMs(
      root.resets_in_seconds ?? root.reset_in_seconds ?? root.retry_after,
    );
    if (duration !== undefined) return boundedDate(now + duration, now);
    const direct = isoReset(root.resets_at ?? root.reset_at ?? root.reset, now);
    if (direct !== undefined) return direct;
    if (current.depth >= MAX_BODY_DEPTH) continue;
    for (const value of Object.values(root)) stack.push({ value, depth: current.depth + 1 });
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
  if (numeric !== undefined && numeric < 1_000_000_000) {
    const duration = durationMs(numeric);
    return duration === undefined ? undefined : boundedDate(now + duration, now);
  }
  const trimmed = value.trim();
  if (/^(?:\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d))+\s*$/iu.test(trimmed)) {
    let totalMs = 0;
    for (const [, amount, rawUnit] of trimmed.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/giu)) {
      const unitName = rawUnit?.toLowerCase() as "ms" | "s" | "m" | "h" | "d" | undefined;
      if (unitName === undefined) continue;
      const unit = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[unitName];
      totalMs += Number(amount) * unit;
    }
    if (Number.isFinite(totalMs) && totalMs <= MAX_RESET_MS) return boundedDate(now + totalMs, now);
  }
  return isoReset(value, now);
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
  token: string | undefined,
): string {
  const accountId =
    options.accountId ?? credential?.meta?.chatgptAccountId ?? credential?.meta?.accountId ?? "";
  const proxyTag =
    options.baseUrl === undefined
      ? (envProxyHost(providerName(options.provider, credential), env) ?? "")
      : "";
  const authTag = credential?.authMode ?? "";
  return `${providerName(options.provider, credential)}|${options.baseUrl ?? ""}|${proxyTag}|${authTag}|${options.model ?? ""}|${accountId}|credential:${credentialFingerprint(token)}|${localOnly(env) ? "local" : "remote"}`;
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
  const token = reveal(
    options.token ??
      credential?.secret ??
      (envOpenRouterKey === undefined
        ? undefined
        : new RedactedSecret(envOpenRouterKey, "env:OPENROUTER_API_KEY")),
  );
  const key = cacheKey(options, credential, env, token);
  const cached = cache.get(key);
  if (!options.refresh && cached !== undefined && now() - cached.at < CACHE_TTL_MS)
    return cached.value;
  const fetchedAt = finiteIso(now()) ?? new Date().toISOString();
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
          buckets: latest.buckets.map((bucket) => {
            const resetAt = bucket.resetAt === undefined ? undefined : finiteIso(bucket.resetAt);
            return {
              name: bucket.name,
              ...(bucket.limit === undefined ? {} : { limit: bucket.limit }),
              ...(bucket.remaining === undefined ? {} : { remaining: bucket.remaining }),
              ...(resetAt === undefined ? {} : { resetAt }),
              ...(bucket.usedPercent === undefined ? {} : { usedPercent: bucket.usedPercent }),
            };
          }),
          ...(() => {
            const cooldownUntil =
              latest.cooldownUntil === undefined ? undefined : finiteIso(latest.cooldownUntil);
            return cooldownUntil === undefined ? {} : { cooldownUntil };
          })(),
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
  const accountId = options.accountId ?? credential?.meta?.chatgptAccountId;
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, options.timeoutMs ?? MAX_TIMEOUT_MS);
  const activeEnvProxyHost =
    options.baseUrl === undefined ? envProxyHost(provider, env) : undefined;
  const discoveredProxyHost =
    options.baseUrl === undefined ? localToolProxyHost(provider, env) : undefined;
  const nonOAuthStoredCredential =
    (Object.hasOwn(options, "token") ? options.token : undefined) === undefined &&
    options.baseUrl === undefined &&
    credential !== undefined &&
    credential.authMode !== "oauth";
  let value: AccountUsageLimitsSnapshot;
  if ((provider === "openai" || provider === "anthropic") && activeEnvProxyHost !== undefined) {
    value = {
      account: {
        provider,
        source: `proxy via ${activeEnvProxyHost}`,
        windows: [],
        unavailableReason: `Proxy route (${activeEnvProxyHost}) does not expose vendor OAuth quota windows; showing captured response-header limits instead.`,
      },
      rateLimits: emptyRate,
      fetchedAt,
    };
  } else if ((provider === "openai" || provider === "anthropic") && nonOAuthStoredCredential) {
    value = {
      account: {
        provider,
        source:
          discoveredProxyHost !== undefined
            ? `proxy via ${discoveredProxyHost}`
            : `${provider}-api-key`,
        windows: [],
        unavailableReason:
          discoveredProxyHost !== undefined
            ? `Proxy route (${discoveredProxyHost}) does not expose vendor OAuth quota windows; showing captured response-header limits instead.`
            : "API key authentication does not expose vendor OAuth quota windows; showing captured response-header limits instead.",
      },
      rateLimits: emptyRate,
      fetchedAt,
    };
  } else if (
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
        source: discoveredProxyHost !== undefined ? `proxy via ${discoveredProxyHost}` : "local",
        windows: [],
        unavailableReason:
          discoveredProxyHost !== undefined
            ? `Proxy route (${discoveredProxyHost}) does not expose vendor OAuth quota windows; showing captured response-header limits instead.`
            : `No credentials configured for ${provider}; showing captured response-header limits instead.`,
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
      PROVIDER_HOSTS.openai ?? [],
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
    const authStatus =
      result.response !== undefined &&
      (result.response.status === 401 || result.response.status === 403)
        ? result.response.status
        : undefined;
    value =
      result.body !== undefined && result.error === undefined
        ? { account: parseCodex(result.body, "openai-oauth"), rateLimits: rate, fetchedAt }
        : {
            account: {
              provider: "openai",
              source:
                authStatus !== undefined && discoveredProxyHost !== undefined
                  ? `proxy via ${discoveredProxyHost}`
                  : "openai-oauth",
              windows: [],
              unavailableReason:
                authStatus !== undefined
                  ? oauthAuthFailureReason("openai", authStatus, discoveredProxyHost)
                  : (result.error ?? "OpenAI account usage unavailable."),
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
      PROVIDER_HOSTS.anthropic ?? [],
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
    const authStatus =
      result.response !== undefined &&
      (result.response.status === 401 || result.response.status === 403)
        ? result.response.status
        : undefined;
    value =
      result.body !== undefined && result.error === undefined
        ? { account: parseAnthropic(result.body), rateLimits: rate, fetchedAt }
        : {
            account: {
              provider: "anthropic",
              source:
                authStatus !== undefined && discoveredProxyHost !== undefined
                  ? `proxy via ${discoveredProxyHost}`
                  : "anthropic-oauth",
              windows: [],
              unavailableReason:
                authStatus !== undefined
                  ? oauthAuthFailureReason("anthropic", authStatus, discoveredProxyHost)
                  : `${result.error ?? "Anthropic account usage unavailable."}; showing captured response-header limits instead.`,
            },
            rateLimits: rate,
            fetchedAt,
          };
  } else if (provider === "openrouter") {
    const base =
      options.baseUrl ?? nonEmpty(env.OPENROUTER_BASE_URL) ?? "https://openrouter.ai/api/v1";
    const headers = bearerHeaders(token);
    const [credits, keyResult] = await Promise.all([
      jsonRequest(
        endpoint(base, "/credits"),
        { headers },
        fetchImpl,
        timeoutMs,
        PROVIDER_HOSTS.openrouter ?? [],
      ),
      jsonRequest(
        endpoint(base, "/key"),
        { headers },
        fetchImpl,
        timeoutMs,
        PROVIDER_HOSTS.openrouter ?? [],
      ),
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
    const safePercent = percent(window.usedPercent);
    const used = safePercent === undefined ? "unknown" : `${Math.round(safePercent)}% used`;
    const reset = resetText(window.resetAt);
    const filled =
      safePercent === undefined ? 0 : Math.max(0, Math.min(10, Math.round(safePercent / 10)));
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
            ? `${Math.round(percent(bucket.usedPercent) ?? 0)}% used`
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
  validateUrl,
  clearCache: () => cache.clear(),
};
