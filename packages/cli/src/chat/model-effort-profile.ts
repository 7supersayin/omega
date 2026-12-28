/**
 * Model-aware reasoning effort and speed tiers: which `/effort` levels a model takes, whether its route
 * offers a fast tier, and what a session's settings resolve to on it.
 *
 * ONE table drives both the `/effort` menu and the request: the levels a picker offers are exactly the
 * levels the reasoning-effort wrapper sends, so a menu can never offer a level the wire then drops.
 *
 * Sources, most specific first:
 *   1. Codex CLI's model cache (`codex-catalog.ts`): on the ChatGPT-account backend, the row's
 *      `supported_reasoning_levels`, `default_reasoning_level` and speed tiers.
 *   2. The family table below, written from each vendor's published API surface:
 *      - Anthropic adaptive thinking takes `output_config.effort`: Claude 4.6 offers low/medium/high/max,
 *        4.7 and later add xhigh. Earlier models take a thinking budget, not an effort level.
 *        Fast mode (`speed: "fast"`) runs on api.anthropic.com for claude-opus-5-5, claude-fable-5-2 and
 *        claude-mythos-5-2.
 *      - OpenAI `reasoning.effort`: gpt-5, gpt-5.1, o-series and gpt-oss take low/medium/high, gpt-5.2 and
 *        later full-size models add xhigh, and the gpt-6 family goes up to max. Priority processing
 *        (`service_tier: "priority"`) is the fast tier on api.openai.com, for every model there and only when it is
 *        asked for, and on the ChatGPT-account backend for the models that list it.
 *      - Gemini 2.5 (thinking budget) and Gemini 3 (thinking level) take low/medium/high, except
 *        gemini-3-pro-preview (low and high only); Gemini 4 takes low/medium/high and, never sent a level
 *        before, keeps its own default until one is picked.
 *   3. Anything else takes no effort setting, and says so.
 *
 * The fast tier is decided apart from the levels: a model with no effort setting can still have one.
 */
import { codexModelReasoningCatalog } from "../connect/codex-catalog.js";
import { anthropicBaseUrlFromEnv } from "../connect/vendor-metadata.js";
import {
  CHAT_NATIVE_REASONING_EFFORTS,
  canonicalChatEffortMode,
  canonicalChatEffortSetting,
  type ChatEffortMode,
  type ChatNativeReasoningEffort,
} from "./operator-effort.js";

import { findOverlayModel, loadModelRegistry, modelKey, type OverlayModel } from "../connect/model-registry-overlay.js";
import { loadCustomProviders as loadCustomProvidersFile } from "./custom-providers/load.js";

/** The route a model is served on, including its explicit capability override. */
export interface ChatEffortRoute {
  readonly overlay?: OverlayModel;
  readonly customProvider?: boolean;
  readonly model: string;
  /** The provider id the request is routed by (often the model id itself). */
  readonly providerId?: string;
  /** The Connect vendor (`anthropic`, `openai`, `google`, `openrouter`, ...), when known. */
  readonly vendor?: string;
  /** How the route authenticates: OpenAI `oauth` is the ChatGPT-account backend. */
  readonly authMode?: "oauth" | "apiKey" | "unknown";
  /** True when `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` points the vendor at a proxy or another server. */
  readonly customBaseUrl?: boolean;
}

/**
 * The effort route for a session: the model, its provider id and vendor, the auth mode when known, and whether
 * the environment points the vendor at another base URL (the same variables the Connect backend honours).
 */
export function chatEffortRouteFor(input: {
  readonly model: string;
  readonly providerId?: string;
  readonly vendor?: string;
  readonly authMode?: "oauth" | "apiKey" | "unknown";
  readonly env?: Readonly<Record<string, string | undefined>>;
}): ChatEffortRoute {
  const env = input.env ?? process.env;
  const vendor = input.vendor?.trim().toLowerCase();
  const registry = vendor ? loadModelRegistry({ env: env as NodeJS.ProcessEnv }) : undefined;
  const customOverlay = registry?.providers.find((entry) => entry.id === vendor);
  const customFile = vendor
    ? loadCustomProvidersFile(env as NodeJS.ProcessEnv).find((entry) => entry.id.toLowerCase() === vendor)
    : undefined;
  const customProvider = customOverlay !== undefined || customFile !== undefined;
  // providers.json is authoritative over a shadowed same-ID entry in models.json (custom-providers/with-overlay.ts).
  const providerCapabilities = customFile !== undefined ? customFile.capabilities : customOverlay?.capabilities;
  const model = registry && findOverlayModel(input.model, vendor, registry);
  const customId = customFile?.id ?? customOverlay?.id;
  const overlay = providerCapabilities && customId !== undefined
    ? { provider: customId, id: input.model, ...model, capabilities: { ...providerCapabilities, ...model?.capabilities } }
    : model;
  const customBaseUrl =
    vendor === "anthropic"
      ? anthropicBaseUrlFromEnv(env) !== undefined
      : vendor === "openai"
        ? (env["OPENAI_BASE_URL"]?.trim() ?? "").length > 0
        : false;
  return {
    model: input.model,
    ...(customProvider ? { customProvider: true } : {}),
    ...(overlay ? { overlay } : {}),
    ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
    ...(vendor !== undefined && vendor.length > 0 ? { vendor } : {}),
    ...(input.authMode !== undefined ? { authMode: input.authMode } : {}),
    ...(customBaseUrl ? { customBaseUrl } : {}),
  };
}

/**
 * The OpenAI auth route a built provider serves, read off its route identity: the `codex` endpoint is the
 * subscription backend, `api` is OpenAI's API (an API key from the environment, a key file or the store alike).
 * Undefined for any other provider, or one with no route identity. This is the route the request actually takes,
 * so it decides the fast tier where the stored credential alone cannot (an environment key is never stored).
 */
