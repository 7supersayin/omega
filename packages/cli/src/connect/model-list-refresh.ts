/**
 * Live model-list refresh: keeps the /model picker, `omega models` and the `--model` check current as
 * providers ship new models, without waiting for an Omega release.
 *
 * Sources, each settled on its own (one 401 or timeout never drops or overwrites another's list):
 *   - models.dev (https://models.dev/api.json), through `loadModelsDevCatalog` (connect/models-dev.ts);
 *   - the model-listing endpoint of each CONNECTED provider:
 *       openai      GET https://api.openai.com/v1/models                     Authorization: Bearer <API key>
 *       openrouter  GET https://openrouter.ai/api/v1/models                  (a public list: no credential is sent)
 *       google      GET https://generativelanguage.googleapis.com/v1beta/models   x-goog-api-key: <API key>
 *       anthropic   GET https://api.anthropic.com/v1/models                  x-api-key: <API key>
 *       ollama      GET <OLLAMA_HOST or localhost:11434>/api/tags            (connect/local-server-probe.ts)
 *
 * Cadence: the full-screen chat refreshes in the background at launch, at most once per
 * {@link MODEL_LIST_REFRESH_TTL_MS} (6 hours, from `~/.omega/model-list.json`), each request bounded by a
 * short timeout. `/model refresh`, the picker's "↻ refresh model list" row and `omega models refresh`
 * refresh now. `OMEGA_OFFLINE=1` (or `OMEGA_MODELS_DEV_REFRESH=0`) means no request at all: the cached
 * lists are used as they are. The bundled snapshot stays the offline fallback.
 *
 * Credentials: an API key goes only to its own provider's endpoint above, with redirects refused, and is
 * never written to the cache or put in a message. A ChatGPT sign-in (openai OAuth) is never sent here:
 * that route serves the Codex model list (connect/codex-models.ts), which the picker reads from the Codex
 * CLI's own cache each time it opens. A Claude sign-in token is never used; Anthropic lists only with an
 * API key. When OPENAI_BASE_URL or ANTHROPIC_BASE_URL sends the key to another host, that provider's
 * listing is skipped rather than sending the key to a host the chat does not use. So is the listing of a provider whose
 * key the managed settings do not permit.
 *
 * "New": a model id a refresh adds to a list that source has answered before. The first answer from
 * each source is a baseline (a provider's endpoint also lists years-old ids, and the bundled snapshot is
 * capped), so nothing is marked until that source answers again. Added ids keep a "new" mark in /model
 * for {@link NEW_MODEL_MARK_MS}. Pricing is never guessed: a model with no known rate shows
 * "price unknown".
 */
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeOpenAIBaseUrl } from "@omega/core";
import { hasUnfilledPart } from "./configured-endpoint.js";
import {
  baseUrlCharacterProblem,
  baseUrlProblem,
  isModelHidden,
  loadModelRegistry,
  overlayModelsForVendor,
} from "./model-registry-overlay.js";
import { readProviderKeyFile } from "./key-file.js";
import {
  MODELS_DEV_VENDOR_MAP,
  MODEL_LIST_CACHE_FILE,
  NEW_MODEL_MARK_MS,
  catalogModelIdsForVendor,
  loadModelsDevCatalog,
  sanitizeFirstSeen,
  sanitizeProviderListedLimits,
  sanitizeVendorLists,
  setProviderListedModels,
  type ProviderListedModelLimits,
  type VendorCatalog,
} from "./models-dev.js";
import { ollamaHostBaseUrl } from "./ollama-host.js";
import {
  MODEL_LIST_FETCH_TIMEOUT_MS,
  PROVIDER_LIST_VENDORS,
  type ProviderListVendor,
  dataModels,
  failureReason,
  getJson,
  listProviderModels,
  modelListOffline,
} from "./provider-model-list.js";
import {
  OmegaConnectStore,
  connectHomeDir,
  type ConnectConfig,
  type ConnectVendor,
} from "./store.js";
import { VENDOR_PROFILES, anthropicBaseUrlFromEnv, vendorEnvApiKey } from "./vendor-metadata.js";
import { companyKeyRefusal } from "../model-policy.js";
import { onlySharedKeySet } from "../startup-fast-path.js";

