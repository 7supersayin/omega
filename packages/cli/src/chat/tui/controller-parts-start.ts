/** Small parts of live-controller.ts that need nothing of its state. */
import { OmegaConnectStore } from "../../connect/store.js";
import { resolveTerminalBenchReleasePolicy } from "../../terminal-bench-release-policy.js";
import { askedOf } from "../named-setup-model.js";
import { isTransientChatErrorForRetryWindow } from "../retry-policy.js";
import {
  appendTaskTreeReceiptsFromToolResults,
  type ChatTaskTreeReceiptOrigin,
  type ChatTaskTreeReceiptRecord,
} from "../task-tree-receipts-tool.js";
import { valueAfter } from "../utils.js";
import { safeTuiText } from "./error-safety.js";
import type { TuiOpenAiAuthRoute, TuiParityProviderSource } from "./run-witnesses.js";
import type { StartAsked, TuiEventHandlers, TuiModelOption } from "./types.js";
import type { ToolResult } from "@omega/core";
import { createHash } from "node:crypto";

/** Merge callback-time and settlement-time task-tree results under one stable dispatch identity. */
export function appendTaskTreeReceiptsByResultIdentity(
  target: ChatTaskTreeReceiptRecord[],
  results: readonly ToolResult[],
  turn: number,
  origin?: ChatTaskTreeReceiptOrigin,
): ChatTaskTreeReceiptRecord[] {
  return results.flatMap((result) =>
    appendTaskTreeReceiptsFromToolResults(target, [result], {
      turn,
      runId: origin?.controllerRunId ?? `${result.name}:${result.id}`,
      ...(origin !== undefined ? { origin } : {}),
    }),
  );
}

export interface TuiProviderOperationDeadlinePolicy {
  /** Undefined means the release gate deliberately installs no TUI-side provider deadline wrapper. */
  readonly providerOperationDeadlineMs: number | undefined;
  /** Secret-free runtime receipt field. Only `none` is valid for a release attestation. */
  readonly providerOperationDeadline: "none" | "300000ms";
}

/**
 * Terminal-Bench may disable the TUI's normal provider deadline only under the exact child-process
 * contract installed by the release gate. A partial or malformed contract fails before a provider is built.
 */
export function resolveTuiProviderOperationDeadlinePolicy(
  env: NodeJS.ProcessEnv = process.env,
): TuiProviderOperationDeadlinePolicy {
  const policy = resolveTerminalBenchReleasePolicy(env);
  return {
    providerOperationDeadlineMs: policy.providerOperationDeadlineMs,
    providerOperationDeadline: policy.providerOperationDeadline,
  };
}

/**
 * The REAL TUI controller. It builds the actual Omega chat runtime ONCE (startup → tools → app → agent →
 * the full slash composition) and runs on a single persistent session. So:
 *  - turns run through `app.controller.run` → REAL tool execution + the REAL approval gate (routed to the
 *    TUI approval overlay), genuine streaming, conversation history;
 *  - backend `/…` commands dispatch through the REAL `slashRegistry` against the SAME app/memory/history/
 *    operator state — so stateful commands (`/correct`, `/add`, `/model`, …) mutate the LIVE session.
 * No split-brain: one set of state powers both turns and slash commands.
 */

export interface DefaultSocietyRouting {
  readonly societyModeOn: boolean;
  readonly societyAutoMode: boolean;
  readonly societyElasticMode: boolean;
}

/**
 * Bench-mode society lane: when a harness-driven session sets OMEGA_BENCH_SOCIETY=1, the
 * launch routing defaults to the society AUTO triple (gate-decided engagement, elastic-capable
 * fork-join; `/route auto` no longer selects it — that is the shipped direct default). Research turns then fan out to parallel
 * members and merge their answers instead of always running solo. Explicit operator controls
 * (`--society-auto`, `--no-society-auto`, OMEGA_SOCIETY_AUTO) still win over this default.
 */
export const OMEGA_BENCH_SOCIETY_ENV = "OMEGA_BENCH_SOCIETY" as const;

export function resolveDefaultSocietyRouting(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): DefaultSocietyRouting {
  if (args.includes("--society-auto")) {
    return { societyModeOn: false, societyAutoMode: true, societyElasticMode: false };
  }
  if (args.includes("--no-society-auto")) {
    return { societyModeOn: false, societyAutoMode: false, societyElasticMode: false };
  }
  const raw = env.OMEGA_SOCIETY_AUTO;
  if (raw === "1" || raw === "true" || raw === "yes") {
    return { societyModeOn: false, societyAutoMode: true, societyElasticMode: false };
  }
  if (raw === "0" || raw === "false" || raw === "no") {
    return { societyModeOn: false, societyAutoMode: false, societyElasticMode: false };
  }
  const benchSociety = env[OMEGA_BENCH_SOCIETY_ENV];
  if (benchSociety === "1" || benchSociety === "true" || benchSociety === "yes") {
    // The bench auto-route triple (society auto + elastic): the engagement gate stays the fan-out
    // authority, and engaged turns route elastic. It is a harness opt-in, NOT what `/workflow auto`
    // selects — that route is the shipped default below (no society lane).
    return { societyModeOn: false, societyAutoMode: true, societyElasticMode: true };
  }
  // DEFAULT = direct assistant (2026-07-05, owner steer): a simple request must get a simple answer, not
  // fork a multi-agent society. Auto-routing to the elastic society is now OPT-IN — enable it with
  // `--society-auto`, `OMEGA_SOCIETY_AUTO=1`, or the `/society` · `/workflow` commands in-session.
  return { societyModeOn: false, societyAutoMode: false, societyElasticMode: false };
}

