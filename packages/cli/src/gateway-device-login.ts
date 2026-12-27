/**
 * The sign-in to the Future AGI gateway, without a word on the screen: `omega login --device` and `omega login --api-key` print around it,
 * and the chat shows it on a card.
 */
import {
  DEFAULT_GATEWAY_URL,
  loadGatewayAuth,
  normalizeGatewayUrl,
  saveGatewayAuth,
  type StoredGatewayAuth,
} from "./gateway-auth-store.js";
import {
  fetchGatewayWhoami,
  gatewayMonthlyQuota,
  pollGatewayDeviceAuth,
  startGatewayDeviceAuth,
  type GatewayCatalogModel,
  type GatewayDeviceStartResponse,
} from "./gateway-client.js";

/** The gateway that a sign-in goes to when nobody names one: the one of the environment, of the last sign-in, or Future AGI's own. */
export function gatewayAddress(env: NodeJS.ProcessEnv): string {
  const fromEnv = env["OMEGA_GATEWAY_URL"]?.trim() || env["AGENTCC_BASE_URL"]?.trim();
  if (fromEnv) return normalizeGatewayUrl(fromEnv);
  return loadGatewayAuth(env)?.gatewayUrl || DEFAULT_GATEWAY_URL;
}

/** What was saved, where, and the credit that the gateway named. */
export interface GatewaySignedIn {
  readonly kind: "signed-in";
  readonly saved: StoredGatewayAuth;
  readonly authPath: string;
  readonly balanceUsd: number | undefined;
  /** The model that this gateway begins with, when it lists one of Omega's defaults. */
  readonly first: GatewayCatalogModel | undefined;
}

export type GatewayDeviceLogin =
  GatewaySignedIn | { readonly kind: "expired" | "refused" | "no-answer" | "stopped" };

interface GatewayLoginOptions {
  readonly gatewayUrl: string;
  readonly env: NodeJS.ProcessEnv;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface GatewayDeviceLoginOptions extends GatewayLoginOptions {
  /** The address and the code are there. */
  readonly onStarted: (started: GatewayDeviceStartResponse) => void | Promise<void>;
  readonly pollIntervalMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /** Stops the waiting. A yes that comes after it is not saved. */
  readonly signal?: AbortSignal | undefined;
}

/** Asked at every sign-in anew: another account can have other models. */
async function firstModel({
  env,
  fetchImpl,
}: GatewayLoginOptions): Promise<GatewayCatalogModel | undefined> {
  const saved = loadGatewayAuth(env);
  if (saved === undefined) return undefined;
  const { askGatewayForFirst } = await import("./chat/gateway-first-model.js");
  return await askGatewayForFirst({ ...saved, env, fetchImpl });
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What `work` gives, or undefined as soon as `signal` says stop: nobody waits for an answer that is no longer wanted. */
async function unlessStopped<Result>(
  work: Promise<Result>,
  signal: AbortSignal | undefined,
): Promise<{ readonly given: Result } | undefined> {
  if (signal === undefined) return { given: await work };
  let stop = (): void => undefined;
  const stopped = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
  work.catch(() => undefined); // it may fail after the stop, when nobody listens
  const first = await Promise.race([work.then((given) => ({ given })), stopped]).finally(() =>
    signal.removeEventListener("abort", stop),
  );
  return signal.aborted ? undefined : first; // also when its answer came in the same moment
}

/** Asks the gateway for a code and waits until somebody says yes to it in a browser. Throws when the gateway gives none. */
export async function gatewayDeviceLogin(
  options: GatewayDeviceLoginOptions,
): Promise<GatewayDeviceLogin> {
  const { gatewayUrl, env, signal, sleep = wait } = options;
  const fetchImpl = options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {};
  const begun = await unlessStopped(startGatewayDeviceAuth({ gatewayUrl, ...fetchImpl }), signal);
  if (begun === undefined) return { kind: "stopped" };
  const started = begun.given;
  await options.onStarted(started);
  const everyMs = options.pollIntervalMs ?? started.interval * 1000;
  const pollIntervalMs = Number.isFinite(everyMs) && everyMs >= 10 ? everyMs : 1000;
  const longestMs = options.timeoutMs ?? started.expiresIn * 1000;
  const deadline = Date.now() + (Number.isFinite(longestMs) && longestMs > 0 ? longestMs : 600_000);
  while (Date.now() < deadline) {
    const answer = await unlessStopped(
      pollGatewayDeviceAuth({ gatewayUrl, deviceCode: started.deviceCode, ...fetchImpl }),
      signal,
    );
    if (answer === undefined) return { kind: "stopped" };
    const polled = answer.given;
    if (polled.status === "approved") {
      const monthlyQuota = gatewayMonthlyQuota(
        polled.monthlyLimitUsd,
        polled.monthlySpendUsd,
        polled.monthlyLimitSource,
      );
      const authPath = saveGatewayAuth(
        {
          gatewayUrl: polled.gatewayUrl ?? gatewayUrl,
          authMode: "device",
          accessToken: polled.accessToken,
          user: polled.user,
          org: polled.org,
          ...(polled.balanceUsd !== undefined ? { cachedBalanceUsd: polled.balanceUsd } : {}),
          ...(polled.monthlySpendUsd !== undefined
            ? { cachedMonthlySpendUsd: polled.monthlySpendUsd }
            : {}),
          ...(monthlyQuota !== undefined ? { monthlyQuota } : {}),
          ...(polled.expiresAt !== undefined ? { expiresAt: polled.expiresAt } : {}),
        },
        env,
      );
      return {
        kind: "signed-in",
        saved: loadGatewayAuth(env)!,
        authPath,
        balanceUsd: polled.balanceUsd,
        first: await firstModel(options),
      };
    }
    if (polled.status === "expired") return { kind: "expired" };
    if (polled.status === "invalid") return { kind: "refused" };
    if ((await unlessStopped(sleep(pollIntervalMs), signal)) === undefined)
      return { kind: "stopped" };
  }
  return { kind: "no-answer" };
}

/** Asks the gateway whose key this is, and saves it. Throws, and saves nothing, when it does not know the key or does not answer. */
export async function gatewayKeyLogin(
  options: GatewayLoginOptions & {
    readonly key: string;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<GatewaySignedIn | { readonly kind: "stopped" }> {
  const { gatewayUrl, env, key, signal } = options;
  const answer = await unlessStopped(
    fetchGatewayWhoami({
      gatewayUrl,
      accessToken: key,
      ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    }),
    signal,
  );
  if (answer === undefined) return { kind: "stopped" };
  const whoami = answer.given;
  const monthlyQuota = gatewayMonthlyQuota(
    whoami.monthlyLimitUsd,
    whoami.monthlySpendUsd,
    whoami.monthlyLimitSource,
  );
  const authPath = saveGatewayAuth(
    {
      gatewayUrl: whoami.gatewayUrl ?? gatewayUrl,
      authMode: "api_key",
      accessToken: key,
      user: whoami.user,
      org: whoami.org,
      cachedBalanceUsd: whoami.balanceUsd,
      cachedMonthlySpendUsd: whoami.monthlySpendUsd,
      ...(monthlyQuota !== undefined ? { monthlyQuota } : {}),
      ...(whoami.topUpUrl !== undefined ? { topUpUrl: whoami.topUpUrl } : {}),
      ...(whoami.expiresAt !== undefined ? { expiresAt: whoami.expiresAt } : {}),
    },
    env,
  );
  return {
    kind: "signed-in",
    saved: loadGatewayAuth(env)!,
    authPath,
    balanceUsd: whoami.balanceUsd,
    first: await firstModel(options),
  };
}
