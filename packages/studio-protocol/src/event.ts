import { agentWorkflowStreamEventToJson, copyAppendOnlyStepsMetadata, type AgentWorkflowStreamEvent } from "@omega/core";
import { StudioProtocolError } from "./errors.js";
import { isJsonValue, type JsonObject } from "./json.js";

export type StudioEvent = ReturnType<typeof studioEventFromCore>;

export function studioEventFromCore(event: AgentWorkflowStreamEvent): JsonObject {
  const projected = agentWorkflowStreamEventToJson(event);
  const value = JSON.parse(JSON.stringify(projected)) as unknown;
  if (!isJsonValue(value) || typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new StudioProtocolError("invalid_run", "workflow event is not JSON-safe");
  }
  // Preserve the non-enumerable append-only step index on checkpoint projections. It is a local optimization hint only;
  // JSON persistence still contains ordinary arrays.
  const checkpoint = (projected as JsonObject).checkpoint;
  const outputCheckpoint = (value as JsonObject).checkpoint;
  if (checkpoint !== undefined && outputCheckpoint !== undefined && typeof checkpoint === "object" && checkpoint !== null && !Array.isArray(checkpoint) && typeof outputCheckpoint === "object" && outputCheckpoint !== null && !Array.isArray(outputCheckpoint)) {
    const sourceState = (checkpoint as JsonObject).state, targetState = (outputCheckpoint as JsonObject).state;
    if (sourceState !== undefined && typeof sourceState === "object" && sourceState !== null && !Array.isArray(sourceState)
      && targetState !== undefined && typeof targetState === "object" && targetState !== null && !Array.isArray(targetState)) {
      copyAppendOnlyStepsMetadata((sourceState as JsonObject).steps, (targetState as JsonObject).steps);
    }
  }
  // A JSON copy, never the runner-held object. Event payloads are user data and stay verbatim.
  return value;
}

/** Persistence projection that keeps a root checkpoint lazy so append-only history is delta encoded by the store. */
export function studioEventForPersistence(event: AgentWorkflowStreamEvent): JsonObject {
  const { checkpoint, ...withoutCheckpoint } = event;
  const projected = agentWorkflowStreamEventToJson(withoutCheckpoint as AgentWorkflowStreamEvent, true) as JsonObject;
  if (checkpoint !== undefined && (event.path === undefined || event.path.length === 0)) {
    (projected as Record<string, unknown>).checkpoint = checkpoint;
  }
  return projected;
}

export function parseStudioEvent(value: unknown): StudioEvent {
  if (!isJsonValue(value) || typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new StudioProtocolError("invalid_run", "event must be a JSON object");
  }
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.kind !== "string" || typeof candidate.timestamp !== "string" || typeof candidate.workflowRunId !== "string") {
    throw new StudioProtocolError("invalid_run", "event requires kind, timestamp and workflowRunId");
  }
  return value as StudioEvent;
}