export function shouldUseTuiRetryWindow(input: {
  readonly error: unknown;
  readonly retryWindowMs: number;
  readonly failoverProviderPresent: boolean;
  readonly attemptLeftNoTrace: boolean;
}): boolean {
  return (
    input.retryWindowMs > 0 &&
    !input.failoverProviderPresent &&
    input.attemptLeftNoTrace &&
    isTransientChatErrorForRetryWindow(input.error)
  );
}

export function redactedOAuthAccountBinding(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0) return undefined;
  return `sha256:${createHash("sha256").update(value.trim()).digest("hex")}`;
}

export async function resolveBoundOpenAiAuthRoute(options: {
  readonly provider: string;
  readonly source: TuiParityProviderSource;
  readonly env: NodeJS.ProcessEnv;
  readonly keyHome?: string;
}): Promise<TuiOpenAiAuthRoute> {
  if (options.provider !== "openai" || options.source !== "connect") {
    return { authMode: "unknown" };
  }
  try {
    const config = await new OmegaConnectStore(
      options.keyHome !== undefined ? { dir: options.keyHome } : { env: options.env },
    ).load();
    const credential = config.credentials.openai;
    if (credential?.authMode === "oauth") {
      const oauthAccountBinding = redactedOAuthAccountBinding(credential.meta?.chatgptAccountId);
      return oauthAccountBinding === undefined
        ? { authMode: "oauth" }
        : { authMode: "oauth", oauthAccountBinding };
    }
    return credential?.authMode === "apiKey" ? { authMode: "apiKey" } : { authMode: "unknown" };
  } catch {
    // Do not emit an attestation or default to apiKey when the auth route cannot be established.
    return { authMode: "unknown" };
  }
}

/**
 * X-7 — the short startup-failure card: the cause, then the runnable fixes, and nothing else.
 *
 * Kept module-level and pure so it renders identically wherever a dead session has to explain itself:
 * once when startup fails, again on every message the operator sends afterwards. Repetition is the
 * point — the operator who types a second message is the operator who did not see the first card.
 */
export function formatStartupFailureCard(failure: StartupFailureCard): string {
  return [
    `✗ ${failure.summary}`,
    ...failure.fixes.map((fix) => `   ${fix}`),
    ...(failure.code !== undefined ? [`   [${failure.code}]`] : []),
  ].join("\n");
}

export function formatTuiStartupTimeout(ms: number): string {
  return ms >= 1_000 ? `${Math.ceil(ms / 1_000)}s` : `${ms}ms`;
}

/** The latched startup failure: one line of cause, the next action, and the stable support code. */
export interface StartupFailureCard {
  readonly summary: string;
  readonly fixes: readonly string[];
  readonly code?: string /** The model that was asked for is what stands in the way: it is not asked for again. */;
  readonly needsOtherModel?: true;
  /** Only a service is missing: the chat asks for one, and a message waits for it. */ readonly toConnect?: true;
}

/** A start with quick MCP servers says nothing about them; one that is still waiting after this long says so. */
export const TUI_MCP_WAIT_NOTICE_AFTER_MS = 1_000;

/** Say once, while `loading` is still waiting for MCP servers, what the chat waits for and when it opens. `waitMs` undefined (a headless run): silent. */
export async function sayWhenMcpWaitIsLong<T>(
  loading: Promise<T>,
  waitMs: number | undefined,
  handlers: TuiEventHandlers,
): Promise<T> {
  const notice =
    waitMs === undefined
      ? undefined
      : setTimeout(() => {
          handlers.onMessage({
            id: "sys-mcp-wait",
            role: "system",
            text: `Waiting for MCP servers to answer. The chat opens within ${formatTuiStartupTimeout(waitMs)}, with or without them.`,
          });
        }, TUI_MCP_WAIT_NOTICE_AFTER_MS);
  try {
    return await loading;
  } finally {
    clearTimeout(notice);
  }
}

export const modelUnavailable = (failure: StartupFailureCard | undefined): boolean =>
  failure !== undefined && /^model ".*" is not available on /u.test(failure.summary);

/** What the start was asked for, without a model its provider does not have or that cannot run: setup does not ask for that one again. */
export function argsAsked(
  failure: StartupFailureCard | undefined,
  args: readonly string[],
): readonly string[] {
  return modelUnavailable(failure) || failure?.needsOtherModel === true
    ? args.filter(
        (arg, index) =>
          arg !== "--model" && !arg.startsWith("--model=") && args[index - 1] !== "--model",
      )
    : args;
}

/** `options`, with what `args` ask of each. A name can come from the settings of the folder, so it is shown as text only. */
export function withAsked(
  args: readonly string[],
  options: readonly TuiModelOption[],
): readonly TuiModelOption[] {
  if (valueAfter(args, "--model") === undefined && valueAfter(args, "--backend") === undefined)
    return options;
  return options.map((option) => {
    const asked = option.vendor === "echo" ? undefined : askedOf(option.vendor, args);
    if (asked === undefined) return option;
    return {
      ...option,
      asked: {
        ...asked,
        ...(asked.model !== undefined ? { model: safeTuiText(asked.model) } : {}),
      },
    };
  });
}

/** What a chat that did not start was asked for, for the start screen. */
export function startAsked(
  failure: StartupFailureCard | undefined,
  args: readonly string[],
): StartAsked | undefined {
  if (failure === undefined) return undefined;
  const typed = valueAfter(args, "--model")?.trim();
  const model =
    typed !== undefined && typed !== "" && typed.toLowerCase() !== "auto" ? typed : undefined;
  const name = model ?? valueAfter(args, "--backend")?.trim();
  return name
    ? {
        name: safeTuiText(name),
        model: model !== undefined,
        unavailable: modelUnavailable(failure),
      }
    : undefined;
}
