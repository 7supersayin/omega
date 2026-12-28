/**
 * Long-horizon network-disconnect resilience for interactive chat turns, goals, and swarms.
 *
 * When the network drops (Wi-Fi blip, DNS failure, laptop sleep wake) before any model output has
 * arrived, a quick 2-second retry loop kills overnight work. This wrapper catches replay-safe
 * network-loss errors, waits with calm exponential backoff (1s, 2s, 4s, 8s, 15s, then every 30s),
 * resets the backoff schedule if a wall-clock jump indicates the computer slept, restores the
 * previous HUD status on recovery, and cancels immediately when `request.signal` aborts (Esc).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  MODEL_PROVIDER_OPERATION_DEADLINE_ERROR_CODE,
  MODEL_STREAM_STALLED_ERROR_CODE,
  isProviderMaskRefusal,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { ownField } from "../own-fields.js";
import { ownCopyOf } from "./inner-waits.js";
import { readWithin } from "./model-call-account.js";
import { isPlanUsedUp } from "./retry-policy.js";
import { noteFailedTry } from "./held-request.js";
import { tellAgentOfResume, tellAgentOfWait } from "./lane-waits.js";
import { abortableSleep } from "./tui/turn-retry.js";

/** Backoff curve for pure no-connection probes: 1, 2, 4, 8, 15s, then every 30s. */
export const NETWORK_RECONNECT_DELAYS_MS: readonly number[] = Object.freeze([
  1_000, 2_000, 4_000, 8_000, 15_000, 30_000,
]);

/** Max reconnect probes before the first successful call on a provider (~7s: 1s, 2s, 4s). */
export const DEFAULT_INITIAL_NETWORK_RECONNECT_MAX_ATTEMPTS = 3;

/** A wall-clock jump larger than expected delay + this gap indicates laptop sleep/suspend. */
export const SLEEP_DETECT_GAP_MS = 15_000;

const PHYSICAL_MAP_SYMBOL = Symbol.for("omega.model-provider.physical-map");

/** Internal non-foreground agents that should never block waiting on network recovery. */
const BESIDE_THE_WORK: ReadonlySet<string> = new Set([
  "chat-model-skeptic-verifier",
  "chat-finding-kind",
  "chat-metacognition-monitor",
  "chat-forage-relevance",
  "chat-compaction",
]);

const ABORT_CODES: ReadonlySet<string> = new Set(["ABORT_ERR", "ERR_ABORTED", "UND_ERR_ABORTED"]);

/** Codes that must NEVER enter long-horizon reconnect (local dead server, timeouts, bad URLs). */
const VETO_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "TIMEOUT_ERR",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_RESPONSE_STATUS_CODE",
  "UND_ERR_INVALID_ARG",
  "UND_ERR_INVALID_RETURN_VALUE",
  "ERR_INVALID_URL",
  "HOSTNAME_MISMATCH",
  MODEL_STREAM_STALLED_ERROR_CODE,
  MODEL_PROVIDER_OPERATION_DEADLINE_ERROR_CODE,
]);

const TLS_CERT_CODE_PREFIXES: readonly string[] = [
  "CERT_",
  "ERR_TLS_",
  "ERR_SSL_",
  "DEPTH_ZERO_",
  "SELF_SIGNED_",
  "UNABLE_TO_VERIFY_",
  "UNABLE_TO_GET_ISSUER_CERT",
];

const TLS_CERT_MESSAGE =
  /\b(?:certificate|self[- ]signed|unable to verify|cert has expired|tls|ssl)\b/iu;

const LOOPBACK_HOST_PATTERN =
  /^(?:localhost|(?:[a-z0-9-]+\.)+localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|::ffff:127(?:\.\d{1,3}){3}|0\.0\.0\.0)$/iu;

const LOOPBACK_IN_TEXT_PATTERN =
  /(?:^|[\s/@([,])(?:localhost|(?:[a-z0-9-]+\.)+localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|::ffff:127(?:\.\d{1,3}){3}|0\.0\.0\.0)(?:$|[\s:/)\],])/iu;

/** Strictly allowlisted verified network-loss error codes (never loose `fetch failed` text). */
const NETWORK_DISCONNECT_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
  "EPIPE",
]);

const NON_OUTPUT_STREAM_KINDS: ReadonlySet<ModelStreamEvent["kind"]> = new Set([
  "model.stream.started",
  "model.stream.retracted",
]);

/** True while executing a single reconnect probe so inner retry wrappers skip duplicate quick retries. */
const reconnectProbeScope = new AsyncLocalStorage<boolean>();