export function openAiAuthModeFromProvider(
  provider:
    | { readonly route?: { readonly providerId: string; readonly endpointId: string } }
    | undefined,
): "oauth" | "apiKey" | undefined {
  const route = provider?.route;
  if (route === undefined || route.providerId !== "openai") return undefined;
  return route.endpointId === "codex" ? "oauth" : route.endpointId === "api" ? "apiKey" : undefined;
}

/**
 * True for the offline echo route (and its `omega-default` alias): no model runs there, so the effort commands
 * keep their model-agnostic receipts instead of describing a model.
 */
export function isEchoEffortRoute(route: Pick<ChatEffortRoute, "model" | "providerId">): boolean {
  return /\becho\b|\bomega-default\b/.test(
    routeLabel({
      model: route.model,
      ...(route.providerId !== undefined ? { providerId: route.providerId } : {}),
    }),
  );
}

/** A faster, higher-priced tier the route offers, with the one-line trade-off the operator reads before turning it on. */
export interface ChatFastTier {
  readonly kind: "anthropic-fast-mode" | "openai-priority" | "codex-fast";
  /** What the vendor calls it. */
  readonly label: string;
  /** One line: what it buys and what it costs. */
  readonly tradeoff: string;
  /** True when the route already sends this tier when nothing asks for a speed. No built-in route does. */
  readonly defaultOn: boolean;
}

export interface ChatModelEffortProfile {
  readonly model: string;
  /** The levels the model takes, lowest first. Empty: the model takes no effort setting. */
  readonly levels: readonly ChatNativeReasoningEffort[];
  /** The vendor's own default when a request names no effort (shown, never sent). */
  readonly modelDefault?: ChatNativeReasoningEffort;
  /**
   * False when the route has always run on the model's own default: nothing is sent until the operator picks
   * a level, so a session that never touches `/effort` keeps the request it always sent.
   */
  readonly sendsWhenUnset: boolean;
  /** A short family name for receipts (`Claude 4.6`, `GPT-5.5`, `Gemini 3`). */
  readonly family: string;
  readonly source: "codex-catalog" | "builtin" | "registry";
  readonly configuredDefault?: ChatNativeReasoningEffort | "off";
  readonly memoryKey?: string;
  /** True only for a first-party native vendor route matching its own model family; prevents bare-key cross-provider leakage. */
  readonly legacyBareKeyAllowed?: boolean;
  readonly sendsNone?: boolean;
  /** The fast tier this route offers, when it offers one. */
  readonly fast?: ChatFastTier;
  /** Why there are no levels, in words an operator can act on. Set exactly when `levels` is empty. */
  readonly noLevelsReason?: string;
}

/** After the name of a model that cannot be told how much to think. */
export const NO_LEVELS = "has no effort levels";

const LADDER: readonly ChatNativeReasoningEffort[] = ["minimal", ...CHAT_NATIVE_REASONING_EFFORTS];
const BASIC: readonly ChatNativeReasoningEffort[] = ["low", "medium", "high"];
const WITH_XHIGH: readonly ChatNativeReasoningEffort[] = ["low", "medium", "high", "xhigh"];
const WITH_MAX_NO_XHIGH: readonly ChatNativeReasoningEffort[] = ["low", "medium", "high", "max"];
const FULL: readonly ChatNativeReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];

/** Claude models whose fast mode is generally available on the Messages API (no beta flag). */
const ANTHROPIC_FAST_MODE_MODELS: ReadonlySet<string> = new Set([
  "claude-opus-5-5",
  "claude-fable-5-2",
  "claude-mythos-5-2",
]);

/** Those of them that every account can use, for a person on another Claude model who asks for fast mode. */
const ANTHROPIC_FAST_MODE_OFFER = "claude-opus-5-5 or claude-fable-5-2";

const ANTHROPIC_FAST: ChatFastTier = {
  kind: "anthropic-fast-mode",
  label: "fast mode",
  tradeoff: "up to 2.5x faster output at 2x the token price, on its own rate limit",
  defaultOn: false,
};
const OPENAI_PRIORITY: ChatFastTier = {
  kind: "openai-priority",
  label: "priority processing",
  tradeoff: "faster, steadier responses billed at OpenAI's higher priority rate",
  defaultOn: false,
};
const CODEX_FAST: ChatFastTier = {
  kind: "codex-fast",
  label: "Fast tier",
  tradeoff: "about 1.5x faster, and it uses your ChatGPT plan's limits 2x-2.5x faster",
  defaultOn: false,
};

/** True for a level name on the native ladder. */
export function isChatNativeEffortLevel(value: string): value is ChatNativeReasoningEffort {
  return (LADDER as readonly string[]).includes(value);
}

function routeLabel(route: ChatEffortRoute): string {
  return `${route.providerId ?? ""} ${route.model}`.toLowerCase();
}

function bareModel(model: string): string {
  const trimmed = model.trim().toLowerCase();
  return trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
}

/** `{ major, minor }` of a Claude model name, or undefined for a name with no version (an alias, a test double). */
function claudeVersion(
  label: string,
): { readonly major: number; readonly minor: number } | undefined {
  const named = /claude-(?:opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:[-.](\d{1,2})(?!\d))?/.exec(
    label,
  );
  const legacy = /claude-(\d{1,2})(?:[-.](\d{1,2})(?!\d))?-(?:opus|sonnet|haiku)/.exec(label);
  const match = named ?? legacy;
  if (match === null) return undefined;
  return { major: Number(match[1]), minor: match[2] === undefined ? 0 : Number(match[2]) };
}