/** A refresh at full-screen chat launch runs at most this often (6 hours). */
export const MODEL_LIST_REFRESH_TTL_MS = 6 * 60 * 60 * 1000;

/** One source a refresh asks: models.dev or a provider's own endpoint. */
export type ModelListSource = "models.dev" | ProviderListVendor;

/** What one source did in a refresh. `reason` is an HTTP status, a timeout or why it was skipped: never a body or a key. */
export interface ModelListSourceResult {
  readonly source: ModelListSource;
  readonly status: "ok" | "failed" | "skipped";
  /** How many model ids the source listed (when `ok`). */
  readonly models?: number;
  readonly reason?: string;
  /** True when this was the source's first answer, recorded as the baseline for "new". */
  readonly baseline?: boolean;
}

/** The outcome of {@link refreshModelList}. Never carries a credential. */
export interface ModelListRefreshResult {
  /**
   * `refreshed`: at least one source answered. `failed`: every source asked failed, so the previous list was
   * kept. `cached`: no request was made (the last refresh is younger than the TTL, or the network is off in
   * tests). `offline`: OMEGA_OFFLINE=1 or OMEGA_MODELS_DEV_REFRESH=0.
   */
  readonly status: "refreshed" | "failed" | "cached" | "offline";
  /** Model ids this refresh added, per vendor (only from sources that had answered before). */
  readonly added: Readonly<Partial<Record<ConnectVendor, readonly string[]>>>;
  readonly addedCount: number;
  readonly custom?: readonly { readonly id: string; readonly loaded?: number; readonly added?: number; readonly error?: string }[];
  readonly sources: readonly ModelListSourceResult[];
  /** When the lists in use were last checked against the network (ms epoch), if ever. */
  readonly checkedAt?: number;
}

/** Options for {@link refreshModelList}; every side effect is injectable for tests. */
export interface RefreshModelListOptions {
  readonly env?: NodeJS.ProcessEnv;
  /** Injected fetch (defaults to the global one). */
  readonly fetch?: typeof fetch;
  /** Injected clock (ms epoch). */
  readonly now?: () => number;
  /** The Connect home that holds the caches and the stored credentials (defaults to `~/.omega`, profile-scoped). */
  readonly homeDir?: string;
  /**
   * `startup` honors the TTL and asks a local Ollama only when it is configured; `manual` (the /model
   * refresh, the picker row, `omega models refresh`) refreshes now and also asks a local Ollama.
   */
  readonly trigger?: "startup" | "manual";
  /** Per-request timeout (defaults to {@link MODEL_LIST_FETCH_TIMEOUT_MS}). */
  readonly timeoutMs?: number;
}

/** The on-disk cache (`~/.omega/model-list.json`, 0600). It holds model ids and timestamps only. */
interface ModelListCache {
  readonly version: 1;
  /** When a refresh last reached for the network (ms epoch); the TTL counts from here. */
  readonly checkedAt: number;
  /** The last list each provider's endpoint returned. A failed provider keeps its previous entry. */
  readonly providers: Partial<Record<ConnectVendor, readonly string[]>>;
  /** Context/output limits the provider reported for each model, when its listing includes them. */
  readonly limits: ProviderListedModelLimits;
  /** Sources that have answered at least once (their next answer can mark models new). */
  readonly baselined: readonly ModelListSource[];
  /** When a refresh first added each id, per vendor; entries older than the mark window are dropped. */
  readonly firstSeen: Partial<Record<ConnectVendor, Readonly<Record<string, number>>>>;
}

/** Whether a source answered, and how many ids it listed. */
type SourceOutcome =
  { readonly ok: true; readonly count: number } | { readonly ok: false; readonly reason: string };

