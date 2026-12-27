/** Whether a call for a team starts anybody: asked by the gate before the card, and by the tool itself, so that both say the same. */
import type { JsonObject } from "@omega/core";
import { ownField } from "../own-fields.js";
import { isConversationalTurn } from "../society/engagement-gate.js";
import { partGoals } from "./delegate-parts.js";
import { cannotWriteYet } from "./named-parts.js";

/** Why this call starts no agent: the tool answers with it at once, and the person is not asked about it. */
export function whyNobodyStarts(given: JsonObject): string | undefined {
  const noWriting = cannotWriteYet(given);
  if (noWriting !== undefined) return noWriting;
  const goals = partGoals(given);
  // Who names two parts or more does not chat, however short the task beside them is.
  if (goals.length > 1) return undefined;
  const task = ownField(given, "task");
  const words = typeof task === "string" && task.trim() !== "" ? task : goals[0];
  return words !== undefined && isConversationalTurn(words)
    ? "This is a conversational turn — answer it directly. delegate_to_society is for decomposable multi-lane work."
    : undefined;
}