/** The vendor a route belongs to: the Connect vendor when given, else read off the provider id or model name. */
function routeVendor(route: ChatEffortRoute): string | undefined {
  const vendor = route.vendor?.trim().toLowerCase();
  if (vendor !== undefined && vendor.length > 0) return vendor;
  return undefined;
}

/** True when requests go to the vendor's own API: no proxy base URL, no aggregator in between. */
function firstPartyRoute(route: ChatEffortRoute, vendor: string): boolean {
  return routeVendor(route) === vendor && route.customBaseUrl !== true;
}

/** The models with a fast tier that the vendor of `route` has, when the model of the route has none. */
export function modelsWithFastTier(route: ChatEffortRoute): string | undefined {
  return firstPartyRoute(route, "anthropic") ? ANTHROPIC_FAST_MODE_OFFER : undefined;
}

/** Levels a route can actually carry: aggregators and compatible servers stop at xhigh. */
function forRoute(
  route: ChatEffortRoute,
  levels: readonly ChatNativeReasoningEffort[],
  firstPartyVendor: string,
): readonly ChatNativeReasoningEffort[] {
  const vendor = routeVendor(route);
  if (vendor === undefined || vendor === firstPartyVendor) return levels;
  return levels.filter((level) => level !== "max");
}

function noLevels(model: string, family: string, reason: string): ChatModelEffortProfile {
  return {
    model,
    levels: [],
    sendsWhenUnset: true,
    family,
    source: "builtin",
    noLevelsReason: reason,
  };
}

function claudeProfile(route: ChatEffortRoute, label: string): ChatModelEffortProfile {
  const version = claudeVersion(label);
  const bare = bareModel(route.model);
  const fast =
    firstPartyRoute(route, "anthropic") && ANTHROPIC_FAST_MODE_MODELS.has(bare)
      ? ANTHROPIC_FAST
      : undefined;
  if (version === undefined) {
    // A Claude name with no version (a gateway alias, a test double) keeps the ladder it always had.
    return {
      model: route.model,
      levels: WITH_XHIGH,
      sendsWhenUnset: true,
      family: "Claude",
      source: "builtin",
      ...(fast !== undefined ? { fast } : {}),
    };
  }
  const family = `Claude ${version.major}${version.minor > 0 ? `.${version.minor}` : ""}`;
  if (version.major < 4 || (version.major === 4 && version.minor < 6)) {
    return noLevels(
      route.model,
      family,
      `${route.model} takes a thinking budget, not an effort level, so /effort has nothing to set on it`,
    );
  }
  // api.poe.com/v1/models, read 2026-12-23: `supports_reasoning_effort: false` on each Claude model that has the field.
  if (routeVendor(route) === "poe") {
    return noLevels(route.model, family, "Poe lists no effort levels for its Claude models, so /effort has nothing to set on them");
  }
  const levels = version.major === 4 && version.minor === 6 ? WITH_MAX_NO_XHIGH : FULL;
  // The vendor's own default: medium on Fable 5.2, the 5.5 models, Opus 5.6 and Sonnet 5.6, high elsewhere.
  const modelDefault: ChatNativeReasoningEffort =
    /claude-(?:opus|sonnet|haiku)-5-[56]|claude-fable-5-2/.test(label) ? "medium" : "high";
  return {
    model: route.model,
    levels: forRoute(route, levels, "anthropic"),
    modelDefault,
    sendsWhenUnset: true,
    family,
    source: "builtin",
    ...(fast !== undefined ? { fast } : {}),
  };
}

/** The fast tier an OpenAI route offers for `model`. */
function openAiFastTier(
  route: ChatEffortRoute,
  label: string,
  catalogFast: boolean | undefined,
): ChatFastTier | undefined {
  if (!firstPartyRoute(route, "openai")) return undefined;
  if (route.authMode === "oauth") {
    // The ChatGPT-account backend: its catalog row decides; with no row, the current model families have it.
    const fast =
      catalogFast ??
      /\bgpt-(?:6(?:[.-][a-z0-9]+)*|5\.(?:[4-9]|\d{2,})(?:-[a-z0-9]+)*)\b/.test(label);
    return fast ? CODEX_FAST : undefined;
  }
  // api.openai.com: the Responses provider sends priority when the request asks for the fast tier.
  return route.authMode === "apiKey" ? OPENAI_PRIORITY : undefined;
}

/**
 * The Codex catalog row for `model`, re-read at most every few seconds: the profile is consulted on every model
 * request and status frame, and the cache file only changes when Codex CLI refreshes it.
 */
const CODEX_CATALOG_TTL_MS = 5_000;
const codexCatalogCache = new Map<
  string,
  {
    readonly at: number;
    readonly home: string;
    readonly row: ReturnType<typeof codexModelReasoningCatalog>;
  }
>();
function cachedCodexCatalog(model: string): ReturnType<typeof codexModelReasoningCatalog> {
  const home = process.env.CODEX_HOME ?? "";
  const now = Date.now();
  const hit = codexCatalogCache.get(model);
  if (hit !== undefined && hit.home === home && now - hit.at < CODEX_CATALOG_TTL_MS) return hit.row;
  const row = codexModelReasoningCatalog(model);
  codexCatalogCache.set(model, { at: now, home, row });
  return row;
}

function gptFiveLevels(label: string): {
  readonly levels: readonly ChatNativeReasoningEffort[];
  readonly family: string;
} {
  const match = /\bgpt-5(?:\.(\d+))?((?:-[a-z0-9]+)*)\b/.exec(label);
  const minor = match?.[1] === undefined ? 0 : Number(match[1]);
  const suffix = match?.[2] ?? "";
  const family = `GPT-5${minor > 0 ? `.${minor}` : ""}`;
  if (/-codex-max\b/.test(suffix)) return { levels: WITH_XHIGH, family };
  if (minor < 2 || /-(?:mini|nano)\b/.test(suffix)) return { levels: BASIC, family };
  return { levels: WITH_XHIGH, family };
}

