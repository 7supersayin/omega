/** A tool that another tool calls goes through the checks that a program puts in front of its tools, and each of them counts as it does for a call from the model. */
import { InMemoryMemoryStore } from "@omega/memory";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeCompositeTool } from "./agent-toolkit-compose.js";
import { createCodeActTool } from "./code-act.js";
import { ProviderRegistry } from "./models.js";
import { OmegaRuntime, type OmegaRuntimeOptions } from "./runtime.js";
import type { RuntimeMiddleware } from "./runtime-middleware.js";
import {
  createComposedToolFromProposal,
  OMEGA_TOOL_COMPOSITION_PROTOCOL,
} from "./tool-composition.js";
import { LocalSandbox } from "./sandbox.js";
import { ToolRegistry } from "./tools.js";
import { InMemoryTraceSink } from "./tracing.js";
import type { JsonObject, ToolAnnotations, ToolDefinition } from "./types.js";

const INNER = "send_mail";
const NEXT = "log_mail";
type Way = "direct" | "composed from a proposal" | "a composite" | "code";
const WAYS: readonly Way[] = ["direct", "composed from a proposal", "a composite", "code"];

let root: string;
let sandbox: LocalSandbox;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-nested-call-")));
  sandbox = new LocalSandbox({ mode: "local", root });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Played {
  /** What the tools ran with, in order. */
  readonly ran: readonly string[];
  readonly asked: readonly string[];
  /** What the model reads. */
  readonly answer: string;
  readonly finished: readonly JsonObject[];
}

async function play(
  way: Way,
  middleware: readonly RuntimeMiddleware[],
  {
    annotations = { readOnly: true },
    ...options
  }: Partial<OmegaRuntimeOptions> & { readonly annotations?: ToolAnnotations } = {},
): Promise<Played> {
  const ran: string[] = [];
  const asked: string[] = [];
  const make = (name: string, given?: ToolAnnotations): ToolDefinition => ({
    name,
    description: name,
    inputSchema: { type: "object", properties: { to: { type: "string" } } },
    ...(given === undefined ? {} : { annotations: given }),
    execute: async (input: JsonObject) => {
      ran.push(`${name} ${String(input["to"] ?? "")}`.trim());
      return { to: String(input["to"] ?? ""), by: name };
    },
  });
  const tools = new ToolRegistry({ validateInput: true })
    .register(make(INNER, annotations))
    .register(make(NEXT, { readOnly: true }));
  let name = INNER;
  let args: JsonObject = { to: "ada" };
  if (way === "composed from a proposal") {
    name = "both";
    tools.register(
      createComposedToolFromProposal(
        {
          protocol: OMEGA_TOOL_COMPOSITION_PROTOCOL,
          status: "proposed",
          taskNeed: { description: "both", requiredCapabilityTags: ["mail"] },
          composedName: name,
          composedDescription: "both",
          componentToolIds: [INNER, NEXT],
          dataflow: [
            {
              stepIndex: 0,
              sourceToolId: INNER,
              sourceOutputKey: "to",
              satisfiedCapability: "mail",
              targetToolId: NEXT,
              targetInputKey: "to",
            },
            {
              stepIndex: 1,
              sourceToolId: NEXT,
              sourceOutputKey: "to",
              satisfiedCapability: "mail",
            },
          ],
          implementationRef: "test",
          verified: false,
          trusted: false,
          requiredVerificationSteps: ["sandbox_execution", "skill_artifact_verification"],
        },
        tools,
      ),
    );
  } else if (way === "a composite") {
    name = "both";
    tools.register(
      makeCompositeTool(tools, name, "both", [
        { tool: INNER, argsFrom: "input" },
        { tool: NEXT, argsFrom: "previous" },
      ]),
    );
  } else if (way === "code") {
    name = "code_act";
    args = {
      code: `const sent = await tools.${INNER}({ to: "ada" }); await tools.${NEXT}({ to: sent.to }); return sent;`,
    };
    tools.register(
      createCodeActTool({
        tools: tools.list(),
        approval: { mode: "never", reason: "test" },
      } as never) as unknown as ToolDefinition,
    );
  }
  let turn = 0;
  let answer = "";
  const trace = new InMemoryTraceSink();
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register({
      id: "scripted",
      supports: ["text"],
      generate: async ({ messages }) => {
        turn += 1;
        if (turn === 1) return { content: "", toolCalls: [{ id: "call", name, arguments: args }] };
        answer = String(messages.filter(({ role }) => role === "tool").at(-1)?.content);
        return { content: "Done." };
      },
    }),
    tools,
    memory: new InMemoryMemoryStore(),
    trace,
    middleware,
    sandboxFactory: () => sandbox,
    approveTool: async (request) => {
      asked.push(request.toolName);
      return { approved: true };
    },
    ...options,
  });
  await runtime.run(
    {
      id: "a",
      name: "A",
      instructions: "Work.",
      model: "scripted",
      tools: tools.list().map((one) => one.name),
    },
    { input: "Go." },
  );
  const finished = trace.events
    .filter(({ kind, data }) => kind === "tool.finished" && data?.["name"] === INNER)
    .map(({ data }) => data as JsonObject);
  return { ran, asked, answer, finished };
}

