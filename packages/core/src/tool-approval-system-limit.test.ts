/** A command that this system cannot start was refused by nobody: the next request asks for another way and does not forbid one. */
import { expect, it } from "vitest";
import { ProviderRegistry } from "./models.js";
import { OmegaRuntime } from "./runtime.js";
import { personKeptACallFromRunning, toolCallDidNotRun } from "./tool-approval-rejection.js";
import { defineTool, ToolRegistry } from "./tools.js";
import type { ModelProvider, ModelRequest, ToolApprovalDecision } from "./types.js";

const REASON =
  "The command did not start. Write the long text to a file first, then run a short command that reads the file.";
async function nextRequest(metadata: ToolApprovalDecision["metadata"]): Promise<ModelRequest> {
  const requests: ModelRequest[] = [];
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    async generate(request) {
      requests.push(request);
      return requests.length === 1
        ? {
            content: "",
            toolCalls: [{ id: "call", name: "run", arguments: { command: "a long one" } }],
          }
        : { content: "done" };
    },
  };
  const run = defineTool({
    name: "run",
    description: "Runs a command",
    inputSchema: { type: "object", properties: { command: { type: "string" } } },
    annotations: { risk: "high", approval: { mode: "always" } },
    execute: () => "ran",
  });
  await new OmegaRuntime({
    providers: new ProviderRegistry().register(provider),
    tools: new ToolRegistry().register(run),
    approveTool: async () => ({
      approved: false,
      reason: REASON,
      ...(metadata === undefined ? {} : { metadata }),
    }),
  }).run(
    { id: "a", name: "A", instructions: "Answer.", model: "fixture", tools: ["run"] },
    { input: "go" },
  );
  return requests[1]!;
}

it("counts as a call that did not run, and as nobody's no", () => {
  const refused = (posture: string) => ({
    id: "call",
    name: "run",
    ok: false,
    content: REASON,
    metadata: {
      approval: { required: true, approved: false, reviewerId: "operator", metadata: { posture } },
    },
  });
  expect(toolCallDidNotRun(refused("system-limit"))).toBe(true);
  expect(personKeptACallFromRunning(refused("system-limit"))).toBe(false);
  expect(personKeptACallFromRunning(refused("manual"))).toBe(true);
});

it.each([
  ["a system limit", { posture: "system-limit" }, false, "system_limit"],
  ["a sandbox rule", { posture: "sandbox-policy" }, true, "sandbox_policy"],
  ["a person", { declineCause: "denied" }, true, "operator"],
  ["nothing that says who", undefined, true, undefined],
])("after %s", async (_name, metadata, forbids, by) => {
  const { messages } = await nextRequest(metadata);
  expect(
    messages.some(({ content }) => String(content).startsWith("[Omega host instruction")),
  ).toBe(forbids);
  const answer = messages.find((message) => message.role === "tool");
  expect(String(answer?.content)).toContain(REASON);
  if (by !== undefined) expect(String(answer?.content)).toContain(`"refusedBy":"${by}"`);
});