function openAiProfile(route: ChatEffortRoute, label: string): ChatModelEffortProfile | undefined {
  const gpt6 = /\bgpt-6(?:[.-][a-z0-9]+)*\b/.test(label);
  const gpt5 = /\bgpt-5(?:[.-][a-z0-9]+)*\b/.test(label);
  const oSeries = /(^|[\s/:_-])o\d+(?:[\s/:_-]|$)/.test(label);
  const oss = /\bgpt-oss\b/.test(label);
  if (!gpt6 && !gpt5 && !oSeries && !oss) return undefined;
  const codexRoute = routeVendor(route) === "openai" && route.authMode === "oauth";
  const catalog = codexRoute ? cachedCodexCatalog(route.model) : undefined;
  const fast = openAiFastTier(route, label, catalog?.fastTier);
  if (catalog !== undefined) {
    const levels = LADDER.filter((level) => catalog.levels.includes(level));
    if (levels.length > 0) {
      const modelDefault =
        catalog.defaultLevel !== undefined && isChatNativeEffortLevel(catalog.defaultLevel)
          ? catalog.defaultLevel
          : undefined;
      return {
        model: route.model,
        levels,
        ...(modelDefault !== undefined ? { modelDefault } : {}),
        sendsWhenUnset: !gpt6,
        family: gpt6 ? "GPT-6" : "Codex",
        source: "codex-catalog",
        ...(fast !== undefined ? { fast } : {}),
      };
    }
  }
  if (gpt6) {
    // The gpt-6 family takes low…max (the Codex catalog lists them for every row), but this route has always
    // run it on the model's own default: nothing is sent until the operator picks a level.
    return {
      model: route.model,
      levels: forRoute(route, FULL, "openai"),
      sendsWhenUnset: false,
      family: "GPT-6",
      source: "builtin",
      ...(fast !== undefined ? { fast } : {}),
    };
  }
  const { levels, family } = gpt5
    ? gptFiveLevels(label)
    : { levels: BASIC, family: oss ? "gpt-oss" : "o-series" };
  return {
    model: route.model,
    levels,
    modelDefault: "medium",
    sendsWhenUnset: true,
    family,
    source: "builtin",
    ...(fast !== undefined ? { fast } : {}),
  };
}

/**
 * The effort profile of the model a route serves. Pure apart from the (fail-soft, read-only) Codex catalog read
 * on the ChatGPT-account backend.
 */
export function chatModelEffortProfile(route: ChatEffortRoute): ChatModelEffortProfile {
  const label = routeLabel(route);
  if (/\becho\b|\bomega-default\b/.test(label)) {
    return noLevels(
      route.model,
      "test route",
      "the echo route answers without a model, so it has no reasoning to set",
    );
  }
  const profile = registryProfile(route, levelsProfile(route, label));
  if (profile.fast !== undefined) return profile;
  // OpenAI's API takes priority for every model, reasoning or not, so the tier is the route's whether or not the
  // model takes an effort level.
  const fast =
    firstPartyRoute(route, "openai") && route.authMode === "apiKey" ? OPENAI_PRIORITY : undefined;
  return fast === undefined ? profile : { ...profile, fast };
}

/** A proxy can serve a different model under the same id. Only narrow a native provider's known ladder. */
function isFirstPartyModelForVendor(vendor: string | undefined, model: string): boolean {
  if (vendor === undefined) return false;
  const v = vendor.trim().toLowerCase();
  const m = bareModel(model).trim().toLowerCase();
  if (v === "anthropic") return m.startsWith("claude");
  if (v === "openai" || v === "openai-chatgpt") return /^(?:gpt-|o[134](?:$|[-.])|codex)/u.test(m);
  if (v === "google") return m.startsWith("gemini");
  if (v === "xai") return m.startsWith("grok");
  if (v === "deepseek") return m.startsWith("deepseek");
  if (v === "moonshot") return m.startsWith("kimi");
  if (v === "qwen") return m.startsWith("qwen");
  if (v === "zai") return m.startsWith("glm");
  return false;
}