export function isNetworkReconnectProbe(): boolean {
  return reconnectProbeScope.getStore() === true;
}

export function isBesideTheWorkAgent(agentId: string): boolean {
  return BESIDE_THE_WORK.has(agentId);
}

/** True when a hostname, IP address, URL, or error text targets loopback (`127.0.0.1`, `::1`, `localhost`). */
export function isLoopbackTarget(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  if (/^https?:\/\//iu.test(trimmed)) {
    try {
      const host = new URL(trimmed).hostname;
      if (LOOPBACK_HOST_PATTERN.test(host)) return true;
    } catch {
      // Fall through to text check on malformed URLs.
    }
  }
  return LOOPBACK_HOST_PATTERN.test(trimmed) || LOOPBACK_IN_TEXT_PATTERN.test(trimmed);
}

/** True when the provider or env configures a loopback endpoint that should fail fast instead of waiting forever. */
export function hasLoopbackProviderTarget(
  provider: ModelProvider,
  env: Readonly<Record<string, string | undefined>> | undefined,
): boolean {
  if (
    isLoopbackTarget(ownField(provider, "baseUrl")) ||
    isLoopbackTarget(ownField(provider, "endpoint"))
  ) {
    return true;
  }
  if (env !== undefined) {
    if (
      isLoopbackTarget(ownField(env, "OMEGA_BASE_URL")) ||
      isLoopbackTarget(ownField(env, "AGENTCC_BASE_URL"))
    ) {
      return true;
    }
  }
  return false;
}

/** 1-based exponential backoff delay: 1s, 2s, 4s, 8s, 15s, then 30s. */
export function networkReconnectDelayMs(attempt: number): number {
  const index = Math.max(
    0,
    Math.min(NETWORK_RECONNECT_DELAYS_MS.length - 1, Math.floor(attempt) - 1),
  );
  return NETWORK_RECONNECT_DELAYS_MS[index] ?? 30_000;
}

/**
 * True ONLY for verified, replay-safe network-loss error codes before any model output.
 * Vetoes HTTP responses (1xx–5xx), auth/plan refusals, TLS/cert failures, aborts, header/body read
 * timeouts, `ECONNREFUSED`, loopback hosts, stalls, and dispatched calls. One-key gateway: `waitBeforeProbe`.
 */
export function isNetworkDisconnectError(error: unknown): boolean {
  if (error === null || error === undefined) return false;
  if (isProviderMaskRefusal(error) || isPlanUsedUp(error)) return false;

  const chain = walkErrorChain(error);
  let matchedNetworkCode = false;

  for (const node of chain) {
    if (node !== null && typeof node === "object") {
      if (ownField(node, "replaySafe") === false) return false;
      if (isDispatchedNode(node)) return false;
      const name = ownField(node, "name");
      const code = ownField(node, "code");
      const codeStr = typeof code === "string" ? code.toUpperCase() : undefined;
      const message = ownField(node, "message");
      const messageStr = typeof message === "string" ? message : undefined;

      if (
        name === "AbortError" ||
        name === "TimeoutError" ||
        (codeStr !== undefined && (ABORT_CODES.has(codeStr) || VETO_CODES.has(codeStr)))
      ) {
        return false;
      }
      if (isTlsOrCertFailure(codeStr, messageStr)) return false;
      if (httpStatusOf(node) !== undefined) return false;
      if (hasLoopbackField(node, messageStr)) return false;

      if (codeStr !== undefined && NETWORK_DISCONNECT_CODES.has(codeStr)) {
        matchedNetworkCode = true;
      }
    } else if (typeof node === "string") {
      if (TLS_CERT_MESSAGE.test(node) || isLoopbackTarget(node)) return false;
    }
  }
  return matchedNetworkCode;
}

export interface NetworkReconnectWait {
  /** 1-based reconnect attempt number (try 1, try 2, …). */
  readonly attempt: number;
  /** Backoff wait before this probe, in milliseconds. */
  readonly delayMs: number;
  readonly error: unknown;
  readonly request: ModelRequest;
}