/** How a provider will be asked, or why it will not. */
type ListingPlan =
  | { readonly kind: "list"; readonly key?: string; readonly optional?: true }
  | { readonly kind: "skip"; readonly reason: string }
  | { readonly kind: "absent" };

/** Refreshes run one at a time, so a manual refresh never races the launch refresh's cache write. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Refresh the model list, or load the cached one when no request is due. NEVER throws; a total failure
 * keeps the previous list and says so. The lists it lands in are read synchronously by the picker
 * (`catalogModelIdsForVendor`, `isNewCatalogModel`), so a caller may fire it and forget it.
 */
export function refreshModelList(
  options: RefreshModelListOptions = {},
): Promise<ModelListRefreshResult> {
  const run = queue.then(() => runRefresh(options));
  queue = run.catch(() => undefined);
  return run.catch(
    (): ModelListRefreshResult => ({ status: "failed", added: {}, addedCount: 0, sources: [] }),
  );
}

async function runRefresh(options: RefreshModelListOptions): Promise<ModelListRefreshResult> {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => Date.now());
  const dir = options.homeDir ?? connectHomeDir(env);
  const cache = await readModelListCache(dir);
  const firstSeen = pruneFirstSeen(cache?.firstSeen ?? {}, now());

  // Land what is already on disk first (no network): the models.dev cache and the provider lists. This
  // is also the "before" list a refresh compares against.
  await loadModelsDevCatalog({ env, cacheDir: dir, fetch: cacheOnlyFetch });
  setProviderListedModels(cache?.providers ?? {}, firstSeen, cache?.limits ?? {});

  if (modelListOffline(env)) {
    return { status: "offline", added: {}, addedCount: 0, sources: [], ...checked(cache) };
  }
  // Only the default global fetch outside tests reaches the real network; an injected fetch (tests)
  // always does, so a test stays hermetic and the App-mount refresh never makes a live request under vitest.
  if (options.fetch === undefined && env.VITEST !== undefined) {
    return { status: "cached", added: {}, addedCount: 0, sources: [], ...checked(cache) };
  }
  const trigger = options.trigger ?? "startup";
  if (
    trigger === "startup" &&
    cache !== undefined &&
    now() - cache.checkedAt < MODEL_LIST_REFRESH_TTL_MS
  ) {
    return { status: "cached", added: {}, addedCount: 0, sources: [], checkedAt: cache.checkedAt };
  }

  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? MODEL_LIST_FETCH_TIMEOUT_MS;
  const vendors = listVendors();
  const before = new Map(
    vendors.map((vendor) => [vendor, new Set(catalogModelIdsForVendor(vendor))]),
  );
  const baselinedBefore = new Set<ModelListSource>(cache?.baselined ?? []);

  const plans = await planProviderListings(env, dir, trigger);
  // Every source in parallel; each settles on its own and none can reject (both callees never throw).
  const [custom, modelsDev, providerResults] = await Promise.all([
    trigger === "manual"
      ? refreshAllCustomProviders(env, fetchImpl, timeoutMs)
      : [],
    refreshModelsDev(env, dir, fetchImpl),
    Promise.all(
      plans.map(async ({ vendor, plan }) => ({
        vendor,
        plan,
        settled:
          plan.kind === "list"
            ? await listProviderModels(vendor, plan.key, env, fetchImpl, timeoutMs)
            : undefined,
      })),
    ),
  ]);

  const providers: Partial<Record<ConnectVendor, readonly string[]>> = {
    ...(cache?.providers ?? {}),
  };
  const limits: ProviderListedModelLimits = { ...(cache?.limits ?? {}) };
  const sources: ModelListSourceResult[] = [];
  const baselined = new Set(baselinedBefore);
  sources.push(sourceResult("models.dev", modelsDev.outcome, baselinedBefore));
  if (modelsDev.outcome.ok) baselined.add("models.dev");
  for (const { vendor, plan, settled } of providerResults) {
    if (plan.kind === "skip") {
      sources.push({ source: vendor, status: "skipped", reason: plan.reason });
      continue;
    }
    if (settled === undefined) continue;
    if (plan.kind === "list" && plan.optional === true && !settled.ok) continue;
    sources.push(
      sourceResult(
        vendor,
        settled.ok ? { ok: true, count: settled.models.length } : settled,
        baselinedBefore,
      ),
    );
    if (settled.ok) {
      providers[vendor] = settled.models;
      if (settled.limits !== undefined) limits[vendor] = settled.limits;
      baselined.add(vendor);
    }
  }
  setProviderListedModels(providers, firstSeen, limits);

  // "New": in the list now, not before, and named by a source that had answered before.
  const stamp = now();
  const added: Partial<Record<ConnectVendor, readonly string[]>> = {};
  let addedCount = 0;
  const nextFirstSeen: Partial<Record<ConnectVendor, Readonly<Record<string, number>>>> = {
    ...firstSeen,
  };
  for (const vendor of vendors) {
    const was = before.get(vendor) ?? new Set<string>();
    const fromModelsDev = new Set(
      baselinedBefore.has("models.dev") ? (modelsDev.catalog[vendor]?.models ?? []) : [],
    );
    const fromProvider = new Set(
      isProviderListVendor(vendor) && baselinedBefore.has(vendor) ? (providers[vendor] ?? []) : [],
    );
    const fresh = catalogModelIdsForVendor(vendor).filter(
      (id) => !was.has(id) && (fromModelsDev.has(id) || fromProvider.has(id)),
    );
    if (fresh.length === 0) continue;
    added[vendor] = fresh;
    addedCount += fresh.length;
    nextFirstSeen[vendor] = {
      ...(nextFirstSeen[vendor] ?? {}),
      ...Object.fromEntries(fresh.map((id) => [id, stamp])),
    };
  }
  setProviderListedModels(providers, nextFirstSeen, limits);

  const anyOk = custom.some(entry => !entry.error) || sources.some((source) => source.status === "ok");
  await writeModelListCache(dir, {
    version: 1,
    checkedAt: stamp,
    providers,
    limits,
    baselined: [...baselined].sort(),
    firstSeen: nextFirstSeen,
  });
  return { status: anyOk ? "refreshed" : "failed", added, addedCount, sources, ...(custom.length ? { custom } : {}), checkedAt: stamp };
}