function registryProfile(route: ChatEffortRoute, base: ChatModelEffortProfile): ChatModelEffortProfile {
  const entry = route.overlay;
  const proxy = route.customProvider === true || route.customBaseUrl === true;
  if (!entry && !proxy) {
    return route.vendor === undefined
      ? base
      : {
          ...base,
          memoryKey: modelKey(route.vendor, route.model),
          ...(isFirstPartyModelForVendor(route.vendor, route.model) ? { legacyBareKeyAllowed: true } : {}),
        };
  }
  const providerName = entry?.provider ?? route.vendor ?? "custom";
  const memoryKey = modelKey(providerName, entry?.id ?? route.model);
  const declared = entry?.capabilities?.reasoning;
  const disabled = declared === false || entry?.capabilities?.reasoningField === "none";
  let levels = base.levels;
  if (disabled) levels = [];
  else if (Array.isArray(declared)) {
    levels = LADDER.filter((level) => declared.includes(level) && (proxy || base.levels.includes(level)));
  } else if (proxy && !levels.length) {
    if (declared === true) levels = BASIC;
    else if (entry?.defaultEffort && entry.defaultEffort !== "none") levels = [entry.defaultEffort];
    else if (route.customProvider === true && !FAMILIES_WITHOUT_EFFORT.test(bareModel(route.model))) {
      // User-configured custom proxies can route arbitrary model ids to reasoning backends;
      // offer the standard ladder opt-in (nothing is sent until the operator picks /effort).
      levels = BASIC;
    }
  }
  const sendsNone = !disabled && proxy && Array.isArray(declared) && declared.includes("none");
  const configuredDefault = disabled || entry?.defaultEffort === "none" ? "off" : entry?.defaultEffort;
  if (levels.length === 0) {
    return {
      ...noLevels(route.model, base.family, base.noLevelsReason ?? noLevelsOf(route.model)),
      ...(proxy ? { sendsWhenUnset: false } : {}),
      memoryKey,
      sendsNone,
      ...(configuredDefault === "off" ? { configuredDefault } : {}),
    };
  }
  return {
    model: route.model,
    family: base.family === "model" ? providerName : base.family,
    source: entry !== undefined ? "registry" : base.source,
    memoryKey,
    sendsNone,
    levels,
    // Custom proxies and custom base URLs never send effort/adaptive thinking before the operator
    // explicitly picks an effort (or configures a defaultEffort in models.json), even when the
    // model id resembles a built-in family.
    sendsWhenUnset:
      (configuredDefault !== undefined && configuredDefault !== "off") ||
      (!proxy && !Array.isArray(declared) && base.sendsWhenUnset && base.levels.length > 0),
    ...(base.fast ? { fast: base.fast } : {}),
    ...(configuredDefault ? { configuredDefault } : {}),
    ...(base.modelDefault && levels.includes(base.modelDefault) ? { modelDefault: base.modelDefault } : {}),
  };
}

/** Built-in effort profile for gateway/hybrid reasoning families; stays unset until the operator chooses a level. */
function gatewayReasoningProfile(route: ChatEffortRoute, label: string): ChatModelEffortProfile | undefined {
  if (!/(?:deepseek[-/]deepseek-v4|deepseek-v4|deepseek-reasoner|qwen\/qwen3|moonshotai\/kimi-k(?:2\.[5-9]|3)|z-ai\/glm-(?:[5-9]|4\.[6-9]))/.test(label)) {
    return undefined;
  }
  const family = /deepseek/.test(label)
    ? "DeepSeek"
    : /qwen/.test(label)
      ? "Qwen"
      : /kimi/.test(label)
        ? "Kimi"
        : "GLM";
  return {
    model: route.model,
    levels: BASIC,
    modelDefault: "high",
    sendsWhenUnset: false,
    family,
    source: "builtin"
  };
}

/** The profile from the model's family (and the Codex catalog on the ChatGPT-account backend). */
function levelsProfile(route: ChatEffortRoute, label: string): ChatModelEffortProfile {
  if (/\bclaude\b/.test(label)) return claudeProfile(route, label);
  const openAi = openAiProfile(route, label);
  if (openAi !== undefined) return openAi;
  const gemini = geminiProfile(route, label);
  if (gemini !== undefined) return gemini;
  const gatewayReasoning = gatewayReasoningProfile(route, label);
  if (gatewayReasoning !== undefined) return gatewayReasoning;
  return noLevels(route.model, "model", noLevelsOf(route.model));
}

const GEMINI_HIGH_LOW: readonly ChatNativeReasoningEffort[] = ["low", "high"];

/**
 * Gemini's thinking levels. 2.5 takes a thinking budget (sent for low/medium/high); 3 takes `thinkingLevel`, where
 * gemini-3-pro-preview has no medium — so, with the session default medium out of reach, it keeps its own default
 * (high) until a level is picked. The 3.5-and-later Flash models default to medium, Flash-Lite to minimal (below
 * this ladder), the rest to high. Gemini 4 takes low/medium/high and was never sent a level, so it too keeps its
 * own default until one is picked.
 */
function geminiProfile(route: ChatEffortRoute, label: string): ChatModelEffortProfile | undefined {
  const match = /\bgemini-(2\.5|[34](?:\.\d+)?)((?:-[a-z0-9]+)*)(?=[\s/:_]|$)/.exec(label);
  if (match === null) return undefined;
  const version = match[1]!;
  const suffix = match[2] ?? "";
  const major = Number(version.split(".")[0]);
  const minor = Number(version.split(".")[1] ?? "0");
  const base = { model: route.model, source: "builtin" as const };
  if (major === 2) return { ...base, levels: BASIC, sendsWhenUnset: true, family: "Gemini 2.5" };
  if (major === 4) return { ...base, levels: BASIC, sendsWhenUnset: false, family: "Gemini 4" };
  const family = `Gemini ${version}`;
  if (minor === 0 && /^-pro\b/.test(suffix)) {
    return {
      ...base,
      levels: GEMINI_HIGH_LOW,
      modelDefault: "high",
      sendsWhenUnset: false,
      family,
    };
  }
  const lite = /-lite\b/.test(suffix);
  const modelDefault: ChatNativeReasoningEffort | undefined = lite
    ? undefined
    : minor >= 5 && /^-flash\b/.test(suffix)
      ? "medium"
      : "high";
  return {
    ...base,
    levels: BASIC,
    ...(modelDefault !== undefined ? { modelDefault } : {}),
    sendsWhenUnset: true,
    family,
  };
}

export interface ChatEffortFallback {
  /** The level sent. */
  readonly level: ChatNativeReasoningEffort;
  /** False when `requested` is not one of the model's levels and `level` stands in for it. */
  readonly exact: boolean;
}

/**
 * Fit a requested level to a model's levels: the level itself when the model takes it, else the closest
 * lower level it takes (`xhigh` → `high` on Claude 4.6), else its lowest. Undefined when it takes none.
 */
