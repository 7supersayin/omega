import type { AccountPoolStrategy, ProviderAccount } from "./account.js";
import type { OmegaProviderStore } from "./provider-store.js";

export type PooledAccountHealth = "ok" | "cooldown" | "exhausted" | "revoked" | "expired";

export interface PooledAccountStatus {
  readonly index: number;
  readonly id: string;
  readonly providerId: string;
  readonly label: string;
  readonly authMode: string;
  readonly active: boolean;
  readonly status: PooledAccountHealth;
  readonly resetAt?: number;
  readonly resetInMs?: number;
  readonly requestCount: number;
  readonly lastUsedAt?: string;
  readonly hint?: string;
  readonly strategy: AccountPoolStrategy;
}

export interface ListPooledAccountStatusOptions {
  readonly providerId?: string;
  readonly now?: number;
}

export async function listPooledAccountStatuses(
  store: OmegaProviderStore,
  options: ListPooledAccountStatusOptions = {},
): Promise<readonly PooledAccountStatus[]> {
  const now = options.now ?? Date.now();
  const view = await store.list();
  const accounts = options.providerId === undefined
    ? view.accounts
    : view.accounts.filter((account) => account.providerId === options.providerId);
  return await Promise.all(accounts.map(async (account, index) => {
    const strategy = view.strategies[account.providerId] ?? view.strategies.default ?? "fill_first";
    const resetAt = Math.max(account.cooldownUntil ?? 0, account.quotaExhaustedUntil ?? 0) || undefined;
    const status = healthOf(account, now);
    return {
      index,
      id: account.id,
      providerId: account.providerId,
      label: account.label,
      authMode: account.authMethod,
      active: view.defaults[account.providerId] === account.id,
      status,
      ...(resetAt !== undefined ? { resetAt, resetInMs: Math.max(0, resetAt - now) } : {}),
      requestCount: account.requestCount ?? 0,
      ...(account.lastUsedAt !== undefined ? { lastUsedAt: account.lastUsedAt } : {}),
      ...(account.hint !== undefined ? { hint: account.hint } : {}),
      strategy,
    } satisfies PooledAccountStatus;
  }));
}

export function healthOf(account: ProviderAccount, now = Date.now()): PooledAccountHealth {
  if (account.status === "revoked" || account.status === "dead") return "revoked";
  if (account.status === "expired") return "expired";
  if ((account.quotaExhaustedUntil ?? 0) > now) return "exhausted";
  if ((account.cooldownUntil ?? 0) > now) return "cooldown";
  return "ok";
}

/** Return healthy accounts in the requested Hermes-compatible order, preserving primary first for fill_first. */
export function selectPooledAccounts(
  accounts: readonly ProviderAccount[],
  strategy: AccountPoolStrategy = "fill_first",
  now = Date.now(),
  cursor = 0,
): readonly ProviderAccount[] {
  const healthy = accounts.filter((account) => healthOf(account, now) === "ok");
  if (healthy.length < 2 || strategy === "fill_first") return healthy;
  if (strategy === "least_used") {
    return [...healthy].sort((a, b) => (a.requestCount ?? 0) - (b.requestCount ?? 0) || a.createdAt.localeCompare(b.createdAt));
  }
  if (strategy === "round_robin") {
    const offset = ((cursor % healthy.length) + healthy.length) % healthy.length;
    return [...healthy.slice(offset), ...healthy.slice(0, offset)];
  }
  const shuffled = [...healthy];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return shuffled;
}
