import {
  fetchAccountUsageLimits,
  formatAccountUsageLimitsText,
  type AccountUsageLimitsSnapshot,
} from "./chat/account-usage-limits.js";

export interface UsageLimitsCommandIo {
  readonly stdout?: Pick<NodeJS.WriteStream, "write">;
  readonly stderr?: Pick<NodeJS.WriteStream, "write">;
  readonly env?: NodeJS.ProcessEnv;
}

const write = (io: UsageLimitsCommandIo, text: string): void => {
  (io.stdout ?? process.stdout).write(text);
};

function parseArgs(args: readonly string[]): {
  readonly json: boolean;
  readonly refresh: boolean;
  readonly invalid?: string;
} {
  let json = false;
  let refresh = false;
  for (const arg of args) {
    if (arg === "--json") json = true;
    else if (arg === "--refresh") refresh = true;
    else if (arg === "--help" || arg === "-h") continue;
    else return { json, refresh, invalid: arg };
  }
  return { json, refresh };
}

/** Standalone `omega usage` / `omega limits`; all provider calls remain inside the on-demand fetcher. */
export async function usageLimitsCommand(
  args: readonly string[],
  io: UsageLimitsCommandIo = {},
): Promise<number> {
  const parsed = parseArgs(args);
  if (parsed.invalid !== undefined) {
    (io.stderr ?? process.stderr).write(
      `Unknown option for usage/limits: ${parsed.invalid}. Use --json or --refresh.\n`,
    );
    return 2;
  }
  if (args.includes("--help") || args.includes("-h")) {
    write(io, "Usage: omega usage|limits [--json] [--refresh]\n");
    return 0;
  }
  const env = io.env ?? process.env;
  const report = await fetchAccountUsageLimits({ refresh: parsed.refresh, env });
  const stableReport = { session: report.session ?? {}, ...report };
  if (parsed.json) {
    write(io, `${JSON.stringify(stableReport)}\n`);
  } else {
    const session = stableReport.session as Record<string, unknown>;
    const sessionTokens =
      typeof session.inputTokens === "number" || typeof session.outputTokens === "number"
        ? `tokens in ${session.inputTokens ?? 0} · out ${session.outputTokens ?? 0}`
        : "tokens unavailable";
    write(io, `Session\n  ${sessionTokens}\n${formatAccountUsageLimitsText(stableReport)}\n`);
  }
  return 0;
}

export type { AccountUsageLimitsSnapshot };
