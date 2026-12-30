/**
 * What the commands say to a person, all in one form: first the fact in a whole sentence, then at most a few rows
 * `name: value`, last what can be done next. A script (`--json`, `-p`, a pipe) and `/verbose` keep every row of the
 * long forms. What is said about a command itself stands in plain-command-words.ts; `/cost`, `/context` and
 * `/status` stand in plain-status-words.ts.
 */
import { atMoment, waitInWords } from "./asked-wait.js";
import type { ChatCostSnapshot } from "./cost-surface.js";
import { effectiveChatEffort } from "./operator-effort.js";
import { LEVEL_NAMES } from "./plain-mode-words.js";
import { block } from "./plain-command-words.js";
import { costForPerson } from "./plain-status-words.js";
import type { ChatConfigStatusInput, ChatUsageStatusInput } from "./status-formatters.js";
import { swarmWorktreeForPerson } from "./swarm-worktree-policy.js";
import { nameOnScreen } from "./terminal-text-sanitizer.js";

const count = (value: number): string => value.toLocaleString("en-US");
/** Where the rows are that this form leaves out. */
const allRows = (command: string): string => `/verbose, then ${command}, shows every row.`;

/** `/logout` with nothing to remove. */
export const NO_SIGN_IN_SAVED =
  "No sign-in is saved here, so there is nothing to remove. /login adds one.";

