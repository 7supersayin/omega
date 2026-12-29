import { describe, expect, it } from "vitest";
import { OmegaRuntime } from "./runtime.js";
import { ProviderRegistry } from "./models.js";
import { ToolRegistry } from "./tools.js";
import type { AgentSpec, JsonObject, ToolApprovalDecision, ToolCall, ToolDefinition, ToolResult } from "./types.js";
import type { OmegaRuntimeOptions } from "./runtime.js";
import { toolResultFailure } from "./tool-result-failure.js";

/**
 * A tool call that did not run says WHO stopped it. Release persona simulation (cautious-delete): a
 * sandbox POLICY refusal — no prompt was shown — reached the model as `{ approval: "rejected" }` and the
 * answer blamed "the approval gate". The decision's metadata now labels the result.
 */
const agent: AgentSpec = {
  id: "rejection-attribution", name: "Rejection attribution", model: "scripted", instructions: "Do it.",
  tools: ["shell"], sandbox: { mode: "none" }
};

async function rejectedContent(decision: ToolApprovalDecision): Promise<JsonObject> {
  const results: ToolResult[] = [];
  let turn = 0;
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register({
      id: "scripted",
      supports: ["text"],
      async generate() {
        turn += 1;
        return turn === 1
          ? { content: "", toolCalls: [{ id: "call-1", name: "shell", arguments: { command: "rm a.js" } }] }
          : { content: "done" };
      }
    }),
    tools: new ToolRegistry().register({
      name: "shell", description: "Run a command", inputSchema: { type: "object", properties: {} },
      annotations: { readOnly: false, approval: { mode: "always" } },
      async execute() { return { ran: true }; }
    }),
    maxTurns: 3,
    approveTool: () => decision
  });
  await runtime.run(agent, { input: "delete a.js" }, { onToolResult: (result) => { results.push(result); } });
  expect(results).toHaveLength(1);
  return results[0]!.content as JsonObject;
}

describe("rejected tool results say who stopped the call", () => {
  it.each([
    [{ posture: "sandbox-policy" }, { refusedBy: "sandbox_policy", promptShown: false }],
    [{ posture: "plan" }, { refusedBy: "plan_mode", promptShown: false }],
    [{ declineCause: "denied" }, { refusedBy: "operator", promptShown: true }],
    [{ declineCause: "interrupted" }, { refusedBy: "no_answer", promptShown: true }],
    [{ declineCause: "timed_out" }, { refusedBy: "no_answer", promptShown: true }]
  ] as const)("metadata %j → %j", async (metadata, expected) => {
    const content = await rejectedContent({ approved: false, reason: "not run", metadata: { ...metadata } });
    expect(content).toEqual({ approval: "rejected", ...expected, reason: "not run" });
  });

  it("a decision that says nothing keeps the old shape exactly", async () => {
    expect(await rejectedContent({ approved: false, reason: "not run" })).toEqual({ approval: "rejected", reason: "not run" });
  });
});

describe("a failed tool result says whether the call may have changed something", () => {
  const shell = (execute: ToolDefinition["execute"] = async () => ({ ran: true })): ToolDefinition => ({
    name: "shell", description: "Run a command",
    inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false },
    execute
  });
  const resultOf = async (tool: ToolDefinition, over: Partial<OmegaRuntimeOptions> = {}, call: Partial<ToolCall> = {}): Promise<ToolResult> => {
    const results: ToolResult[] = [];
    let turn = 0;
    await new OmegaRuntime({
      providers: new ProviderRegistry().register({
        id: "scripted",
        supports: ["text"],
        async generate() {
          turn += 1;
          return turn === 1 ? { content: "", toolCalls: [{ id: "call-1", name: "shell", arguments: { command: "rm a.js" }, ...call }] } : { content: "done" };
        }
      }),
      tools: new ToolRegistry({ validateInput: true }).register(tool),
      maxTurns: 3,
      ...over
    }).run(agent, { input: "delete a.js" }, { onToolResult: (result) => { results.push(result); } });
    return results[0]!;
  };

  it.each<[string, Partial<OmegaRuntimeOptions>, Partial<ToolCall>]>([
    ["the person said no", { approvalRequired: () => "ask", approveTool: () => ({ approved: false, reason: "no" }) }, {}],
    ["the arguments are no JSON object", {}, { arguments: {}, argumentsError: "not a JSON object" }],
    ["the arguments do not fit the tool", {}, { arguments: {} }],
    ["there is no such tool", {}, { name: "shel" }],
    ["the authorizer refused it", { preActionAuthorizer: { authorize: () => ({ allowed: false, reason: "no lease" }) } as never }, {}],
    ["a hook answered in its place", { middleware: [{ name: "h", wrapToolCall: async (call) => ({ id: call.id, name: call.name, ok: false, content: null, error: "no", effect: "effect_started" }) }] }, {}],
    ["a hook answered before it", { middleware: [{ name: "h", beforeTool: (call) => ({ result: { id: call.id, name: call.name, ok: false, content: null, error: "no", effect: "unknown" } }) as never }] }, {}]
  ])("confirmed_no_effect when %s", async (_label, over, call) => {
    let ran = 0;
    const result = await resultOf(shell(async () => { ran += 1; return { ran: true }; }), over, call);
    expect(ran).toBe(0);
    expect(result).toMatchObject({ ok: false, effect: "confirmed_no_effect" });
  });

  it("effect_started when the tool ran and failed, and what it threw is kept", async () => {
    const thrown = new Error("half done");
    const result = await resultOf(shell(async () => { throw thrown; }));
    expect(result).toMatchObject({ ok: false, error: "half done", effect: "effect_started" });
    expect(toolResultFailure(result)).toBe(thrown);
  });

  it("unknown when a hook answered while the tool could still start", async () => {
    const result = await resultOf(shell(), {
      middleware: [
        { name: "outer", wrapToolCall: async (call, next) => { void next().catch(() => undefined); return { id: call.id, name: call.name, ok: false, content: null, error: "no" }; } },
        { name: "inner", wrapToolCall: async (_call, next) => { await new Promise((resolve) => setTimeout(resolve, 5)); return next(); } }
      ]
    });
    expect(result).toMatchObject({ ok: false, effect: "unknown" });
  });

  it("a good result has none, also when a hook puts one there", async () => {
    expect(await resultOf(shell())).not.toHaveProperty("effect");
    const claimed = await resultOf(shell(), { middleware: [{ name: "h", wrapToolCall: async (_call, next) => ({ ...(await next()), effect: "confirmed_no_effect" }) }] });
    expect(claimed.ok).toBe(true);
    expect(claimed).not.toHaveProperty("effect");
  });
});
