/**
 * What a provider's own model-listing endpoint answers: the requests behind the model-list refresh (model-list-refresh.ts),
 * and the models that one key can use. It asks and reads, and keeps nothing.
 *
 * It loads none of the commands that edit the model registry. `omega code-worker` asks a key for its models too, and it
 * must not load the flags of `omega models`, `omega auth` and `omega connect` with that (code-worker-equals-form.test.ts
 * walks its imports, dynamic ones included).
 */
import { type ModelLimits, normalizeOpenAIBaseUrl } from "@omega/core";
import { hasUnfilledPart } from "./configured-endpoint.js";
import { probeLocalServer } from "./local-server-probe.js";
import { VENDOR_MODEL_CAP } from "./models-dev.js";
import type { ConnectVendor } from "./store.js";
import { anthropicBaseUrlFromEnv } from "./vendor-metadata.js";

/** Each provider request gives up after this long, so a hung endpoint never holds a refresh. */
export const MODEL_LIST_FETCH_TIMEOUT_MS = 6000;

/** The providers whose own model-listing endpoint a refresh asks. */
export const PROVIDER_LIST_VENDORS = [
  "openai",
  "openrouter",
  "google",
  "anthropic",
  "ollama",
  "lmstudio",
] as const;
export type ProviderListVendor = (typeof PROVIDER_LIST_VENDORS)[number];

/** The listing endpoints (the Ollama address comes from OLLAMA_HOST; see local-server-probe.ts). */
export const PROVIDER_MODEL_LIST_URLS = {
  openai: "https://api.openai.com/v1/models",
  openrouter: "https://openrouter.ai/api/v1/models",
  google: "https://generativelanguage.googleapis.com/v1beta/models",
  anthropic: "https://api.anthropic.com/v1/models",
} as const;

/** How many pages a paginated listing (Gemini, Anthropic) may take before it stops. */
const MAX_LIST_PAGES = 5;

/** OpenAI ids that are not chat models (embeddings, speech, images, moderation, legacy completions). */
const OPENAI_NON_CHAT_RE =
  /(?:embedding|moderation|whisper|transcribe|tts|dall-e|gpt-image|chatgpt-image|sora|realtime|babbage|davinci)/iu;

/** Whether a provider answered, and with which ids. */
export type Settled =
  | {
      readonly ok: true;
      readonly models: readonly string[];
      readonly limits?: Readonly<Record<string, ModelLimits>>;
    }
  | { readonly ok: false; readonly reason: string };

/**
 * True when OMEGA_OFFLINE=1 or OMEGA_MODELS_DEV_REFRESH=0: no model-list request of any kind, the same
 * switches the models.dev catalog has always honored.
 */
export function modelListOffline(env: NodeJS.ProcessEnv): boolean {
  return env.OMEGA_OFFLINE === "1" || env.OMEGA_MODELS_DEV_REFRESH === "0";
}

