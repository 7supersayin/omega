/**
 * Same-provider credential failover for quota exhaustion.
 *
 * An account that reports it is out of credit goes to the end of the chain until its reset, in this process and, through
 * the persistent callback that records the deadline in providers.json, in the next one. It is still tried when no other
 * account can answer, so an account topped up early is found without waiting for the reset.
 */
import {
  carryModelProviderDefaults,
  keepInternalCallsOnGenerate,
  ModelFallbackError,
  ModelProviderHttpError,
  modelProviderDeclaration,
  OMEGA_MODEL_PROVIDER_PHYSICAL_MAP,
  withModelFallbacks,
  type ModelProvider,
} from "@omega/core";
import type { ProviderAccount } from "./account.js";
import { ownField } from "../own-fields.js";

/** A missing provider reset hint gets a bounded cooldown rather than a permanent lockout. */
export const DEFAULT_QUOTA_COOLDOWN_MS = 60 * 60 * 1000;
/** The longest cooldown recorded, whatever reset the provider names: a plan can be renewed or topped up before it. */
export const MAX_QUOTA_COOLDOWN_MS = 24 * 60 * 60 * 1000;
/** The cooldown for a per-minute limit reported without a wait of its own. */
export const RATE_LIMIT_COOLDOWN_MS = 60 * 1000;

// Explicit account-credit signals only. A bare "quota" or "usage limit" is also how per-minute rate limits read
// (Gemini's "Quota exceeded for metric ... per minute"), and those must not cool an account down for an hour.
const NO_CREDIT_TEXT =
  /insufficient[_ ]quota|out of credits?|insufficient (?:credits?|balance|funds)|credit balance is too low|billing[_ ](?:hard[_ ]limit|not[_ ]active)|exceeded[_ ]current[_ ]quota|used all available credits|monthly spending limit|plan[_ -]?limit/iu;
// OpenAI says this of an empty account, next to `insufficient_quota`. Gemini says it of its limit per minute too.
const UNCLEAR_QUOTA_TEXT = /exceeded your current quota/iu;
/** A limit whose vendor asks to wait no longer than this passes by itself. */
const SHORT_WAIT_MS = 5 * 60 * 1000;
// Gemini words its per-minute limit as a spent quota too; the metric it names, or the wait it asks for, tells them apart.
const PER_MINUTE_TEXT = /per[ _-]?(?:second|minute)/iu;
const PER_DAY_TEXT = /per[ _-]?(?:day|week|month)/iu;
// A wait of seconds or minutes, or Qwen's name for its limit of tokens per minute.
const PASSES_TEXT =
  /(?:retry|try again) (?:in|after) \d|"retryDelay"|#token-limit|AllocationQuota|allocated quota/iu;
const RETRY_IN_TEXT = /retry in (\d{1,6}(?:\.\d{1,9})?) ?s/iu;

export interface QuotaAccountProvider {
  readonly account: ProviderAccount;
  readonly provider: ModelProvider;
}

/** `error` with the causes and aggregated errors under it, nearest first and bounded. */
function errorEntries(error: unknown): readonly object[] {
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  for (let index = 0; index < pending.length && index < 8; index += 1) {
    const entry = pending[index];
    if (entry === null || (typeof entry !== "object" && typeof entry !== "function")) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    const { cause, errors } = entry as { cause?: unknown; errors?: unknown };
    if (cause !== undefined) pending.push(cause);
    if (Array.isArray(errors)) pending.push(...errors.slice(0, 8));
  }
  return [...seen];
}

