import { ownField, regExpTest } from "./own-fields.js";
import type { ToolRiskLevel } from "./types.js";

const RANK: Readonly<Record<ToolRiskLevel, number>> = { low: 1, medium: 2, high: 3, critical: 4 };

/** The level that a word stands for, in any case; `undefined` for a word that is no level. */
export function toolRiskLevel(value: unknown): ToolRiskLevel | undefined {
  if (typeof value !== "string") return undefined;
  const word = value.trim().toLowerCase() as ToolRiskLevel;
  return ownField(RANK, word) === undefined ? undefined : word;
}

/** The rank of a declared risk. A word that is no level (`"moderate"`) counts as the riskiest one, no risk at all as none. */
export function riskRank(risk: unknown): number {
  return risk ? RANK[toolRiskLevel(risk) ?? "critical"] : 0;
}

/** The rank of the highest risk that is let through. A word that is no level lets none through. */
export function riskLimitRank(limit: unknown): number {
  const level = toolRiskLevel(limit);
  return level === undefined ? 0 : RANK[level];
}

/** Whether a declared risk is at or above the threshold. Every declared risk is above a threshold that is no level. */
export function reachesRisk(risk: unknown, threshold: unknown): boolean {
  return Boolean(risk) && riskRank(risk) >= riskLimitRank(threshold);
}

/** What the reason of an approval adds when the risk or the threshold is a word that is no level; else nothing. */
export function riskWordsNote(risk: unknown, threshold: unknown): string {
  const wrong = [risk, threshold].filter(
    (value) => Boolean(value) && toolRiskLevel(value) === undefined,
  );
  if (wrong.length === 0) return "";
  const shown = wrong.map((value) =>
    typeof value === "string" && regExpTest(/^[\w .-]{1,40}$/u, value) ? `"${value}"` : "a value",
  );
  return ` No risk level: ${shown.join(", ")}. Use "low", "medium", "high" or "critical".`;
}
