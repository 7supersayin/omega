/** The routed plan with Omega's own steps in it. A chat loads it with the first plan it makes; what names those steps is in task-tree-plan-labels.ts. */
import type { ChatTaskPlan } from "./task-tree-tool.js";
import {
  organismEntryFallbackPlan,
  type OrganismEntryFallbackPlanInput,
} from "./task-tree-plan-fallback.js";
import { labelOmegaAddedPlanNodes } from "./task-tree-plan-labels.js";

export * from "./task-tree-plan-labels.js";

/**
 * The routed (`organism_entry`) plan the dispatcher receives, with each node Omega added labelled
 * `added by Omega: <why>`:
 *   - a request about Omega itself (`taskTreeRequestConcernsOmega`, or a run the turn's routing handed
 *     Omega's workstream contract) gets Omega's coverage: the contract plans, capability map, organs, lane mix;
 *   - any other request keeps the planner's tree exactly as planned. When the planner returns no tree,
 *     it gets the generic fallback tree (inspect, then integrate, with research, implement, review or
 *     coordinate nodes when its signals call for them, each labelled) and none of Omega's own nodes.
 */
export function organismEntryPlanWithOrigins(input: OrganismEntryFallbackPlanInput): ChatTaskPlan {
  return labelOmegaAddedPlanNodes(input.plan, organismEntryFallbackPlan(input));
}