function messageOf(entry: object): string {
  const message = (entry as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}

/** True for an account-level quota/credit exhaustion, not a temporary burst rate limit. */
export function isCredentialQuotaExhaustion(error: unknown): boolean {
  return errorEntries(error).some(
    (entry) =>
      NO_CREDIT_TEXT.test(messageOf(entry)) ||
      UNCLEAR_QUOTA_TEXT.test(messageOf(entry)) ||
      ownField(entry as { status?: unknown }, "status") === 402,
  );
}

/** True for sustained provider throttling that should move to another pooled credential. */
export function isCredentialRateLimit(error: unknown): boolean {
  return errorEntries(error).some((entry) => {
    const status = (entry as { status?: unknown }).status;
    const text = messageOf(entry);
    return (
      status === 429 ||
      /too many requests|rate limit|rate_limit|temporarily overloaded/iu.test(text)
    );
  });
}

/** OAuth responses that permanently invalidate one account's sign-in. */
const OAUTH_TERMINAL_CODE =
  /(?:^|[^a-z])(?:token_invalidated|token_revoked|invalid_grant|refresh_token_reused)(?:$|[^a-z])/iu;

function codeOf(entry: object): string {
  const code = (entry as { code?: unknown }).code;
  if (typeof code === "string") return code;
  const vendor = (entry as { vendor?: unknown }).vendor;
  if (vendor !== null && typeof vendor === "object") {
    const vendorCode = (vendor as { code?: unknown }).code;
    if (typeof vendorCode === "string") return vendorCode;
  }
  const error = (entry as { error?: unknown }).error;
  if (error !== null && typeof error === "object") {
    const errorCode = (error as { code?: unknown }).code;
    if (typeof errorCode === "string") return errorCode;
  }
  return "";
}

/** True when an OAuth provider says this account's token or grant is permanently unusable. */
export function isOAuthTerminalError(error: unknown): boolean {
  return errorEntries(error).some((entry) =>
    OAUTH_TERMINAL_CODE.test(`${codeOf(entry)} ${messageOf(entry)}`),
  );
}

/**
 * True when the provider says that the account has no credit or quota left, so sending the request again cannot help.
 * Gemini and Qwen give a limit per minute the words of a spent quota, so one that names a minute or a wait passes, unless
 * it names a day too. A short wait in the answer's headers counts as well, but not against words that only an empty
 * account gets, such as `insufficient_quota`.
 */
export function isSpentAccount(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const text = messageOf(error);
  if (PER_DAY_TEXT.test(text) && /quota/iu.test(text)) return true;
  if (PER_MINUTE_TEXT.test(text) || PASSES_TEXT.test(text)) return false;
  const refusedForGood =
    error instanceof ModelProviderHttpError && error.status === 429 && !error.refused;
  if (refusedForGood || NO_CREDIT_TEXT.test(text)) return true;
  const { retryAfterMs: wait } = error as { retryAfterMs?: unknown };
  return UNCLEAR_QUOTA_TEXT.test(text) && !(typeof wait === "number" && wait <= SHORT_WAIT_MS);
}

/** The persisted cooldown's end: the provider's own wait, else a minute for a per-minute limit and an hour otherwise. */
export function quotaExhaustedUntil(error: unknown, now = Date.now()): number {
  const delay = retryAfterMs(error) ?? DEFAULT_QUOTA_COOLDOWN_MS;
  return now + Math.min(MAX_QUOTA_COOLDOWN_MS, Math.max(0, delay));
}

function retryAfterMs(error: unknown): number | undefined {
  const entries = errorEntries(error);
  for (const entry of entries) {
    const headers = (entry as { headers?: unknown }).headers;
    if (headers !== null && typeof headers === "object") {
      for (const key of [
        "retry-after",
        "x-ratelimit-reset",
        "x-ratelimit-reset-requests",
        "x-ratelimit-reset-tokens",
      ]) {
        const raw = (headers as Record<string, unknown>)[key];
        const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
        if (Number.isFinite(value) && value >= 0)
          return value > 1_000_000_000
            ? Math.max(0, value * 1000 - Date.now())
            : value <= 86_400
              ? value * 1000
              : value;
      }
    }
    const stated = (entry as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof stated === "number" && Number.isFinite(stated) && stated >= 0) return stated;
    for (const key of ["reset_at", "resetAt"] as const) {
      const raw = (entry as Record<string, unknown>)[key];
      if (typeof raw === "string" && raw.trim().length > 0 && /[-:TZ]/iu.test(raw)) {
        const parsed = Date.parse(raw);
        if (Number.isFinite(parsed)) return Math.max(0, parsed - Date.now());
      }
      const absolute = Number(raw);
      if (!Number.isFinite(absolute) || absolute < 0) continue;
      if (absolute > 1_000_000_000_000) return Math.max(0, absolute - Date.now());
      if (absolute > 1_000_000_000) return Math.max(0, absolute * 1000 - Date.now());
      return absolute * 1000;
    }
  }
  const messages = entries.map(messageOf);
  // A daily limit can also say "retry in 12s"; its account is spent for longer than that.
  if (messages.some((message) => PER_DAY_TEXT.test(message))) return undefined;
  for (const message of messages) {
    const seconds = RETRY_IN_TEXT.exec(message)?.[1];
    if (seconds !== undefined) return Math.ceil(Number(seconds) * 1000);
  }
  return messages.some((message) => PER_MINUTE_TEXT.test(message))
    ? RATE_LIMIT_COOLDOWN_MS
    : undefined;
}

/**
 * The accounts to try for one request: every account out of its cooldown, in the store's default-first order, then the
 * ones still cooling down, soonest reset first, so an account topped up early answers before the request is refused.
 */
export function quotaAccountsToTry(
  accounts: readonly ProviderAccount[],
  now = Date.now(),
): readonly ProviderAccount[] {
  const usable = accounts.filter(
    (account) => account.status === "active" || account.status === "unverified",
  );
  return readyFirst(
    usable,
    (account) => Math.max(account.quotaExhaustedUntil ?? 0, account.cooldownUntil ?? 0),
    now,
  );
}

/** Accounts that can be tried now, preserving the provider store's default-first order. */
export function availableQuotaAccounts(
  accounts: readonly ProviderAccount[],
  now = Date.now(),
): readonly ProviderAccount[] {
  return accounts.filter(
    (account) =>
      (account.status === "active" || account.status === "unverified") &&
      (account.quotaExhaustedUntil === undefined || account.quotaExhaustedUntil <= now) &&
      (account.cooldownUntil === undefined || account.cooldownUntil <= now),
  );
}

function readyFirst<T>(items: readonly T[], until: (item: T) => number, now: number): readonly T[] {
  return [
    ...items.filter((item) => until(item) <= now),
    ...items.filter((item) => until(item) > now).sort((a, b) => until(a) - until(b)),
  ];
}

export interface QuotaAccountFallbackOptions {
  readonly candidates: readonly QuotaAccountProvider[];
  readonly markExhausted: (accountId: string, until: number) => void | Promise<void>;
  /** Persist a terminal OAuth failure for only the account that produced it. */
  readonly markRevoked?: (accountId: string, reason: string) => void | Promise<void>;
  /** Optional live check before sending on an account; returns false when the account was removed or rotated. */
  readonly verifyCredential?: (accountId: string) => boolean | Promise<boolean>;
}

/** One account of the chain. `cooldown` is shared by every rebuild of the chain around its physical providers. */
interface ChainAccount {
  readonly accountId: string;
  readonly authMode: "oauth" | "apiKey";
  readonly cooldown: { until: number };
  readonly revoked: { value: boolean };
  readonly provider: ModelProvider;
}

/**
 * Build one provider that tries each account in order. Its id is the primary's model id, and so is the id of every
 * account's provider that {@link OMEGA_MODEL_PROVIDER_PHYSICAL_MAP} hands out, so a meter prices each account's call by
 * that model. Account ids stay inside one request's chain and never reach provider error text.
 * A single account is returned as it is: with nothing to rotate to, its own error reaches the user
 * and no cooldown is recorded.
 */
export function withQuotaAccountFallback(options: QuotaAccountFallbackOptions): ModelProvider {
  if (options.candidates.length === 0)
    throw new Error("Cannot build a quota fallback with no accounts.");
  const primaryAuthMode = /oauth/iu.test(options.candidates[0]!.account.authMethod)
    ? "oauth"
    : "apiKey";
  const candidates = options.candidates.filter(
    ({ account }) => (/oauth/iu.test(account.authMethod) ? "oauth" : "apiKey") === primaryAuthMode,
  );
  if (
    candidates.length === 1 &&
    (options.markRevoked === undefined || primaryAuthMode !== "oauth")
  ) {
    return candidates[0]!.provider;
  }
  return accountChain(
    candidates.map(({ account, provider }) => ({
      accountId: account.id,
      authMode: /oauth/iu.test(account.authMethod) ? "oauth" : "apiKey",
      cooldown: { until: Math.max(account.quotaExhaustedUntil ?? 0, account.cooldownUntil ?? 0) },
      revoked: { value: account.status === "revoked" || account.status === "dead" },
      provider,
    })),
    options.markExhausted,
    options.markRevoked,
    options.verifyCredential,
  );
}

function accountChain(
  accounts: readonly ChainAccount[],
  markExhausted: QuotaAccountFallbackOptions["markExhausted"],
  markRevoked: QuotaAccountFallbackOptions["markRevoked"],
  verifyCredential?: QuotaAccountFallbackOptions["verifyCredential"],
): ModelProvider {
  const primary = accounts[0]!.provider;
  const chain = (): ModelProvider =>
    requestChain(accounts, markExhausted, markRevoked, verifyCredential);
  const composite: ModelProvider = {
    id: primary.id,
    get supports() {
      return primary.supports;
    },
    get toolResultMedia() {
      return primary.toolResultMedia;
    },
    // Every account serves the same model over the same route, so the primary's claims hold for all of them.
    ...modelProviderDeclaration(primary),
    ...(primary.honorsMaxOutputTokens !== undefined
      ? { honorsMaxOutputTokens: primary.honorsMaxOutputTokens }
      : {}),
    ...(primary.hardBudget !== undefined ? { hardBudget: primary.hardBudget } : {}),
    ...(primary.billing !== undefined ? { billing: primary.billing } : {}),
    ...(primary.smokeContract !== undefined ? { smokeContract: primary.smokeContract } : {}),
    ...(primary.countTokens !== undefined
      ? { countTokens: primary.countTokens.bind(primary) }
      : {}),
    [OMEGA_MODEL_PROVIDER_PHYSICAL_MAP]: (map) =>
      accountChain(
        accounts.map((account) => ({ ...account, provider: map(account.provider) })),
        markExhausted,
        markRevoked,
        verifyCredential,
      ),
    async generate(request) {
      try {
        return await chain().generate(request);
      } catch (error) {
        throw lastAccountError(error);
      }
    },
    ...(primary.stream !== undefined
      ? {
          async *stream(request: Parameters<NonNullable<ModelProvider["stream"]>>[0]) {
            try {
              yield* chain().stream!(request);
            } catch (error) {
              throw lastAccountError(error);
            }
          },
        }
      : {}),
  };
  carryModelProviderDefaults(primary, composite);
  return keepInternalCallsOnGenerate(primary, composite);
}

/** The chain for one request, in the order the cooldowns give now. Only its ids carry the account, for `onFailure`. */
function requestChain(
  accounts: readonly ChainAccount[],
  markExhausted: QuotaAccountFallbackOptions["markExhausted"],
  markRevoked: QuotaAccountFallbackOptions["markRevoked"],
  verifyCredential?: QuotaAccountFallbackOptions["verifyCredential"],
): ModelProvider {
  const eligibleAccounts = accounts.filter((account) => !account.revoked.value);
  const members = readyFirst(
    eligibleAccounts.length > 0 ? eligibleAccounts : accounts,
    (account) => account.cooldown.until,
    Date.now(),
  ).map((account) => ({ account, provider: chainMember(account, verifyCredential) }));
  return withModelFallbacks(
    members[0]!.provider,
    members.slice(1).map((member) => member.provider),
    {
      shouldFallback: (error) =>
        isCredentialQuotaExhaustion(error) ||
        isCredentialRateLimit(error) ||
        (members.some((member) => member.account.authMode === "oauth") &&
          isOAuthTerminalError(error)),
      onFailure: ({ providerId, error }) => {
        const account = members.find((member) => member.provider.id === providerId)?.account;
        if (account === undefined) return;
        if (account.authMode === "oauth" && isOAuthTerminalError(error)) {
          account.revoked.value = true;
          void Promise.resolve(markRevoked?.(account.accountId, terminalOAuthReason(error))).catch(
            () => undefined,
          );
          return;
        }
        // With nothing to rotate to, never record a cooldown on a sole account.
        if (accounts.length === 1) return;
        // An account already cooling down, tried because no other could answer, keeps its reset and persisted record.
        if (account.cooldown.until > Date.now()) return;
        account.cooldown.until = quotaExhaustedUntil(error);
        void Promise.resolve(markExhausted(account.accountId, account.cooldown.until)).catch(
          () => undefined,
        );
      },
    },
  );
}

function chainMember(
  { accountId, cooldown, revoked, provider }: ChainAccount,
  verifyCredential?: QuotaAccountFallbackOptions["verifyCredential"],
): ModelProvider {
  const ensureCredentialCurrent = async (): Promise<void> => {
    if (revoked.value)
      throw new Error("Credentials for this account were revoked. Run /login or retry.");
    if (verifyCredential !== undefined && !(await verifyCredential(accountId))) {
      throw new Error(
        "Credentials for this account were removed or changed during the turn. Run /login or retry.",
      );
    }
  };
  return {
    id: `${provider.id}\u001f${accountId}`,
    supports: provider.supports,
    ...(provider.toolResultMedia !== undefined
      ? { toolResultMedia: provider.toolResultMedia }
      : {}),
    ...modelProviderDeclaration(provider),
    async generate(request) {
      await ensureCredentialCurrent();
      const response = await provider.generate(request);
      cooldown.until = 0;
      return response;
    },
    ...(provider.stream !== undefined
      ? {
          async *stream(request: Parameters<NonNullable<ModelProvider["stream"]>>[0]) {
            await ensureCredentialCurrent();
            yield* provider.stream!(request);
            cooldown.until = 0;
          },
        }
      : {}),
  };
}

function terminalOAuthReason(error: unknown): string {
  const text = errorEntries(error)
    .map((entry) => `${codeOf(entry)} ${messageOf(entry)}`)
    .join(" ");
  const match = text.match(/token_invalidated|token_revoked|invalid_grant|refresh_token_reused/iu);
  return match?.[0]?.toLowerCase() ?? "oauth_terminal";
}

/** When every account fails: the last one's own error ("out of credit", its status), not the chain's aggregate. */
function lastAccountError(error: unknown): unknown {
  return error instanceof ModelFallbackError ? (error.failures.at(-1)?.error ?? error) : error;
}