/** `/review`, `/commit` and the others that start a message of their own: what it may do. The work itself shows below. */
export function startedForPerson(
  command: string,
  may: {
    readonly mayReadFiles: boolean;
    readonly mayRunShell: boolean;
    readonly mayWriteFiles: boolean;
    readonly mayModifyGit: boolean;
    readonly liveNetwork: boolean;
  },
): string {
  const parts = [
    ...(may.mayReadFiles ? ["read files"] : []),
    ...(may.mayWriteFiles ? ["change files"] : []),
    ...(may.mayRunShell ? ["run commands"] : []),
    ...(may.mayModifyGit ? ["change what git holds"] : []),
    ...(may.liveNetwork ? ["use the internet"] : []),
  ];
  const what =
    parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}` : parts[0];
  return block([
    `${command} has started.${what === undefined ? "" : ` It can ${what}, and asks you as always.`}`,
  ]);
}

/** `/diff` with nothing to show. */
export function noChangesForPerson(mode: string, ref: string | undefined): string {
  return mode === "uncommitted"
    ? "No file has changed since the last commit."
    : mode === "staged"
      ? "Nothing is staged for the next commit."
      : `No changes${ref === undefined ? "" : ` against ${nameOnScreen(ref)}`}.`;
}

/** A limit that the person set for this chat at its start (`--token-budget`, `--cost-budget-usd`). */
export interface ChatLimit {
  readonly tokens?: number | undefined;
  readonly usd?: number | undefined;
}

/** `40,000 tokens and $5`; undefined without a limit. */
function limitWords({ tokens, usd }: ChatLimit): string | undefined {
  const parts = [
    ...(tokens === undefined ? [] : [`${count(tokens)} tokens`]),
    ...(usd === undefined ? [] : [`$${usd}`]),
  ];
  return parts.length === 0 ? undefined : parts.join(" and ");
}

/** `/usage`: what `/cost` says, and what is left at the provider and this month. */
export function usageForPerson(
  input: Pick<ChatUsageStatusInput, "backgroundTasks"> & {
    readonly cost: ChatCostSnapshot;
    readonly providerUsage: ChatUsageStatusInput["providerUsage"];
    readonly monthlyQuota: ChatUsageStatusInput["monthlyQuota"];
    readonly limit?: ChatLimit | undefined;
    readonly sentinel?: ChatUsageStatusInput["sentinel"];
    readonly account?: ChatUsageStatusInput["account"];
    readonly accounts?: ChatUsageStatusInput["accounts"];
    readonly rateLimits?: ChatUsageStatusInput["rateLimits"];
  },
): string {
  const { monthlyQuota: month, providerUsage: left } = input;
  const running = input.backgroundTasks.filter((task) => task.status === "running").length;
  const ends = left?.limitEndsAtMs ?? left?.resetAtMs;
  const part = (
    remaining: number | undefined,
    limit: number | undefined,
    what: string,
  ): readonly string[] =>
    remaining === undefined
      ? []
      : [`${count(remaining)}${limit === undefined ? "" : ` of ${count(limit)}`} ${what}`];
  const parts = [
    ...part(left?.remainingRequests, left?.limitRequests, "requests"),
    ...part(left?.remainingTokens, left?.limitTokens, "tokens"),
  ];
  const { limit = {}, sentinel } = input;
  const most = limitWords(limit);
  const isOver =
    sentinel !== undefined &&
    ((limit.tokens !== undefined && sentinel.totalTokens > limit.tokens) ||
      (limit.usd !== undefined && sentinel.totalCostUsd > limit.usd));
  const rows = [
    ...(most === undefined
      ? []
      : [`limit for this chat: ${most} · ${isOver ? "it is over that now" : "not reached"}`]),
    ...(parts.length === 0
      ? []
      : [
          `left at the provider: ${parts.join(" · ")}${ends === undefined ? "" : ` · new again ${atMoment(ends)}`}`,
        ]),
    ...(month === undefined
      ? []
      : [`left this month: $${month.remainingUsd.toFixed(2)} of $${month.ceilingUsd.toFixed(2)}`]),
    ...(running === 0
      ? []
      : [
          `runs now: ${count(running)} background ${running === 1 ? "task" : "tasks"} · /tasks shows them`,
        ]),
    ...accountUsageRowsForPerson(input.account, input.rateLimits, input.accounts),
  ];
  return `${costForPerson(input.cost)}${rows.map((row) => `  ${row}\n`).join("")}`;
}

function formatResetSuffix(value: string | number | undefined): string {
  const at = typeof value === "number" ? value : value === undefined ? undefined : Date.parse(value);
  if (at === undefined || !Number.isFinite(at)) return "";
  return ` · resets in ${waitInWords(Math.max(0, at - Date.now()))} (${atMoment(at)})`;
}

function accountUsageRowsForPerson(
  account: ChatUsageStatusInput["account"],
  rateLimits: ChatUsageStatusInput["rateLimits"],
  accounts: ChatUsageStatusInput["accounts"],
): readonly string[] {
  const rows: string[] = [];
  if (account !== undefined) {
    const windows = account.windows ?? [];
    for (const window of windows) {
      const pct = window.usedPercent === undefined ? "?" : `${Math.round(window.usedPercent)}%`;
      rows.push(`${window.name}: ${pct} used${formatResetSuffix(window.resetAt)}`);
    }
    if (account.credits !== undefined) {
      const { credits } = account;
      const suffix = credits.currency ? ` ${credits.currency}` : "";
      const summary = credits.unlimited
        ? "unlimited"
        : credits.balance !== undefined
          ? `${credits.balance}${suffix}`
          : credits.used !== undefined && credits.limit !== undefined
            ? `${credits.used} of ${credits.limit}${suffix} used`
            : undefined;
      if (summary !== undefined) rows.push(`credits: ${summary}`);
    }
    if (windows.length === 0 && account.credits === undefined && account.unavailableReason !== undefined) {
      rows.push(`account limits: ${account.unavailableReason}`);
    }
  }
  if (rateLimits !== undefined) {
    for (const bucket of rateLimits.buckets) {
      const summary =
        bucket.remaining !== undefined && bucket.limit !== undefined
          ? `${count(bucket.remaining)} of ${count(bucket.limit)}${bucket.unit ? ` ${bucket.unit}` : ""}`
          : bucket.remaining !== undefined
            ? `${count(bucket.remaining)}${bucket.unit ? ` ${bucket.unit}` : ""}`
            : bucket.usedPercent !== undefined
              ? `${Math.round(bucket.usedPercent)}% used`
              : undefined;
      if (summary !== undefined) {
        rows.push(`rate limit (${bucket.name}): ${summary}${formatResetSuffix(bucket.resetAt)}`);
      }
    }
    if (rateLimits.cooldownUntil !== undefined) {
      const suffix = formatResetSuffix(rateLimits.cooldownUntil);
      if (suffix) rows.push(`cooldown: active${suffix.replace(" · resets in ", " for ")}`);
    }
  }
  if (accounts !== undefined && accounts.length > 0) {
    const items = accounts.map((row) => {
      const reset = row.resetInMs === undefined ? "" : ` (resets in ${waitInWords(row.resetInMs)})`;
      return `${row.label} (${row.provider}, ${row.health}${row.active ? ", active" : ""})${reset}`;
    });
    rows.push(`accounts: ${items.join(", ")}`);
  }
  return rows;
}

/** `/settings` and `/config`: what is set, and the command that changes it. */
export function settingsForPerson(
  input: ChatConfigStatusInput,
  command: string,
  hasEffort: boolean,
): string {
  const { operator } = input;
  return block([
    hasEffort
      ? `model: ${input.model} from ${input.providerId}, ${effectiveChatEffort(operator)} effort · /model and /effort change it`
      : `model: ${input.model} from ${input.providerId} · /model changes it`,
    `Omega ${LEVEL_NAMES[operator.permissionMode ?? "default"]} · /mode changes that`,
    `folder: ${nameOnScreen(input.workspaceRoot)}`,
    `colors: ${operator.theme} · /theme changes them`,
    `learns from this project: ${input.learningEnabled ? "yes · /memory shows what it remembers" : "no"}`,
    `MCP servers: ${input.mcpServerCount === 0 ? "none" : count(input.mcpServerCount)} · /mcp shows more`,
    ...(input.swarmWorktree === undefined ? [] : [swarmWorktreeForPerson(input.swarmWorktree)]),
    `limit for this chat: ${limitWords({ tokens: input.sentinelTokenBudget, usd: input.sentinelCostBudgetUsd }) ?? "none"}`,
    allRows(command),
  ]);
}