export function fitEffortToProfile(
  requested: ChatNativeReasoningEffort,
  profile: Pick<ChatModelEffortProfile, "levels">,
): ChatEffortFallback | undefined {
  const levels = profile.levels;
  if (levels.length === 0) return undefined;
  if (levels.includes(requested)) return { level: requested, exact: true };
  const rank = LADDER.indexOf(requested);
  const lower = [...levels].reverse().find((level) => LADDER.indexOf(level) < rank);
  return { level: lower ?? levels[0]!, exact: false };
}

/** The effort fields of the session state this module reads. */
export interface ChatEffortSettings {
  readonly effort: ChatEffortMode;
  /** The legacy low-effort steering `/fast on` turns on where no fast tier exists. */
  readonly fastMode: boolean;
  /** The level last set per model, keyed by {@link effortMemoryKey}; `off` explicitly disables reasoning. */
  readonly effortByModel?: Readonly<Record<string, ChatNativeReasoningEffort | "off">>;
  /** True once the operator (or a launch flag) has chosen an effort this session. */
  readonly effortChosen?: boolean;
  /** The fast-tier choice: `true`/`false` once the operator has said; absent keeps the route's default. */
  readonly fastTier?: boolean;
  /**
   * True while `/fast` (or `/config thinking=off`) holds the session at low effort on a route with no fast tier:
   * every model then runs at low. A `low` picked with `/effort low` is that model's own level instead, so it never
   * overrides another model's remembered one.
   */
  readonly fastSteering?: boolean;
}

/** The per-model memory key: the bare, lowercased model id. */
export function effortMemoryKey(model: string): string {
  return model.trim().toLowerCase();
}

export interface ResolvedChatEffort {
  readonly profile: ChatModelEffortProfile;
  /** The level the session's settings ask for on this model, or `off` to disable reasoning. */
  readonly requested: ChatNativeReasoningEffort | "off";
  /** The level sent, or undefined when nothing is sent (no levels, or the model's own default). */
  readonly level: ChatNativeReasoningEffort | undefined;
  /** True when `level` stands in for a `requested` level the model lacks. */
  readonly fellBack: boolean;
  /** True when the level came from this model's own memory. */
  readonly remembered: boolean;
  /** True when nothing is sent because the model runs on its own default until a level is picked. */
  readonly modelDecides: boolean;
}

/** What a session's effort settings resolve to on `profile`'s model. */
export function resolveChatEffort(
  settings: ChatEffortSettings,
  profile: ChatModelEffortProfile,
): ResolvedChatEffort {
  const key = profile.memoryKey ?? effortMemoryKey(profile.model);
  const legacyKey = effortMemoryKey(profile.model);
  const canReadLegacyBareKey =
    key !== legacyKey &&
    profile.legacyBareKeyAllowed === true &&
    settings.effortByModel !== undefined &&
    !Object.keys(settings.effortByModel).some((existing) => existing !== key && existing.endsWith(`/${legacyKey}`));
  const remembered = settings.effortByModel === undefined
    ? undefined
    : Object.hasOwn(settings.effortByModel, key)
      ? settings.effortByModel[key]
      : canReadLegacyBareKey && Object.hasOwn(settings.effortByModel, legacyKey)
        ? settings.effortByModel[legacyKey]
        : undefined;
  // A launch flag overrides defaults until the first in-chat selection, which starts per-model memory.
  const preferred = settings.effortChosen && !settings.effortByModel ? undefined : profile.configuredDefault;
  // Low-effort steering wins over every model's memory; the legacy `fastMode` flag (also set by `/effort low`) only
  // where this model remembers nothing of its own.
  const steering =
    settings.fastSteering === true || (settings.fastMode && remembered === undefined && preferred === undefined);
  const requested: ChatNativeReasoningEffort | "off" = steering
    ? "low"
    : (remembered ?? preferred ?? canonicalChatEffortSetting(settings.effort));
  const base = { profile, requested, remembered: remembered !== undefined && !steering };
  if (requested === "off" || profile.levels.length === 0)
    return { ...base, level: undefined, fellBack: false, modelDecides: false };
  if (
    !profile.sendsWhenUnset &&
    remembered === undefined &&
    settings.effortChosen !== true &&
    !steering
  ) {
    return { ...base, level: undefined, fellBack: false, modelDecides: true };
  }
  const fitted = fitEffortToProfile(requested, profile)!;
  return { ...base, level: fitted.level, fellBack: !fitted.exact, modelDecides: false };
}

/** Whether the route's fast tier is on: the operator's choice, else the route's own default. False with no tier. */
export function chatFastTierOn(
  settings: Pick<ChatEffortSettings, "fastTier">,
  profile: Pick<ChatModelEffortProfile, "fast">,
): boolean {
  if (profile.fast === undefined) return false;
  return settings.fastTier ?? profile.fast.defaultOn;
}

/** The speed of a chat on its model, for the card of `/fast`, the list of models and the row at the bottom. */
export interface ChatSpeed {
  readonly on: boolean;
  /** One sentence: what Fast does on this model. */
  readonly says: string;
  /** The same in a few words, beside "Fast". */
  readonly short: string;
  /** Other models of the same service that it can serve faster, when it cannot serve this one faster. */
  readonly fasterModels?: string;
}

const FAST_IN_SHORT: Readonly<Record<ChatFastTier["kind"], string>> = {
  "anthropic-fast-mode": "faster, at 2x the price",
  "openai-priority": "faster, at a higher price",
  "codex-fast": "faster, uses more of your plan",
};

/**
 * Speed is a switch of its own, apart from the levels of thinking, and every model has it. Where the service can serve the model
 * faster, Fast asks for that; elsewhere it lowers the thinking, and where that cannot be set it changes nothing and says so.
 */