/** Load the cached lists into memory without any request (for `omega models` and tests). Never throws. */
export async function loadCachedModelList(
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly homeDir?: string;
    readonly now?: () => number;
  } = {},
): Promise<void> {
  const env = options.env ?? process.env;
  const dir = options.homeDir ?? connectHomeDir(env);
  try {
    const cache = await readModelListCache(dir);
    setProviderListedModels(
      cache?.providers ?? {},
      pruneFirstSeen(cache?.firstSeen ?? {}, (options.now ?? Date.now)()),
      cache?.limits ?? {},
    );
  } catch {
    // the catalog alone stands
  }
}

// ---------------------------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------------------------

/** Every vendor whose list a refresh can change: the models.dev-mapped vendors plus Ollama. */
function listVendors(): readonly ConnectVendor[] {
  return [...(Object.keys(MODELS_DEV_VENDOR_MAP) as ConnectVendor[]), "ollama"];
}

/**
 * A fetch that never reaches the network, so `loadModelsDevCatalog` serves its disk cache (fresh or
 * stale) or the bundled snapshot. The launch refresh uses it inside the TTL.
 */
const cacheOnlyFetch: typeof fetch = () => Promise.reject(new Error("model list: cache only"));

/** Refresh models.dev now; on failure `loadModelsDevCatalog` keeps the stale disk cache or the snapshot. */
async function refreshModelsDev(
  env: NodeJS.ProcessEnv,
  dir: string,
  fetchImpl: typeof fetch,
): Promise<{
  readonly outcome: SourceOutcome;
  readonly catalog: Partial<Record<ConnectVendor, VendorCatalog>>;
}> {
  let outcome: { ok: boolean; reason: string } = { ok: false, reason: "network error" };
  const recording: typeof fetch = async (input, init) => {
    try {
      const response = await fetchImpl(input, init);
      outcome = response.ok
        ? { ok: true, reason: "" }
        : { ok: false, reason: `HTTP ${response.status}` };
      // A body that is not JSON sends `loadModelsDevCatalog` to its stale cache: count that as a failure too.
      const json = async (): Promise<unknown> => {
        try {
          return (await response.json()) as unknown;
        } catch (error) {
          outcome = { ok: false, reason: "unreadable answer" };
          throw error;
        }
      };
      return { ok: response.ok, status: response.status, json } as unknown as Response;
    } catch (error) {
      outcome = { ok: false, reason: failureReason(error) };
      throw error;
    }
  };
  const catalog = await loadModelsDevCatalog({ env, cacheDir: dir, fetch: recording, force: true });
  if (!outcome.ok) {
    return { outcome: { ok: false, reason: outcome.reason }, catalog };
  }
  const count = Object.values(catalog).reduce((sum, entry) => sum + (entry?.models.length ?? 0), 0);
  return { outcome: { ok: true, count }, catalog };
}

