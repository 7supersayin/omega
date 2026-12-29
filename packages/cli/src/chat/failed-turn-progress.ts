import type { ToolResult } from "@omega/core";
import { toToolResultRecord } from "./stream-records.js";
import type { ChatToolCallRecord, ChatToolResultRecord } from "./types.js";

/** What a turn had done when it failed. */
export interface FailedTurnProgress {
  readonly toolCalls: readonly ChatToolCallRecord[];
  readonly toolResults: readonly ToolResult[];
  /** The text the model had written, also between its tool calls. */
  readonly partialContent: string;
  /** How often the request that failed was sent again. */
  readonly retries: number;
}

/** The fields a failed turn adds to its `--json` record: `toolCalls` and `toolResults` have the form of a turn that worked. */
export interface FailedTurnProgressRecord {
  readonly retries: number;
  readonly toolCalls: readonly ChatToolCallRecord[];
  readonly toolResults: readonly ChatToolResultRecord[];
  readonly partialContent?: string;
  /** One or two sentences on the work above; absent when there was none. */
  readonly partialSummary?: string;
}

export function failedTurnProgressRecord(
  progress: FailedTurnProgress | undefined,
): FailedTurnProgressRecord | undefined {
  if (progress === undefined) return undefined;
  const { retries, toolCalls, partialContent } = progress;
  const toolResults = progress.toolResults.map(toToolResultRecord);
  const hasText = partialContent.trim() !== "";
  const summary = summaryOf(toolCalls, toolResults, hasText);
  return {
    retries,
    toolCalls,
    toolResults,
    ...(hasText ? { partialContent } : {}),
    ...(summary === "" ? {} : { partialSummary: summary }),
  };
}

const NAMED_TOOLS = 6;

function summaryOf(
  calls: readonly ChatToolCallRecord[],
  results: readonly ChatToolResultRecord[],
  hasText: boolean,
): string {
  const ended = new Set(results.map((result) => result.id));
  const open = calls.filter((call) => !ended.has(call.id)).length;
  const failed = results.filter((result) => !result.ok).length;
  const counts = new Map<string, number>();
  for (const { name } of results) counts.set(name, (counts.get(name) ?? 0) + 1);
  const names = [...counts].map(([name, count]) => (count === 1 ? name : `${name} ×${count}`));
  const more = names.length - NAMED_TOOLS;
  const listed = `${names.slice(0, NAMED_TOOLS).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  const steps = (count: number): string => `${count} tool ${count === 1 ? "call" : "calls"}`;
  return [
    results.length === 0
      ? ""
      : `${steps(results.length)} ended before the failure (${listed})${failed === 0 ? "" : `, ${failed} of them with an error`}.`,
    open === 0 ? "" : `${steps(open)} had no result yet.`,
    hasText ? "The text written so far is in partialContent." : "",
  ]
    .filter((sentence) => sentence !== "")
    .join(" ");
}
