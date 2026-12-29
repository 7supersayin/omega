/** What the release run of the benchmark may be started with, and the file in which the chat says that it was. */
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ModelProvider } from "@omega/core";
import { resolveTerminalBenchReleasePolicy } from "../../terminal-bench-release-policy.js";
import {
  canonicalTuiReleaseRuntimeJson,
  createTuiReleaseRuntimeConfigWitness,
} from "./release-runtime-evidence.js";
import type { TuiOpenAiAuthRoute } from "./run-witnesses.js";

export const TUI_TERMINAL_BENCH_RUNTIME_LIMITS_WITNESS_ENV =
  "TUI_SIM_RELEASE_RUNTIME_LIMITS_WITNESS_PATH" as const;
export const TUI_TERMINAL_BENCH_RELEASE_MODEL = "gpt-5.6-terra" as const;
export const TUI_TERMINAL_BENCH_RELEASE_EFFORT = "xhigh" as const;

/**
 * The release harness validates this file independently of its environment. Emit it after the
 * provider, runtime loop, and terminal toolkit are constructed, but before any provider attempt.
 * Post-run observations belong exclusively in the separate runtime-evidence artifact.
 */
export function writeTuiTerminalBenchRuntimeLimitsWitness(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly runtimeUnboundedTurns: boolean;
  readonly providerOperationDeadline: "none" | "300000ms";
  readonly terminalToolTimeoutMs: number;
  readonly authRoute: TuiOpenAiAuthRoute;
  readonly backend: string;
  readonly provider: string;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningEffort: string;
  readonly hardIsolationProven: boolean;
}): void {
  const releasePolicy = resolveTerminalBenchReleasePolicy(options.env);
  if (!releasePolicy.releaseGate) return;
  const target = options.env[TUI_TERMINAL_BENCH_RUNTIME_LIMITS_WITNESS_ENV]?.trim();
  if (target === undefined || target.length === 0 || !path.isAbsolute(target)) {
    throw new Error(
      `${TUI_TERMINAL_BENCH_RUNTIME_LIMITS_WITNESS_ENV} must be an absolute release-owned path.`,
    );
  }
  if (
    options.runtimeUnboundedTurns !== true ||
    options.providerOperationDeadline !== "none" ||
    options.terminalToolTimeoutMs !== 0 ||
    options.backend !== "openai" ||
    options.provider !== "openai" ||
    options.providerId !== TUI_TERMINAL_BENCH_RELEASE_MODEL ||
    options.model !== TUI_TERMINAL_BENCH_RELEASE_MODEL ||
    options.reasoningEffort !== TUI_TERMINAL_BENCH_RELEASE_EFFORT ||
    options.hardIsolationProven !== true ||
    options.authRoute.authMode !== "oauth" ||
    options.authRoute.oauthAccountBinding === undefined
  ) {
    throw new Error(
      "Terminal-Bench release mode refused to attest a runtime whose active route or limits are not exact.",
    );
  }
  if (existsSync(target)) {
    throw new Error(
      "Terminal-Bench release mode refuses to replace an existing runtime limits witness.",
    );
  }
  const witness = createTuiReleaseRuntimeConfigWitness({
    runtime: {
      releaseGate: true,
      turns: { unbounded: true, maxTurns: null },
      controller: { progressWatchdog: "none", continuationCap: "none" },
      provider: {
        backend: options.backend,
        provider: options.provider,
        providerId: options.providerId,
        model: options.model,
        reasoningEffort: options.reasoningEffort,
        authMode: options.authRoute.authMode,
        oauthAccountBinding: options.authRoute.oauthAccountBinding,
      },
      terminalTools: { defaultTimeoutMs: 0, unbounded: true, hardIsolationProven: true },
    },
  });
  writeFileSync(target, `${canonicalTuiReleaseRuntimeJson(witness)}\n`, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
}

export function assertTuiTerminalBenchReleaseRequest(
  args: readonly string[],
  injectedProvider: ModelProvider | undefined,
): void {
  if (injectedProvider !== undefined) {
    throw new Error(
      "Terminal-Bench release mode prohibits injected providers; the OpenAI OAuth route must be resolved from the audited Connect store.",
    );
  }
  if (!hasExactlyOneFlagValue(args, "--backend", "openai")) {
    throw new Error("Terminal-Bench release mode requires the explicit OpenAI backend.");
  }
  if (!hasExactlyOneFlagValue(args, "--model", TUI_TERMINAL_BENCH_RELEASE_MODEL)) {
    throw new Error(
      `Terminal-Bench release mode requires explicit --model ${TUI_TERMINAL_BENCH_RELEASE_MODEL}.`,
    );
  }
  const identityChangingFlags = [
    "--lean",
    "--forge-tools",
    "--preaction-deny",
    "--max-retries",
    "--retry-window",
  ];
  if (identityChangingFlags.some((flag) => args.includes(flag))) {
    throw new Error(
      "Terminal-Bench release mode prohibits flags that change the canonical alpha runtime identity.",
    );
  }
}

function hasExactlyOneFlagValue(args: readonly string[], flag: string, expected: string): boolean {
  const indices = args.reduce<number[]>((values, value, index) => {
    if (value === flag) values.push(index);
    return values;
  }, []);
  return indices.length === 1 && args[indices[0]! + 1] === expected;
}

export function assertTuiTerminalBenchReleaseRoute(options: {
  readonly backend: string;
  readonly provider: string;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningEffort?: string;
  readonly authRoute: TuiOpenAiAuthRoute;
  readonly hardIsolationProven?: boolean;
}): void {
  if (
    options.backend !== "openai" ||
    options.provider !== "openai" ||
    options.providerId !== TUI_TERMINAL_BENCH_RELEASE_MODEL ||
    options.model !== TUI_TERMINAL_BENCH_RELEASE_MODEL ||
    (options.reasoningEffort !== undefined &&
      options.reasoningEffort !== TUI_TERMINAL_BENCH_RELEASE_EFFORT) ||
    (options.hardIsolationProven !== undefined && options.hardIsolationProven !== true) ||
    options.authRoute.authMode !== "oauth" ||
    options.authRoute.oauthAccountBinding === undefined
  ) {
    throw new Error(
      `Terminal-Bench release mode requires active OpenAI OAuth ${TUI_TERMINAL_BENCH_RELEASE_MODEL}/${TUI_TERMINAL_BENCH_RELEASE_EFFORT} with proven Docker isolation.`,
    );
  }
}