/** Which providers are connected and how each will be asked. Unconnected providers are left out. */
async function planProviderListings(
  env: NodeJS.ProcessEnv,
  dir: string,
  trigger: "startup" | "manual",
): Promise<readonly { readonly vendor: ProviderListVendor; readonly plan: ListingPlan }[]> {
  const homes = dir === connectHomeDir(env) ? keyHomes(env) : { own: dir, base: dir, profile: "" };
  const configs = new Map<string, ConnectConfig | undefined>();
  for (const home of new Set([homes.own, homes.base])) {
    // An unreadable store (loose permissions, malformed) lists nothing from it; env keys and key files still count.
    configs.set(home, await new OmegaConnectStore({ env, dir: home }).load().catch(() => undefined));
  }
  const out: { vendor: ProviderListVendor; plan: ListingPlan }[] = [];
  for (const vendor of PROVIDER_LIST_VENDORS) {
    const home = keyHomeOf(vendor, homes); // the key that a chat sends to this provider asks for its list too
    const plan = await planProviderListing(vendor, env, home, configs.get(home), trigger);
    const reason =
      plan.kind === "list" && plan.key !== undefined ? companyKeyRefusal(env, vendor) : undefined;
    if (reason !== undefined) out.push({ vendor, plan: { kind: "skip", reason } });
    else if (plan.kind !== "absent") out.push({ vendor, plan });
  }
  return out;
}