export interface NetworkReconnectOptions {
  /** Decides whether this request/error should enter long-horizon network reconnection. */
  readonly shouldReconnect: (request: ModelRequest, error: unknown) => boolean;
  /** Called before waiting for the next reconnect probe. */
  readonly onWait?: (wait: NetworkReconnectWait) => void;
  /** Called right as the reconnect probe fires after waiting. */
  readonly onProbe?: (info: { readonly attempt: number; readonly request: ModelRequest }) => void;
  /** Called once a reconnect probe succeeds (or yields its first real stream output). */
  readonly onRecovered?: (info: {
    readonly attempt: number;
    readonly request: ModelRequest;
  }) => void;
  /** Called when `request.signal` aborts during a reconnect wait. */
  readonly onCancel?: (info: { readonly attempt: number; readonly request: ModelRequest }) => void;
  /** Called when a wall-clock jump indicates the computer slept during the wait. */
  readonly onSleepDetected?: (info: {
    readonly sleptMs: number;
    readonly request: ModelRequest;
  }) => void;
  /** Max reconnect probes before the first successful call on this provider (default: 3, ~7s). */
  readonly initialMaxAttempts?: number;
  /** Optional cumulative wait cap in ms; `Infinity` (default) survives overnight outages. */
  readonly maxWaitMs?: number;
  /** Injectable delay function for deterministic tests. */
  readonly delayFor?: (backoffAttempt: number) => number;
  /** Injectable abortable sleep for deterministic tests. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Injectable wall clock for deterministic sleep-detection tests. */
  readonly now?: () => number;
  /** Injectable sleep-detection gap threshold in ms (defaults to `SLEEP_DETECT_GAP_MS`). */
  readonly sleepGapMs?: number;
}

/** Calm, honest HUD status text during network reconnection. */
export function formatNetworkReconnectStatus(info: {
  readonly attempt: number;
  readonly delayMs?: number;
}): string {
  if (info.delayMs === undefined) {
    return `Reconnecting · try ${info.attempt}…`;
  }
  return `Reconnecting · try ${info.attempt}… (next try in ${formatWaitDuration(info.delayMs)} · Esc stops)`;
}

/** Calm one-line system notice after waking from computer sleep during an outage. */
export function formatSleepRecoveryNotice(sleptMs: number): string {
  return `Your computer slept ${formatSleepDuration(sleptMs)}. Reconnecting…`;
}

/** Optional env override `OMEGA_NETWORK_RECONNECT_MAX_MS`; unset/invalid defaults to Infinity. */
export function resolveNetworkReconnectMaxWaitMs(
  env: Readonly<Record<string, string | undefined>> | undefined,
): number {
  const raw = env?.OMEGA_NETWORK_RECONNECT_MAX_MS?.trim();
  if (raw === undefined || raw === "") return Number.POSITIVE_INFINITY;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.POSITIVE_INFINITY;
}

interface ReconnectSessionState {
  succeededOnce: boolean;
}

/**
 * Wraps `inner` so pure network-loss failures (before any output) wait with exponential backoff
 * and reconnect automatically, while preserving all provider metadata, capabilities, and physical maps.
 */
export function withNetworkReconnect(
  inner: ModelProvider,
  options: NetworkReconnectOptions,
): ModelProvider {
  return wrapWithNetworkReconnect(inner, options, { succeededOnce: false });
}

