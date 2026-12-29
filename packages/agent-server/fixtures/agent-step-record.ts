// The output record core writes for an agent step, as a workflow whose last step passes it on returns it.
import { type ContentPart, type JsonObject, type RunOutput, runOutputToJson } from "@omega/core";

/** Core's own writer builds the record, so a change to its fields reaches every channel test that uses it. */
export function agentStepRecord(content: string | ContentPart[], agentId = "greeter", extra: Pick<Partial<RunOutput>, "outputTruncation" | "noProgress" | "guardrails"> = {}): JsonObject {
  return runOutputToJson({
    id: "run_internal",
    agentId,
    sessionId: "session_internal",
    traceId: "trace_internal",
    content,
    messages: [],
    toolResults: [{ id: "call_internal", name: "lookup", ok: true, content: "3 rows" }],
    learningItems: [],
    memoriesWritten: [],
    ...extra,
  });
}
/** What a join of two parallel agent steps gives: the first answer was cut at the model's output limit. */
export const joinedRecords = (): JsonObject => ({ inputs: [
  agentStepRecord("Plan A costs", "price_check", { outputTruncation: { reason: "output_limit", providerStopReason: "max_tokens" } }),
  agentStepRecord("Both are legal.", "legal")
] });
/** What a chat reads under the words of an agent that was stopped because it made no progress. */
export const STOPPED_LINE = "The agent made no progress and was stopped before it had an answer. Please ask again in other words.";
export const stopped = { noProgress: { message: "The run was stopped: the model made the same lookup call 16 times.", repeatedCall: { toolName: "lookup", times: 16 } } };
/** The steps of a run whose agent was stopped after it had said `text`: the output step passes on only the text. */
export const stoppedSteps = (text: string) => [
  { nodeId: "input", kind: "input", status: "succeeded", output: "Hi" },
  { nodeId: "greeter", kind: "agent", status: "succeeded", output: agentStepRecord(text, "greeter", stopped) },
  { nodeId: "final", kind: "output", status: "succeeded", output: text }
];