async function planProviderListing(
  vendor: ProviderListVendor,
  env: NodeJS.ProcessEnv,
  dir: string,
  config: ConnectConfig | undefined,
  trigger: "startup" | "manual",
): Promise<ListingPlan> {
  const stored = config?.credentials[vendor];
  if (vendor === "ollama" || vendor === "lmstudio") {
    // Keyless and local: ask when configured, and on every manual refresh so a newly started local
    // server can teach Omega its installed models and context limits.
    if (stored !== undefined || (vendor === "ollama" && ollamaHostBaseUrl(env) !== undefined)) return { kind: "list" };
    return trigger === "manual" ? { kind: "list", optional: true } : { kind: "absent" };
  }
  const fileKey = async (): Promise<string | undefined> =>
    await readProviderKeyFile(dir, vendor, VENDOR_PROFILES[vendor].aliases ?? []);
  const storedKey =
    stored?.authMode === "apiKey" ? stored.secret.reveal().trim() || undefined : undefined;
  if (vendor === "openrouter") {
    // OpenRouter's model list is public, so no credential is sent; a connected account is what asks for it.
    const connected =
      vendorEnvApiKey(vendor, env) !== undefined ||
      stored !== undefined ||
      (await fileKey()) !== undefined;
    return connected ? { kind: "list" } : { kind: "absent" };
  }
  if (vendor === "openai") {
    if (env.OPENAI_BASE_URL?.trim()) {
      return { kind: "skip", reason: "OPENAI_BASE_URL is set, so the key belongs to that host" };
    }
    if (stored?.authMode === "oauth") {
      return {
        kind: "skip",
        reason: "ChatGPT sign-in uses the Codex model list (read from the Codex CLI's cache)",
      };
    }
    const key = vendorEnvApiKey(vendor, env)?.value ?? (await fileKey()) ?? storedKey;
    return key !== undefined ? { kind: "list", key } : { kind: "absent" };
  }
  if (vendor === "anthropic") {
    if (anthropicBaseUrlFromEnv(env) !== undefined) {
      return { kind: "skip", reason: "ANTHROPIC_BASE_URL is set, so the key belongs to that host" };
    }
    // An Anthropic API key only. ANTHROPIC_AUTH_TOKEN is a bearer token for other hosts, and a Claude
    // sign-in token (stored OAuth, or an sk-ant-oat value) is never sent anywhere by Omega.
    const envKey = vendorEnvApiKey(vendor, env);
    const key =
      (envKey?.envVar === VENDOR_PROFILES.anthropic.apiKeyEnv ? envKey.value : undefined) ??
      (await fileKey()) ??
      storedKey;
    if (key === undefined) {
      return { kind: "absent" };
    }
    return key.startsWith("sk-ant-oat")
      ? { kind: "skip", reason: "a Claude sign-in token is never used; add an Anthropic API key" }
      : { kind: "list", key };
  }
  const fromEnv = vendorEnvApiKey(vendor, env);
  const key = (fromEnv?.shared === true ? undefined : fromEnv?.value) ?? (await fileKey()) ?? storedKey;
  if (key !== undefined) return { kind: "list", key };
  // GOOGLE_API_KEY may be for another service: sent only when asked, and when nothing else is connected.
  if (fromEnv === undefined || trigger !== "manual") return { kind: "absent" };
  if (onlySharedKeySet(env)) return { kind: "list", key: fromEnv.value };
  const own = VENDOR_PROFILES[vendor].apiKeyEnv;
  return { kind: "skip", reason: `${fromEnv.envVar} may be for another service; set ${own} to include it` };
}

function sourceResult(
  source: ModelListSource,
  outcome: SourceOutcome,
  baselinedBefore: ReadonlySet<ModelListSource>,
): ModelListSourceResult {
  if (!outcome.ok) {
    return { source, status: "failed", reason: outcome.reason };
  }
  return {
    source,
    status: "ok",
    models: outcome.count,
    ...(baselinedBefore.has(source) ? {} : { baseline: true }),
  };
}

function isProviderListVendor(vendor: string): vendor is ProviderListVendor {
  return (PROVIDER_LIST_VENDORS as readonly string[]).includes(vendor);
}

// ---------------------------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------------------------

function checked(cache: ModelListCache | undefined): { readonly checkedAt?: number } {
  return cache !== undefined ? { checkedAt: cache.checkedAt } : {};
}

function pruneFirstSeen(
  firstSeen: Partial<Record<ConnectVendor, Readonly<Record<string, number>>>>,
  now: number,
): Partial<Record<ConnectVendor, Readonly<Record<string, number>>>> {
  const out: Partial<Record<ConnectVendor, Readonly<Record<string, number>>>> = {};
  for (const [vendor, marks] of Object.entries(firstSeen) as [
    ConnectVendor,
    Readonly<Record<string, number>>,
  ][]) {
    const kept = Object.entries(marks).filter(([, at]) => now - at < NEW_MODEL_MARK_MS);
    if (kept.length > 0) out[vendor] = Object.fromEntries(kept);
  }
  return out;
}

const SOURCES: readonly ModelListSource[] = ["models.dev", ...PROVIDER_LIST_VENDORS];