export function chatSpeed(
  settings: Pick<ChatEffortSettings, "fastTier" | "fastSteering">,
  profile: ChatModelEffortProfile,
  route: ChatEffortRoute,
): ChatSpeed {
  if (profile.fast !== undefined)
    return { on: chatFastTierOn(settings, profile), says: `Fast: ${profile.fast.tradeoff}.`, short: FAST_IN_SHORT[profile.fast.kind] };
  const on = settings.fastSteering === true;
  const models = modelsWithFastTier(route);
  const fasterModels = models === undefined ? {} : { fasterModels: models };
  if (profile.levels.length === 0)
    return { on, says: `${profile.model} has one speed only. Fast then counts for the next model you change to.`, short: "this model has one speed", ...fasterModels };
  return {
    on,
    says: `${profile.model} has no faster service. Fast lets it think less, so answers come sooner.`,
    short: "thinks less, so answers come sooner",
    ...fasterModels,
  };
}

/**
 * The request `speed` for the route: undefined (the provider's own default) until the operator chooses, then
 * `"fast"` or `"standard"`. Never set on a route without a fast tier.
 */
export function chatRequestSpeed(
  settings: Pick<ChatEffortSettings, "fastTier">,
  profile: Pick<ChatModelEffortProfile, "fast">,
): "fast" | "standard" | undefined {
  if (profile.fast === undefined || settings.fastTier === undefined) return undefined;
  return settings.fastTier ? "fast" : "standard";
}

/**
 * What the operator-effort provider wrapper reads for a live session (`createChatReasoningEffortProvider`): the
 * level the settings resolve to on the route's model (its own memory first), whether a level has been picked, the
 * route, and the speed tier. `settings` and `route` are read on every request, so a `/model` switch, an `/effort`
 * or a `/fast` lands on the next call.
 */
export function chatEffortProviderBindings(
  settings: ChatEffortSettings,
  route: () => ChatEffortRoute,
): {
  readonly getEffort: () => string;
  readonly getEffortChosen: () => boolean;
  readonly getRoute: () => Omit<ChatEffortRoute, "model" | "providerId">;
  readonly getSpeed: () => "fast" | "standard" | undefined;
} {
  const resolved = (): ResolvedChatEffort =>
    resolveChatEffort(settings, chatModelEffortProfile(route()));
  return {
    getEffort: () => {
      const current = resolved();
      return current.level ?? current.requested;
    },
    getEffortChosen: () => !resolved().modelDecides,
    getRoute: () => {
      const { model: _model, providerId: _providerId, ...rest } = route();
      return rest;
    },
    getSpeed: () => chatRequestSpeed(settings, chatModelEffortProfile(route())),
  };
}

/** Plain words for each level, shown beside it in the `/effort` menu. */
const LEVEL_GLOSS: Readonly<Record<ChatNativeReasoningEffort, string>> = {
  minimal: "the smallest thinking budget",
  low: "quickest answers, least thinking",
  medium: "balanced thinking",
  high: "deeper thinking for harder work",
  xhigh: "much more thinking, for long tasks",
  max: "the most thinking the model allows, slowest and costliest",
};

/** The plain-words gloss of a level, as the `/effort` menu shows it. */
export function chatEffortLevelGloss(level: ChatNativeReasoningEffort): string {
  return LEVEL_GLOSS[level];
}

export interface ChatEffortMenuChoice {
  readonly value: string;
  readonly summary: string;
}

/**
 * The `/effort` menu rows for a model: its levels, the one in use marked and the model's own default named. Speed is not a
 * level: it has its own switch (`/fast`). A model with no levels gets no rows; `/effort` then says why.
 */
export function chatEffortMenuChoices(
  settings: ChatEffortSettings,
  profile: ChatModelEffortProfile,
): readonly ChatEffortMenuChoice[] {
  const resolved = resolveChatEffort(settings, profile);
  return [{
    value: profile.sendsNone ? "none" : "off",
    summary: `${resolved.requested === "off" ? "in use · " : ""}${profile.sendsNone ? "disable reasoning" : "no reasoning; send no effort setting"}`,
  }, ...profile.levels.map((level) => {
    const marks = [
      ...(level === resolved.level ? ["in use"] : []),
      ...(level === profile.modelDefault ? ["model default"] : []),
    ];
    return {
      value: level,
      summary: `${marks.length > 0 ? `${marks.join(", ")} · ` : ""}${LEVEL_GLOSS[level]}`,
    };
  })];
}

/** The levels line: `low · medium · [high] · max`, the level in use bracketed. */
export function formatEffortLadder(
  profile: ChatModelEffortProfile,
  inUse: ChatNativeReasoningEffort | undefined,
): string {
  return profile.levels.map((level) => (level === inUse ? `[${level}]` : level)).join(" · ");
}

/** The human `/effort` card for the current model: the levels it takes and the one in use. Speed is named in one line, with its own command. */
export function formatChatEffortCard(
  settings: ChatEffortSettings,
  profile: ChatModelEffortProfile,
  kept: string,
): string {
  const resolved = resolveChatEffort(settings, profile);
  if (profile.levels.length === 0) {
    const waits =
      settings.effortChosen === true && resolved.requested !== "off"
        ? [`Your choice, ${resolved.requested}, counts again on a model that has them.`]
        : [];
    const rows = [
      resolved.requested === "off" ? `Thinking is off for ${profile.model}.` : `${profile.noLevelsReason ?? noLevelsOf(profile.model)}.`,
      ...waits,
      "/model picks one that has levels, from low to max.",
      ...(profile.fast === undefined ? [] : [speedLine(settings, profile)]),
    ];
    return `\n${rows.map((row) => `  ${row}`).join("\n")}\n`;
  }
  const lines = [
    `  effort · ${profile.model}`,
    `    ${formatEffortLadder(profile, resolved.level)}`,
    `    ${describeResolvedEffort(resolved, kept)}`,
  ];
  if (profile.fast !== undefined) lines.push(`    ${speedLine(settings, profile)}`);
  lines.push("    /effort <level> to change · alt+, and alt+. step one level");
  return `\n${lines.join("\n")}\n`;
}