/** Ask one provider's endpoint for its model ids. Never throws. */
export async function listProviderModels(
  vendor: ProviderListVendor,
  key: string | undefined,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
  timeoutMs: number = MODEL_LIST_FETCH_TIMEOUT_MS,
): Promise<Settled> {
  try {
    switch (vendor) {
      case "ollama":
      case "lmstudio": {
        const probe = await probeLocalServer(vendor, {
          env,
          fetch: fetchImpl,
          timeoutMs: Math.min(timeoutMs, 2000),
          ...(vendor === "ollama" ? { includeModelDetails: true } : {}),
        });
        if (!probe.running) return { ok: false, reason: "not running" };
        if (!probe.listed) {
          const status = Object.hasOwn(probe, "status") ? probe.status : undefined;
          const reason = status !== undefined ? `HTTP ${status}` : "unreadable answer";
          return { ok: false, reason };
        }
        return {
          ok: true,
          models: capped(probe.models),
          ...(probe.limits !== undefined ? { limits: probe.limits } : {}),
        };
      }
      case "openrouter": {
        const body = await getJson(fetchImpl, PROVIDER_MODEL_LIST_URLS.openrouter, {}, timeoutMs);
        return body.ok ? modelsFrom(dataModels(body.value)) : body;
      }
      case "openai": {
        if (key === undefined) return { ok: false, reason: "no API key" };
        const body = await getJson(
          fetchImpl,
          PROVIDER_MODEL_LIST_URLS.openai,
          { authorization: `Bearer ${key}` },
          timeoutMs,
        );
        return body.ok
          ? modelsFrom(dataModels(body.value)?.filter((row) => !OPENAI_NON_CHAT_RE.test(row.id)))
          : body;
      }
      case "google": {
        if (key === undefined) return { ok: false, reason: "no API key" };
        const rows: ListedModel[] = [];
        let pageToken: string | undefined;
        for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
          const url = `${PROVIDER_MODEL_LIST_URLS.google}?pageSize=1000${pageToken !== undefined ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
          const body = await getJson(fetchImpl, url, { "x-goog-api-key": key }, timeoutMs);
          if (!body.ok) return body;
          const parsed = geminiPage(body.value);
          if (parsed === undefined) return { ok: false, reason: "unreadable answer" };
          rows.push(...parsed.models);
          pageToken = parsed.nextPageToken;
          if (pageToken === undefined) break;
        }
        return modelsFrom(rows);
      }
      case "anthropic": {
        if (key === undefined) return { ok: false, reason: "no API key" };
        const rows: ListedModel[] = [];
        let afterId: string | undefined;
        for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
          const url = `${PROVIDER_MODEL_LIST_URLS.anthropic}?limit=1000${afterId !== undefined ? `&after_id=${encodeURIComponent(afterId)}` : ""}`;
          const body = await getJson(
            fetchImpl,
            url,
            { "x-api-key": key, "anthropic-version": "2023-06-01" },
            timeoutMs,
          );
          if (!body.ok) return body;
          const pageModels = dataModels(body.value);
          if (pageModels === undefined) return { ok: false, reason: "unreadable answer" };
          rows.push(...pageModels);
          const record = body.value as { has_more?: unknown; last_id?: unknown };
          afterId =
            record.has_more === true && typeof record.last_id === "string"
              ? record.last_id
              : undefined;
          if (afterId === undefined) break;
        }
        return modelsFrom(rows);
      }
    }
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
}

/** The models a provider lists for `key`, asked at the address the chat sends its messages to. */
export async function modelsForKey(
  {
    vendor,
    baseUrl,
    key,
  }: { readonly vendor: ConnectVendor; readonly baseUrl: string; readonly key: string },
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
): Promise<readonly string[] | undefined> {
  if (modelListOffline(env)) return undefined;
  if (vendor === "gitlab" || vendor === "sarvam" || vendor === "github-copilot") return undefined; // they take no key as a bearer token
  if (vendor === "anthropic" && anthropicBaseUrlFromEnv(env) !== undefined) return undefined; // the key is for another server
  const other = vendor === "openai" ? env.OPENAI_BASE_URL?.trim() || undefined : undefined;
  const listing =
    other === undefined ? PROVIDER_LIST_VENDORS.find((name) => name === vendor) : undefined;
  if (listing !== undefined) {
    const settled = await listProviderModels(listing, key, env, fetchImpl, KEY_MODELS_TIMEOUT_MS);
    return settled.ok ? settled.models : undefined;
  }
  const address = other ?? baseUrl;
  if (address === "" || hasUnfilledPart(address)) return undefined;
  const body = await getJson(
    fetchImpl,
    `${normalizeOpenAIBaseUrl(address)}/models`,
    { authorization: `Bearer ${key}` },
    KEY_MODELS_TIMEOUT_MS,
  );
  const listed = body.ok ? modelsFrom(dataModels(body.value)) : body;
  return listed.ok ? listed.models : undefined;
}

/** A person waits for this answer. */
const KEY_MODELS_TIMEOUT_MS = 2500;

/** GET a JSON body with a timeout, refusing redirects (a key never follows one to another host). */
export async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Readonly<Record<string, string>>,
  timeoutMs: number,
): Promise<
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    try {
      return { ok: true, value: (await response.json()) as unknown };
    } catch {
      return { ok: false, reason: "unreadable answer" };
    }
  } catch (error) {
    return { ok: false, reason: controller.signal.aborted ? "timed out" : failureReason(error) };
  } finally {
    clearTimeout(timer);
  }
}

/** A provider model row with optional account/server-reported token limits. */
type ListedModel = { readonly id: string; readonly limits?: ModelLimits };

/** `data[].id` of an OpenAI-style list body, retaining any standard context-limit fields. */
export function dataModels(body: unknown): readonly ListedModel[] | undefined {
  const data =
    body !== null && typeof body === "object" ? (body as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) return undefined;
  return data.flatMap((row) => {
    if (row === null || typeof row !== "object") return [];
    const record = row as Record<string, unknown>;
    const id = record.id;
    if (typeof id !== "string" || id.trim().length === 0) return [];
    const limits = providerLimits(record);
    return limits === undefined ? [{ id: id.trim() }] : [{ id: id.trim(), limits }];
  });
}

/** Convert provider/model registry fields to provenance-preserving limits. */
function providerLimits(record: Record<string, unknown>): ModelLimits | undefined {
  const number = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
    }
    return undefined;
  };
  const context = number(
    "context_length",
    "contextLength",
    "max_context_length",
    "context_window",
    "max_model_len",
    "maxContextLength",
  );
  const input = number("input_tokens", "inputTokenLimit", "max_input_tokens", "maxInputTokens");
  const output = number(
    "output_tokens",
    "outputTokenLimit",
    "max_output_tokens",
    "maxOutputTokens",
  );
  if (context === undefined && input === undefined && output === undefined) return undefined;
  return {
    ...(context !== undefined
      ? { contextTokens: { value: context, source: "provider" as const } }
      : {}),
    ...(input !== undefined ? { inputTokens: { value: input, source: "provider" as const } } : {}),
    ...(output !== undefined
      ? { outputTokens: { value: output, source: "provider" as const } }
      : {}),
  };
}

/** One page of Gemini's models.list: model rows that generate content (`models/` stripped), and the next page token. */
function geminiPage(
  body: unknown,
): { readonly models: readonly ListedModel[]; readonly nextPageToken?: string } | undefined {
  if (body === null || typeof body !== "object") return undefined;
  const record = body as { models?: unknown; nextPageToken?: unknown };
  if (record.models !== undefined && !Array.isArray(record.models)) return undefined;
  const models = (Array.isArray(record.models) ? record.models : []).flatMap((row) => {
    if (row === null || typeof row !== "object") return [];
    const entry = row as Record<string, unknown>;
    const methods = Array.isArray(entry.supportedGenerationMethods)
      ? entry.supportedGenerationMethods
      : undefined;
    if (methods !== undefined && !methods.includes("generateContent")) return [];
    if (typeof entry.name !== "string" || entry.name.trim().length === 0) return [];
    const id = entry.name.trim().replace(/^models\//u, "");
    const limits = providerLimits(entry);
    return limits === undefined ? [{ id }] : [{ id, limits }];
  });
  const next =
    typeof record.nextPageToken === "string" && record.nextPageToken.length > 0
      ? record.nextPageToken
      : undefined;
  return next !== undefined ? { models, nextPageToken: next } : { models };
}

/** Sorted (the HTTP endpoints return no useful order), deduplicated and capped like the catalog. */
function modelsFrom(rows: readonly ListedModel[] | undefined): Settled {
  if (rows === undefined) return { ok: false, reason: "unreadable answer" };
  const byId = new Map<string, ModelLimits>();
  for (const row of rows) {
    if (row.limits !== undefined) byId.set(row.id, row.limits);
  }
  const models = capped(rows.map((row) => row.id).sort());
  const limits = Object.fromEntries(
    models.flatMap((id) => (byId.has(id) ? [[id, byId.get(id)!]] : [])),
  );
  return Object.keys(limits).length > 0 ? { ok: true, models, limits } : { ok: true, models };
}

/** Model ids deduplicated, in order, at most {@link VENDOR_MODEL_CAP} of them (whole ids, never a cut string). */
function capped(ids: readonly string[]): readonly string[] {
  return [...new Set(ids)].slice(0, VENDOR_MODEL_CAP);
}

/** A short, value-free reason for a failed request (never the error message, which may echo a URL). */
export function failureReason(error: unknown): string {
  const name =
    error !== null && typeof error === "object" ? (error as { name?: unknown }).name : undefined;
  return name === "TimeoutError" || name === "AbortError" ? "timed out" : "network error";
}