/** Refresh a single custom provider defined in providers.json, enforcing URL policy and overlay/hide merging. */
export async function refreshFileCustomProvider(
  def: import("../chat/custom-providers/types.js").CustomProviderDef,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  options?: { readonly explicit?: boolean },
): Promise<{ readonly id: string; readonly loaded?: number; readonly added?: number; readonly error?: string } | undefined> {
  const explicit = options?.explicit === true;
  const baseUrl = def.baseUrl;
  if (baseUrl === undefined || hasUnfilledPart(baseUrl)) {
    return explicit ? { id: def.id, error: `Not refreshing ${def.id}: its baseUrl is missing or incomplete.` } : undefined;
  }
  const key = def.keyless === true ? undefined : env[def.apiKeyEnv]?.trim();
  if (def.keyless !== true && !key) {
    return explicit ? { id: def.id, error: `Not refreshing ${def.id}: $${def.apiKeyEnv} is not set.` } : undefined;
  }
  const refusal = companyKeyRefusal(env, def.id, { address: baseUrl, added: true });
  if (refusal !== undefined) return { id: def.id, error: `Not refreshing ${def.id}: ${refusal}` };
  // Enforce the HTTPS-or-loopback policy before sending credentials to any custom provider endpoint.
  const urlRefusal = baseUrlCharacterProblem(baseUrl) ?? baseUrlProblem(baseUrl);
  if (urlRefusal !== undefined) return { id: def.id, error: `Not refreshing ${def.id}: ${urlRefusal}` };
  const trimmed = baseUrl.replace(/\/+$/u, "");
  const url =
    def.kind === "anthropic"
      ? `${trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`}/models?limit=1000`
      : `${normalizeOpenAIBaseUrl(baseUrl)}/models`;
  const headers: Record<string, string> =
    def.kind === "anthropic"
      ? { ...(key ? { "x-api-key": key } : {}), "anthropic-version": "2023-06-01" }
      : key
        ? { authorization: `Bearer ${key}` }
        : {};
  const body = await getJson(fetchImpl, url, headers, timeoutMs);
  if (!body.ok) {
    return { id: def.id, error: `Could not refresh ${def.id} (${body.reason}); kept its previous list.` };
  }
  const rows = dataModels(body.value);
  if (rows === undefined) {
    return { id: def.id, error: `Could not refresh ${def.id} (unreadable answer); kept its previous list.` };
  }
  const { rememberModelsOfAccount, rememberedModelsOfAccount } = await import("../chat/tui/model-catalog.js");
  const registry = loadModelRegistry({ env });
  const overlayIds = overlayModelsForVendor(def.id, registry).map((model) => model.id);
  const hasHides = registry.hide.length > 0 || registry.models.some((model) => model.hidden === true);
  const visible = (ids: readonly string[]): readonly string[] =>
    hasHides ? ids.filter((id) => !isModelHidden(def.id, id, registry)) : ids;
  const discovered = rows.map((row) => row.id);
  const previous = new Set([
    def.defaultModel,
    ...def.models,
    ...overlayIds,
    ...(rememberedModelsOfAccount(def.id) ?? []),
  ]);
  const added = visible(discovered).filter((id) => !previous.has(id)).length;
  const merged = visible(
    [...new Set([...discovered, def.defaultModel, ...def.models, ...overlayIds])].filter((id) => id.length > 0),
  );
  rememberModelsOfAccount(def.id, merged);
  return { id: def.id, loaded: discovered.length, added };
}

/** Refresh connected custom providers: authoritative providers.json first, then non-shadowed models.json entries. */
async function refreshAllCustomProviders(
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<readonly { readonly id: string; readonly loaded?: number; readonly added?: number; readonly error?: string }[]> {
  const { loadCustomProviders: loadCustomProvidersFile } = await import("../chat/custom-providers/load.js");
  const allFileProviders = loadCustomProvidersFile(env);
  // providers.json wins over same-ID entries in models.json (matching custom-providers/with-overlay.ts).
  const shadowedIds = new Set(allFileProviders.map((def) => def.id.toLowerCase()));
  const fileResults = await Promise.all(
    allFileProviders.map((def) => refreshFileCustomProvider(def, env, fetchImpl, timeoutMs)),
  );
  const overlayResults = await import("../models-registry-command.js")
    .then(({ refreshCustomModelProviders }) =>
      refreshCustomModelProviders({ env, fetch: fetchImpl, timeoutMs }, undefined, shadowedIds),
    )
    .catch(() => [{ id: "custom", error: "Check models.json and try again." }]);
  return [...fileResults.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined), ...overlayResults];
}

async function readModelListCache(dir: string): Promise<ModelListCache | undefined> {
  try {
    const parsed = JSON.parse(
      await readFile(path.join(dir, MODEL_LIST_CACHE_FILE), "utf8"),
    ) as Partial<Record<keyof ModelListCache, unknown>>;
    if (typeof parsed.checkedAt !== "number" || !Number.isFinite(parsed.checkedAt))
      return undefined;
    return {
      version: 1,
      checkedAt: parsed.checkedAt,
      providers: sanitizeVendorLists(parsed.providers),
      limits: sanitizeProviderListedLimits(parsed.limits),
      baselined: Array.isArray(parsed.baselined)
        ? SOURCES.filter((source) => (parsed.baselined as unknown[]).includes(source))
        : [],
      firstSeen: sanitizeFirstSeen(parsed.firstSeen),
    };
  } catch {
    return undefined;
  }
}

async function writeModelListCache(dir: string, cache: ModelListCache): Promise<void> {
  const file = path.join(dir, MODEL_LIST_CACHE_FILE);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // Private like every other file under ~/.omega; `mode` applies only on create, so chmod repairs an older file.
    await writeFile(file, `${JSON.stringify(cache)}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(file, 0o600);
  } catch {
    // best-effort: the in-memory lists already apply for this process
  }
}

