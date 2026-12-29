import type { JsonValue } from "@omega/core";
import { parseTaskTreeSocietyInput } from "../task-tree-society-tool.js";
import type { TaskTreeElasticRequest } from "./types.js";

type ParsedElasticInput =
  | { readonly ok: true; readonly request: TaskTreeElasticRequest }
  | { readonly ok: false; readonly error: string };

function isJsonObjectValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedNumber(value: unknown, fallback: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(Math.floor(value), max))
    : fallback;
}

export function parseTaskTreeElasticInput(rawInput: JsonValue | undefined): ParsedElasticInput {
  const parsed = parseTaskTreeSocietyInput(rawInput);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error.replace("run_task_tree_society", "run_task_tree_elastic") };
  }
  const input = isJsonObjectValue(rawInput) ? rawInput : {};
  return {
    ok: true,
    request: {
      dispatch: parsed.request.dispatch,
      waitMs: parsed.request.waitMs,
      ...(parsed.request.nodeId !== undefined ? { nodeId: parsed.request.nodeId } : {}),
      maxMembers: boundedNumber(input.maxMembers, 6, Number.POSITIVE_INFINITY), // any count: the run-wide member limit and budgets bound it
      ...namedWidth(input.maxConcurrent), // at most the host's width: a model never sets its own
    },
  };
}

/**
 * How many members of a step's team work at once: as for every other team of the chat (`how-many-at-once.ts`), the usual
 * number or the one that was asked for, and at most the width set with `OMEGA_SOCIETY_FAN_OUT_CONCURRENCY`. The member count stays
 * unlimited.
 *
 * A value of that variable that is not a whole number of at least 1 is ignored here, so it never makes a call fail.
 */
export function modelElasticConcurrency(
  value: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
  chat: Pick<TeamToSeat, "hasMoneyLimit" | "isOnThisComputer"> = {},
): number {
  const asked = typeof value === "number" ? value : undefined;
  const { atOnce } = (() => {
    try {
      return howManyAtOnce({ ...chat, asked }, env);
    } catch {
      return howManyAtOnce({ ...chat, asked }, {});
    }
  })();
  return asked === undefined || !Number.isFinite(asked) ? atOnce : Math.max(1, Math.min(atOnce, Math.floor(asked)));
}

/** The width that a call names for the team of a step. Without one the chat decides when the team begins: it knows its limit and its model. */
export const namedWidth = (value: unknown): { readonly maxConcurrent?: number } =>
  typeof value === "number" && Number.isFinite(value) ? { maxConcurrent: modelElasticConcurrency(value) } : {};

// Imports for the host's width, here so the lines above do not move.
import { howManyAtOnce, MOST_AT_ONCE, USUAL_AT_ONCE, type TeamToSeat } from "../../society/how-many-at-once.js";

/** For the model, on every tool that takes the number for the team of a step. */
export const AGENTS_AT_ONCE = `How many of that team's agents work at the same time: ${USUAL_AT_ONCE} unless set, or the number the person named, up to ${MOST_AT_ONCE}.`;
