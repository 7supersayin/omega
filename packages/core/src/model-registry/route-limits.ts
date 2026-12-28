/**
 * The numeric limits a route declares about itself, read from the built-in catalog.
 *
 * ONE place answers "how many tokens can this route produce?" for a provider class, so no class restates a
 * number. The answer matters beyond documentation: with no declared `outputTokens`, a hard spend budget
 * reserves, and sends as the request's `max_tokens`, a flat 1,024 (`model-output-reserve.ts`). A thinking
 * model spends that on reasoning: measured on `openrouter:google/gemini-3.5-flash` on a routed `omega os serve`
 * boot (2026-10-25), 842-982 of about 1,020 completion tokens went to reasoning, the executed verifier could parse
 * none of its 12 contract replies (11 cut off, 1 a canned error line), and every routed chat failed closed.
 *
 * A route neither the catalog nor the shipped limits know resolves to `undefined`, never to a guess, so its flat default
 * stays byte-identical.
 *
 * OpenRouter routing variants (`openai/gpt-5.5:nitro`) read their base model's limits: OpenRouter documents that
 * a routing variant changes only provider ordering or eligibility and that the model's metadata is the base
 * model's (https://openrouter.ai/docs/guides/routing/model-variants/overview, read 2026-11-18). Catalog variants
 * (`:free`, `:batch`, `:thinking`, `:extended`) are separate catalog entries whose limits can differ, so they
 * are kept, and any other suffix is left alone.
 */
import type { ModelProvider } from "../types.js";
import { modelContextWindow } from "../model-context-window.js";
import type { LimitValue, ModelLimits } from "./capabilities.js";
import { BUILTIN_MODELS } from "./builtin-models.js";
import { MODELS_DEV_LIMITS } from "./models-dev-limits.js";
import { builtinModelRegistry } from "./registry.js";

/**
 * OpenRouter's documented routing variants. Each changes only how a request is routed; the model's
 * context length, capabilities and parameters are the base model's.
 */
const OPENROUTER_ROUTING_VARIANTS: ReadonlySet<string> = new Set(["nitro", "floor", "exacto", "online"]);

/** The route a limits lookup is for: the model id sent on the wire, and the registry provider when known. */
export interface RouteModelLimitsQuery {
  /** The model id as the route spells it, such as `gemini-3.5-flash` or OpenRouter's `google/gemini-3.5-flash`. */
  readonly modelId: string;
  /** The registry provider (or alias) that serves the route, such as `openrouter` or `google`. */
  readonly providerId?: string;
}

/**
 * The limits a route declares, in this order:
 *
 *   1. the registry route for `providerId` and `modelId`, when the registry knows that model there (so a
 *      descriptor for the route itself, an OpenRouter-specific one included, always wins);
 *   2. otherwise, for a `<vendor>/<model>` id (how OpenRouter and other OpenAI-compatible hosts name another
 *      vendor's model), the built-in descriptor of `<model>` whose provider is exactly `<vendor>`:
 *      `google/gemini-3.5-flash` reads Google's `gemini-3.5-flash`;
 *   3. otherwise the numbers that ship with Omega for that model ({@link withShippedModelLimits}), which also fill in a
 *      limit the first two leave open;
 *   4. otherwise `undefined`.
 *
 * A descriptor that declares no limit at all counts as not knowing, so it never turns into an empty
 * declaration.
 *
 * On the OpenRouter route (`providerId` resolves to `openrouter`), both steps first drop OpenRouter routing
 * variants from the id (`openai/gpt-5.5:nitro:exacto` reads `openai/gpt-5.5`), keeping any catalog variant
 * (`openai/gpt-5.5:free:nitro` reads `openai/gpt-5.5:free`). The id sent on the wire is unchanged.
 */
export function routeModelLimits(query: RouteModelLimitsQuery): ModelLimits | undefined {
  const declared = declaredRouteLimits(query);
  return query.providerId === undefined ? declared : withShippedModelLimits(declared, query.providerId, query.modelId);
}