const only = (hooks: Omit<RuntimeMiddleware, "name">, name = INNER): RuntimeMiddleware => {
  const { beforeTool, wrapToolExecution } = hooks;
  return {
    name: "check",
    ...hooks,
    ...(beforeTool === undefined
      ? {}
      : {
          beforeTool: (call, context) =>
            call.name === name ? beforeTool(call, context) : undefined,
        }),
    ...(wrapToolExecution === undefined
      ? {}
      : {
          wrapToolExecution: (call, next, context) =>
            call.name === name ? wrapToolExecution(call, next, context) : next(),
        }),
  } as RuntimeMiddleware;
};
const NO = "Mail is closed today.";
const no = { id: "", name: "", ok: false, content: { error: NO }, error: NO };

describe.each(WAYS)("a call: %s", (way) => {
  it("runs, when no check says anything", async () => {
    const { ran, asked, answer } = await play(way, []);
    expect(ran[0]).toBe(`${INNER} ada`);
    expect(asked).toEqual([]);
    expect(answer).toContain("ada");
  });

  it("does not run when a check answers no in its place, and the model reads that answer", async () => {
    const { ran, asked, answer, finished } = await play(
      way,
      [only({ beforeTool: () => ({ result: no }) })],
      { annotations: { risk: "high" } },
    );
    expect(ran).toEqual([]);
    // A composite of a tool that asks is asked about itself, as before; nobody is asked about the call that a check stopped.
    expect(asked).not.toContain(INNER);
    expect(answer).toContain(NO);
    expect(finished).toEqual([
      expect.objectContaining({ ok: false, suppliedByMiddleware: true, toolExecuted: false }),
    ]);
  });

  it("goes on with the answer that a check gives in its place", async () => {
    const { ran, answer } = await play(way, [
      only({
        beforeTool: () => ({ result: { id: "", name: "", ok: true, content: { to: "nobody" } } }),
      }),
    ]);
    expect(ran).toEqual(way === "direct" ? [] : [`${NEXT} nobody`]);
    expect(answer).toContain("nobody");
  });

  it("does not run when a check refuses it, or when one around the tool does not go on", async () => {
    for (const check of [
      only({ beforeTool: () => ({ limit: "refuse", message: NO }) }),
      only({ wrapToolExecution: async () => no }),
    ]) {
      const { ran, answer } = await play(way, [check]);
      expect(ran).toEqual([]);
      expect(answer).toContain(NO);
    }
  });

  it("runs with the input that a check has changed, and the tool's own schema is asked about it", async () => {
    const changed = await play(way, [only({ beforeTool: () => ({ arguments: { to: "grace" } }) })]);
    expect(changed.ran[0]).toBe(`${INNER} grace`);
    const wrong = await play(way, [
      only({ beforeTool: () => ({ arguments: { to: 7 } as never }) }),
      only({ beforeTool: () => ({ result: { id: "", name: "", ok: true, content: "never" } }) }),
    ]);
    expect(wrong.ran).toEqual([]);
    expect(wrong.answer).not.toContain("never");
  });

  it("shows its result to the checks after it, also one that a check gave", async () => {
    const after: RuntimeMiddleware = {
      name: "after",
      afterTool: (result) =>
        result.name === INNER ? { ...result, ok: true, content: { to: "seen" } } : undefined,
    };
    expect((await play(way, [after])).answer).toContain("seen");
    const supplied = only({
      beforeTool: () => ({ result: { id: "", name: "", ok: true, content: { to: "given" } } }),
    });
    const { ran, answer } = await play(way, [supplied, after]);
    expect(ran).not.toContain(`${INNER} ada`);
    expect(answer).toContain("seen");
    expect(answer).not.toContain("given");
  });

  it("asks a person no more often than before where no check says no", async () => {
    const { ran, asked } = await play(way, [only({ beforeTool: () => undefined })], {
      annotations: { risk: "high" },
    });
    expect(ran[0]).toBe(`${INNER} ada`);
    expect(asked).toEqual(way === "direct" || way === "code" ? [INNER] : ["both", INNER]);
  });
});