function wrapWithNetworkReconnect(
  inner: ModelProvider,
  options: NetworkReconnectOptions,
  sessionState: ReconnectSessionState,
): ModelProvider {
  const sleepFn = options.sleep ?? abortableSleep;
  const nowFn = options.now ?? Date.now;
  const delayFor = options.delayFor ?? networkReconnectDelayMs;
  const maxWaitMs = options.maxWaitMs ?? Number.POSITIVE_INFINITY;
  const sleepGapMs = options.sleepGapMs ?? SLEEP_DETECT_GAP_MS;
  const initialMaxAttempts = Math.max(
    0,
    Math.floor(options.initialMaxAttempts ?? DEFAULT_INITIAL_NETWORK_RECONNECT_MAX_ATTEMPTS),
  );

  const waitBeforeProbe = async (
    request: ModelRequest,
    error: unknown,
    state: { attempt: number; backoffIndex: number; waitedMs: number },
  ): Promise<boolean> => {
    if (request.signal?.aborted === true) return false;
    // Behind the one-key gateway a lost connection says nothing about whether the request ran and was billed.
    if (isOneKeyFailoverForbidden(error)) return false;
    if (!isNetworkDisconnectError(error) || !options.shouldReconnect(request, error)) return false;
    if (!sessionState.succeededOnce && state.attempt >= initialMaxAttempts) return false;

    const nextBackoff = state.backoffIndex + 1;
    const delayMs = Math.max(0, delayFor(nextBackoff));
    if (Number.isFinite(maxWaitMs) && state.waitedMs + delayMs > maxWaitMs) return false;

    state.attempt += 1;
    state.backoffIndex = nextBackoff;
    options.onWait?.({ attempt: state.attempt, delayMs, error, request });

    const signal = request.signal ?? new AbortController().signal;
    const beforeSleep = nowFn();
    await sleepFn(delayMs, signal);
    if (signal.aborted) {
      options.onCancel?.({ attempt: state.attempt, request });
      throw abortErrorFrom(signal);
    }

    const wallElapsed = Math.max(0, nowFn() - beforeSleep);
    if (wallElapsed > delayMs + sleepGapMs) {
      // Laptop slept: reset backoff so Wi-Fi re-association is picked up quickly.
      state.backoffIndex = 0;
      options.onSleepDetected?.({ sleptMs: Math.max(0, wallElapsed - delayMs), request });
    }
    state.waitedMs += delayMs;
    options.onProbe?.({ attempt: state.attempt, request });
    return true;
  };

  const wrapped = ownCopyOf(inner);

  wrapped.generate = async (request: ModelRequest): Promise<ModelResponse> => {
    const state = { attempt: 0, backoffIndex: 0, waitedMs: 0 };
    while (true) {
      try {
        const response =
          state.attempt === 0
            ? await inner.generate(request)
            : await reconnectProbeScope.run(true, () => inner.generate(request));
        sessionState.succeededOnce = true;
        if (state.attempt > 0) {
          options.onRecovered?.({ attempt: state.attempt, request });
        }
        return response;
      } catch (error) {
        const shouldContinue = await waitBeforeProbe(request, error, state);
        if (!shouldContinue) throw error;
      }
    }
  };

  const innerStream = inner.stream;
  if (innerStream !== undefined) {
    wrapped.stream = async function* (request: ModelRequest): AsyncIterable<ModelStreamEvent> {
      const state = { attempt: 0, backoffIndex: 0, waitedMs: 0 };
      let emittedOutput = false;
      let notifiedRecovery = false;
      while (true) {
        try {
          const stream =
            state.attempt === 0
              ? innerStream.call(inner, request)
              : readWithin(
                  (step) => reconnectProbeScope.run(true, step),
                  () => innerStream.call(inner, request),
                );
          for await (const event of stream) {
            if (!NON_OUTPUT_STREAM_KINDS.has(event.kind)) {
              emittedOutput = true;
              sessionState.succeededOnce = true;
              if (state.attempt > 0 && !notifiedRecovery) {
                notifiedRecovery = true;
                options.onRecovered?.({ attempt: state.attempt, request });
              }
            }
            yield event;
          }
          sessionState.succeededOnce = true;
          if (state.attempt > 0 && !notifiedRecovery) {
            notifiedRecovery = true;
            options.onRecovered?.({ attempt: state.attempt, request });
          }
          return;
        } catch (error) {
          if (emittedOutput) throw error;
          const shouldContinue = await waitBeforeProbe(request, error, state);
          if (!shouldContinue) throw error;
        }
      }
    };
  }

  const innerMap = Object.hasOwn(inner, PHYSICAL_MAP_SYMBOL)
    ? (inner as unknown as Record<symbol, unknown>)[PHYSICAL_MAP_SYMBOL]
    : undefined;
  if (typeof innerMap === "function") {
    const mapFn = innerMap as (map: (physical: ModelProvider) => ModelProvider) => ModelProvider;
    Object.defineProperty(wrapped, PHYSICAL_MAP_SYMBOL, {
      configurable: true,
      enumerable: false,
      value: (map: (physical: ModelProvider) => ModelProvider): ModelProvider =>
        wrapWithNetworkReconnect(mapFn(map), options, sessionState),
    });
  }

  return wrapped;
}

export interface NetworkReconnectHudOptions {
  readonly isForeground: (request: ModelRequest) => boolean;
  readonly currentLabel: () => string | undefined;
  readonly show: (label: string) => void;
  readonly onSleepNotice?: (text: string) => void;
  readonly societyWait?: {
    readonly onRetry: (info: {
      readonly attempt: number;
      readonly delayMs: number;
      readonly error: unknown;
      readonly request: ModelRequest;
    }) => void;
    readonly onRetryResume: (info: {
      readonly attempt: number;
      readonly request: ModelRequest;
    }) => void;
  };
}

/** Coordinates calm foreground HUD status + swarm wait indicator + laptop-sleep notice across reconnects. */
export function createNetworkReconnectHud(
  options: NetworkReconnectHudOptions,
): Pick<
  NetworkReconnectOptions,
  "onWait" | "onProbe" | "onRecovered" | "onCancel" | "onSleepDetected"