function declaredRouteLimits(query: RouteModelLimitsQuery): ModelLimits | undefined {
  const registry = builtinModelRegistry();
  // Only OpenRouter defines these suffixes: another host, or a route that names no provider, keeps the id as is.
  const modelId = query.providerId !== undefined && registry.provider(query.providerId)?.id === "openrouter"
    ? withoutOpenRouterRoutingVariants(query.modelId)
    : query.modelId;
  if (query.providerId !== undefined) {
    const resolved = registry.resolveRoute({
      ref: { providerId: query.providerId, modelId },
      // Reading what a route can produce is not a choice of route: an unlisted or deprecated model the
      // caller already chose keeps the same limits.
      allowUnlistedModel: true,
      allowDeprecated: true
    });
    if (resolved.ok && resolved.route.modelKnown && declaresAnyLimit(resolved.route.limits)) {
      return resolved.route.limits;
    }
  }
  const slash = modelId.indexOf("/");
  if (slash > 0 && slash < modelId.length - 1) {
    const vendor = modelId.slice(0, slash);
    const model = modelId.slice(slash + 1);
    const limits = BUILTIN_MODELS.find((descriptor) => descriptor.id === model && descriptor.providerId === vendor)?.limits;
    if (limits !== undefined && declaresAnyLimit(limits)) {
      return limits;
    }
  }
  return undefined;
}

/**
 * The id with OpenRouter routing variants dropped, following OpenRouter's resolution rule: split on `:`, keep
 * the first segment and every segment that is not a routing variant. Matching is exact and case-sensitive, so
 * an unknown suffix is never treated as a variant.
 */
export function withoutOpenRouterRoutingVariants(modelId: string): string {
  const [base, ...suffixes] = modelId.split(":");
  if (base === undefined || base === "" || suffixes.length === 0) {
    return modelId;
  }
  return [base, ...suffixes.filter((suffix) => !OPENROUTER_ROUTING_VARIANTS.has(suffix))].join(":");
}

function declaresAnyLimit(limits: ModelLimits): boolean {
  return limits.contextTokens !== undefined || limits.inputTokens !== undefined || limits.outputTokens !== undefined;
}

/** Vendors that `createProviderFromModel` reaches on a route of its own, outside the registry, by their models.dev id. */
const OWN_ROUTE_CATALOGS: Readonly<Record<string, string>> = { bedrock: "amazon-bedrock", vertex: "google" };

/** A local server's window is the one it loaded the model with, not the one models.dev lists. */
const LOCAL_SERVERS: ReadonlySet<string> = new Set(["lmstudio"]);

/** Each provider's rows, read on the first question about that provider. */
const tables = new Map<string, ReadonlyMap<string, ModelLimits>>();

/**
 * What ships with Omega: the limits models.dev lists for the models of the providers Omega serves. They answer only where
 * nothing else does. A model newer than the hand-written catalog used to declare no limits, so a hard spend budget sent
 * `max_tokens` 1,024 with every call and a longer answer was cut each time. Each number carries `source: "inferred"`,
 * the lowest trust, which only fills an unknown. A window is left out unless it is lower than the one a conversation with the
 * model is sized for without it (`model-context-window.ts`): a longer view costs more on every call.
 *
 * Returns `declared` with the shipped numbers of `providerId`'s `modelId` in the places it leaves open: the output limit when it
 * has none, the window when it states neither the context nor the input. `providerId` is a registry provider, an alias
 * or a models.dev id.
 */