// ---------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------

/** How many added ids the one-line summary names before "and N more". */
const NAMED_ADDED = 6;

/** The text `/model refresh`, the picker row and `omega models refresh` show for a result. */
export function formatModelListRefresh(result: ModelListRefreshResult): string {
  if (result.status === "offline") {
    return "model list not refreshed: offline mode (OMEGA_OFFLINE=1 or OMEGA_MODELS_DEV_REFRESH=0) makes no network request; the cached list is shown.";
  }
  if (result.status === "cached") {
    return "model list not refreshed: no request was made; the cached list is shown.";
  }
  const lines: string[] = [];
  if (result.status === "failed") {
    lines.push("model list refresh failed: kept the previous list.");
  } else {
    const names = Object.values(result.added).flatMap((ids) => ids ?? []);
    const shown = names.slice(0, NAMED_ADDED).join(", ");
    const more = names.length > NAMED_ADDED ? ` and ${names.length - NAMED_ADDED} more` : "";
    lines.push(
      result.addedCount > 0
        ? `model list updated: +${result.addedCount} new (${shown}${more})`
        : "model list updated: +0 new",
    );
  }
  for (const item of result.custom ?? []) lines.push(item.error ?? `Loaded ${item.loaded} models from ${item.id}`);
  const parts = result.sources.map((source) => {
    if (source.status === "ok") return `${source.source} ok`;
    if (source.status === "skipped")
      return `${source.source} skipped (${source.reason ?? "not asked"})`;
    return `${source.source} failed (${source.reason ?? "error"}; kept its previous list)`;
  });
  if (parts.length > 0) lines.push(`  ${parts.join(" · ")}`);
  const baseline = result.sources
    .filter((source) => source.baseline === true)
    .map((source) => source.source);
  if (baseline.length > 0) {
    lines.push(
      `  first answer from ${baseline.join(", ")}: kept as the baseline; models they add later are marked new in /model`,
    );
  }
  return lines.join("\n");
}

import { keyHomeOf, keyHomes } from "../chat/key-homes.js";
