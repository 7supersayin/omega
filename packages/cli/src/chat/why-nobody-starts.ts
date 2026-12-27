/** Whether a call for a team starts anybody: asked by the gate before the card, and by the tool itself, so that both say the same. */
import type { JsonObject } from "@omega/core";
import { ownField } from "../own-fields.js";
import { isConversationalTurn } from "../society/engagement-gate.js";
import { partGoals } from "./delegate-parts.js";
import { evaluateManagedToolPolicy, type ManagedToolPolicy } from "./managed-settings.js";
import { cannotWriteYet } from "./named-parts.js";
import { TeamPlaces } from "./team-folder.js";

/** Why this call starts no agent: the tool answers with it at once, and the person is not asked about it. */
export function whyNobodyStarts(given: JsonObject, places = new TeamPlaces()): string | undefined {
  const noWriting = cannotWriteYet(given);
  if (noWriting !== undefined) return noWriting;
  const place = places.of(given);
  if (place !== undefined && "why" in place) return `No agent was started. ${place.why}`;
  const goals = partGoals(given);
  // Who names two parts or more does not chat, however short the task beside them is.
  if (goals.length > 1) return undefined;
  // Core starts a team from two parts on, and would say so only after the yes.
  const children = ownField(given, "children");
  const isOne = Array.isArray(children) && children.length === 1;
  const task = ownField(given, "task");
  const words = typeof task === "string" && task.trim() !== "" ? task : goals[0];
  if (words !== undefined && isConversationalTurn(words))
    return `This is a conversational turn — answer it directly. delegate_to_society is for decomposable multi-lane work.${isOne ? ` ${ONE_AGENT}` : ""}`;
  return isOne
    ? `Nothing was started: a team has two agents or more, and this call names one part. ${ONE_AGENT}`
    : undefined;
}

const ONE_AGENT =
  "If the person asked for an agent, call `start_background_task` with this part as its task; else do it yourself.";

/** Whether one of these rules closes the tool that starts a team. */
export const teamIsClosed = (...rules: readonly (ManagedToolPolicy | undefined)[]): boolean =>
  rules.some((one) => evaluateManagedToolPolicy(one, "delegate_to_society").decision === "deny");