function speedLine(settings: ChatEffortSettings, profile: ChatModelEffortProfile): string {
  const on = chatFastTierOn(settings, profile);
  return `speed is set apart from this: ${on ? "fast" : "standard"} now, /fast ${on ? "off" : "on"} changes it`;
}

/** Whether there is a level to choose; an unknown route counts as one that has them. */
export const hasEffortLevels = (route: ChatEffortRoute | undefined): boolean => route === undefined || chatModelEffortProfile(route).levels.length > 0;

/** Why a model has nothing to choose, where its profile has no words of its own. */
export const noLevelsOf = (model: string): string => `${model} ${NO_LEVELS}, so there is nothing to choose`;

/** One line on what is sent: the level, why (remembered, fallback), or that the model decides. */
export function describeResolvedEffort(resolved: ResolvedChatEffort, kept: string): string {
  if (resolved.requested === "off") {
    return resolved.profile.sendsNone ? `reasoning off: sending none to ${resolved.profile.model}` : `reasoning off: no effort is sent to ${resolved.profile.model}`;
  }
  if (resolved.level === undefined) {
    if (resolved.modelDecides) {
      return `${resolved.profile.model} decides itself how much it thinks, until you pick a level`;
    }
    return `${resolved.profile.model} ${NO_LEVELS}`;
  }
  if (resolved.fellBack) {
    return `${resolved.level} in use: ${resolved.profile.model} has no ${resolved.requested}, so its closest lower level is sent`;
  }
  return `${resolved.level} in use${resolved.remembered ? ` · ${kept}` : ""}`;
}

/**
 * The notice to show when the session moves onto a model (a `/model` switch, a picker choice, a failover):
 * only when something the operator set does not carry over as it was — an effort level the model lacks, a model
 * with no effort setting at all, or a fast tier the new route does not offer. Undefined when everything carries.
 */
export function chatEffortSwitchNotice(
  settings: ChatEffortSettings,
  profile: ChatModelEffortProfile,
): string | undefined {
  const resolved = resolveChatEffort(settings, profile);
  const parts: string[] = [];
  if (resolved.fellBack && resolved.level !== undefined) {
    parts.push(
      `effort ${resolved.requested} → ${resolved.level}: ${profile.model} has no ${resolved.requested}, so its closest lower level is used`,
    );
  } else if (
    profile.levels.length === 0 &&
    (settings.effortChosen === true || canonicalChatEffortMode(settings.effort) !== "medium")
  ) {
    parts.push(
      `${profile.model} ${NO_LEVELS}; your ${resolved.requested} counts again on a model that has them`,
    );
  }
  if (settings.fastTier === true && profile.fast === undefined) {
    parts.push(`${profile.model} has no fast tier here, so it runs at standard speed`);
  }
  const defaultTier = chatEffortStartNotice(settings, profile);
  if (defaultTier !== undefined) parts.push(defaultTier.replace(/\.$/, ""));
  // Fast has another price on every service, so it never goes along to the next model without a word.
  const goesAlong =
    settings.fastTier === true && profile.fast !== undefined
      ? `Fast stays on for ${profile.model}: ${FAST_IN_SHORT[profile.fast.kind]}. /fast off goes back to Standard.`
      : undefined;
  if (parts.length === 0) return goesAlong;
  return `${parts.join(" · ")}. /effort shows what this model takes.${goesAlong === undefined ? "" : ` ${goesAlong}`}`;
}

/**
 * The notice at session start: only when the route bills a faster tier the operator never asked for, so the price is
 * never a surprise. Undefined otherwise, as on every built-in route.
 */
export function chatEffortStartNotice(
  settings: Pick<ChatEffortSettings, "fastTier">,
  profile: ChatModelEffortProfile,
): string | undefined {
  if (profile.fast?.defaultOn !== true || settings.fastTier !== undefined) return undefined;
  return `${profile.fast.label} is on by default on this route (${profile.fast.tradeoff}); /fast off uses the standard tier.`;
}

/** The GPT-3.5, GPT-4, Llama 3 and Llama 4 models by any provider's name for them: none of them reasons. Reasoning models made from a Llama do. */
const FAMILIES_WITHOUT_EFFORT =
  /^(?:chatgpt-4o|gpt-(?:3\.5|4(?:\.\d|o)?)|(?:meta-)?llama-?[34](?:[.-]\d)?)(?:$|[-:@](?!.*(?:nemotron|hermes|reason|think)))/;

/**
 * True for a model that is known to refuse an effort level: a Claude model on Anthropic's own API that takes a thinking
 * budget instead (4.5 and earlier), and the families above. A name that is not known here is not one of them.
 */
export function takesNoEffort(route: ChatEffortRoute): boolean {
  if (chatModelEffortProfile(route).levels.length > 0) return false;
  return (
    (firstPartyRoute(route, "anthropic") && claudeVersion(routeLabel(route)) !== undefined) ||
    FAMILIES_WITHOUT_EFFORT.test(bareModel(route.model))
  );
}

/**
 * How long a chosen level lasts. A model has its own only while the chat is open: a chat opened later, also with
 * `--continue`, starts with the default again. A script reads the words of 1.9.0 on its stdout.
 */
export function effortKeptWords(personTypes: boolean): string {
  return personTypes ? "for this model, until you close this chat" : "remembered for this model";
}