export function withShippedModelLimits(declared: ModelLimits | undefined, providerId: string, modelId: string): ModelLimits | undefined {
  const needsWindow = declared?.contextTokens === undefined && declared?.inputTokens === undefined;
  if (!needsWindow && declared?.outputTokens !== undefined) return declared;
  const shipped = shippedModelLimits(providerId, modelId);
  if (shipped === undefined) return declared;
  const { contextTokens, inputTokens, outputTokens } = withoutWiderWindow(shipped, modelId);
  return {
    ...(needsWindow && contextTokens !== undefined ? { contextTokens } : {}),
    ...(needsWindow && inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...declared
  };
}

function withoutWiderWindow(limits: ModelLimits, modelId: string): ModelLimits {
  const window = limits.inputTokens ?? limits.contextTokens;
  if (window !== undefined && window.value < modelContextWindow(modelId).tokens) return limits;
  const { contextTokens: _context, inputTokens: _input, ...rest } = limits;
  return rest;
}

function shippedModelLimits(providerId: string, modelId: string): ModelLimits | undefined {
  const vendor = providerId.toLowerCase();
  const catalog = (Object.hasOwn(OWN_ROUTE_CATALOGS, vendor) ? OWN_ROUTE_CATALOGS[vendor] : builtinModelRegistry().provider(vendor)?.catalogProviderId) ?? vendor;
  const id = catalog === "openrouter" ? withoutOpenRouterRoutingVariants(modelId) : modelId;
  if (!Object.hasOwn(MODELS_DEV_LIMITS, catalog)) return undefined;
  let table = tables.get(catalog);
  if (table === undefined) tables.set(catalog, table = readModelLimitRows(MODELS_DEV_LIMITS[catalog]!));
  return table.get(id);
}

/**
 * The limits of a models.dev `api.json` payload for the providers Omega serves: per models.dev provider id, one row per
 * model, `<id> <context> <input> <output>` (0: not listed). Models with no output limit, and ids a row cannot hold, are left out.
 */
export function modelsDevLimitTables(api: unknown): Readonly<Record<string, string>> {
  const served = builtinModelRegistry().listProviders().map((provider) => provider.catalogProviderId);
  const ids = [...new Set([...served, ...Object.values(OWN_ROUTE_CATALOGS), "cohere"])].filter((id) => id !== undefined && !LOCAL_SERVERS.has(id)).sort();
  const field = (value: unknown, name: string): unknown => typeof value === "object" && value !== null && Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined;
  const tokens = (value: unknown): number => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
  const out: Record<string, string> = {};
  for (const id of ids as string[]) {
    const models = field(field(api, id), "models");
    const rows = typeof models !== "object" || models === null ? [] : Object.entries(models).flatMap(([key, model]) => {
      const name = field(model, "id") ?? key;
      const [context, input, output] = ["context", "input", "output"].map((limit) => tokens(field(field(model, "limit"), limit)));
      return output! > 0 && typeof name === "string" && /^[^\s`\\$]+$/.test(name) ? [`${name} ${context} ${input} ${output}`] : [];
    });
    if (rows.length > 0) out[id] = rows.sort().join("\n");
  }
  return out;
}

/** A listed window below this holds no conversation (or is a mistake in the list): the model counts as not listed. */
const SMALLEST_WINDOW = 1_024;

/** Rows of `<model id> <context> <input> <output>`, 0 for a number models.dev does not list. */
function readModelLimitRows(text: string): ReadonlyMap<string, ModelLimits> {
  const rows = new Map<string, ModelLimits>();
  for (const line of text.split("\n")) {
    const [id, ...numbers] = line.split(" ");
    if (!id || numbers.length !== 3) continue;
    const [contextTokens, inputTokens, outputTokens] = numbers.map((text): LimitValue | undefined => {
      const value = Number(text);
      return Number.isSafeInteger(value) && value > 0 ? { value, source: "inferred" } : undefined;
    });
    if ((contextTokens ?? inputTokens ?? { value: SMALLEST_WINDOW }).value < SMALLEST_WINDOW) continue;
    rows.set(id, Object.freeze({
      ...(contextTokens !== undefined ? { contextTokens } : {}),
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {})
    }));
  }
  return rows;
}

/**
 * Declares the limits of the model that `modelSpec` (`vendor:model`, or a bare OpenAI model id) names on the provider just
 * built from it, where the provider states none. Chat Completions providers read their own; the OpenAI Responses,
 * Anthropic, Bedrock, Cohere and models.dev routes get them here.
 */
export function withKnownLimits(modelSpec: string, provider: ModelProvider): ModelProvider {
  const declared = provider.limits;
  if (declared?.outputTokens !== undefined) return provider;
  const known = knownLimits(modelSpec);
  return known === undefined ? provider : Object.assign(provider, { limits: { ...known, ...statedLimits(declared) } });
}

/**
 * The limits of the model a spec names, all as `inferred`. The routes that get them here declared nothing before, so even a
 * catalog number stays the weaker claim: a run that fitted its calls under one budget, or sent more than the listed window,
 * keeps doing so.
 */
function knownLimits(modelSpec: string): ModelLimits | undefined {
  const colon = modelSpec.indexOf(":");
  const known = routeModelLimits({ providerId: colon > 0 ? modelSpec.slice(0, colon).toLowerCase() : "openai", modelId: modelSpec.slice(colon + 1) });
  return known === undefined ? undefined
    : Object.fromEntries(Object.entries(statedLimits(withoutWiderWindow(known, modelSpec))).map(([name, limit]: [string, LimitValue]) => [name, { value: limit.value, source: "inferred" }]));
}

function statedLimits(limits: ModelLimits | undefined): ModelLimits {
  return Object.fromEntries(Object.entries(limits ?? {}).filter(([, limit]) => limit !== undefined));
}