> {
  const painted = new WeakMap<
    ModelRequest,
    { label: string; readonly restore: string | undefined }
  >();
  const restoreForeground = (request: ModelRequest): void => {
    const entry = painted.get(request);
    if (entry === undefined) return;
    painted.delete(request);
    if (options.isForeground(request) && options.currentLabel() === entry.label) {
      options.show(entry.restore ?? "thinking");
    }
  };
  return {
    onWait({ attempt, delayMs, error, request }) {
      tellAgentOfWait(error, delayMs);
      if (!options.isForeground(request)) {
        options.societyWait?.onRetry({ attempt, delayMs, error, request });
        return;
      }
      noteFailedTry("network error", delayMs);
      const label = formatNetworkReconnectStatus({ attempt, delayMs });
      const earlier = painted.get(request);
      painted.set(request, { label, restore: earlier?.restore ?? options.currentLabel() });
      options.show(label);
    },
    onProbe({ attempt, request }) {
      tellAgentOfResume();
      if (!options.isForeground(request)) {
        options.societyWait?.onRetryResume({ attempt, request });
        return;
      }
      const label = formatNetworkReconnectStatus({ attempt });
      const earlier = painted.get(request);
      painted.set(request, { label, restore: earlier?.restore ?? options.currentLabel() });
      options.show(label);
    },
    onRecovered({ attempt, request }) {
      tellAgentOfResume();
      if (!options.isForeground(request)) {
        options.societyWait?.onRetryResume({ attempt, request });
        return;
      }
      restoreForeground(request);
    },
    onCancel({ attempt, request }) {
      tellAgentOfResume();
      if (!options.isForeground(request)) {
        options.societyWait?.onRetryResume({ attempt, request });
        return;
      }
      restoreForeground(request);
    },
    onSleepDetected({ sleptMs, request }) {
      if (options.isForeground(request)) {
        options.onSleepNotice?.(formatSleepRecoveryNotice(sleptMs));
      }
    },
  };
}

function isTlsOrCertFailure(codeStr: string | undefined, messageStr: string | undefined): boolean {
  if (codeStr !== undefined) {
    for (const prefix of TLS_CERT_CODE_PREFIXES) {
      if (codeStr.startsWith(prefix)) return true;
    }
  }
  return messageStr !== undefined && TLS_CERT_MESSAGE.test(messageStr);
}

function hasLoopbackField(node: object, messageStr: string | undefined): boolean {
  if (
    isLoopbackTarget(ownField(node, "address")) ||
    isLoopbackTarget(ownField(node, "hostname")) ||
    isLoopbackTarget(ownField(node, "host")) ||
    isLoopbackTarget(ownField(node, "url"))
  ) {
    return true;
  }
  return messageStr !== undefined && isLoopbackTarget(messageStr);
}

function isDispatchedNode(node: object): boolean {
  const direct = ownField(node, "dispatched");
  if (direct === true || direct === "unknown") return true;
  const meta = ownField(node, "metadata");
  if (meta !== null && typeof meta === "object") {
    const metaDispatched = ownField(meta, "dispatched");
    if (metaDispatched === true || metaDispatched === "unknown") return true;
  }
  return false;
}

function walkErrorChain(root: unknown): unknown[] {
  const out: unknown[] = [];
  const queue: unknown[] = [root];
  const seen = new WeakSet<object>();
  while (queue.length > 0 && out.length < 16) {
    const current = queue.shift();
    if (current !== null && typeof current === "object") {
      if (seen.has(current)) continue;
      seen.add(current);
      out.push(current);
      const cause = ownField(current, "cause");
      if (cause !== undefined) queue.push(cause);
      const errors = ownField(current, "errors");
      if (Array.isArray(errors)) queue.push(...errors);
    } else if (current !== undefined) {
      out.push(current);
    }
  }
  return out;
}

function httpStatusOf(node: object): number | undefined {
  const candidates = [
    ownField(node, "status"),
    ownField(node, "statusCode"),
    ownField(node, "httpStatus"),
    (() => {
      const response = ownField(node, "response");
      return response !== null && typeof response === "object"
        ? ownField(response, "status")
        : undefined;
    })(),
  ];
  for (const value of candidates) {
    if (typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599) {
      return value;
    }
  }
  return undefined;
}

function abortErrorFrom(signal: AbortSignal): unknown {
  if (signal.reason instanceof Error) return signal.reason;
  const err = new Error("Reconnection cancelled.");
  err.name = "AbortError";
  return err;
}

function formatWaitDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem === 0 ? `${minutes}m` : `${minutes}m ${rem}s`;
}

function formatSleepDuration(ms: number): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1_000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.round(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}
// Imported last (imports are hoisted) so the line numbers above, which the docs cite, keep their place.
import { isOneKeyFailoverForbidden } from "@omega/core";
