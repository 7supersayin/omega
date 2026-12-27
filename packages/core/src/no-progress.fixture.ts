/** A run whose model makes one call again and again, with the limits of Omega's own agents. */
import {
  defineTool,
  OmegaRuntime,
  ProviderRegistry,
  RuntimeContextManager,
  ToolRegistry,
  type AgentSpec,
  type ContentPart,
  type JsonValue,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type TraceSink,
} from "./index.js";

export const watcher: AgentSpec = {
  id: "watcher",
  name: "Watcher",
  instructions: "Do what is asked.",
  model: "script",
  tools: ["look"],
  sandbox: { mode: "none" },
};

export interface ScriptedModel extends ModelProvider {
  readonly requests: ModelRequest[];
}

/** Calls `look` with the same arguments `calls` times, with `say` beside each call, and then answers. */
export function keepsLooking(calls = 1000, say = ""): ScriptedModel {
  const requests: ModelRequest[] = [];
  return {
    id: "script",
    supports: ["text", "image"],
    toolResultMedia: ["image"],
    requests,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      requests.push(structuredClone({ ...request, signal: undefined }));
      const usage = { inputTokens: 3, outputTokens: 2 };
      if (requests.length > calls || request.toolChoice === "none")
        return { content: `Looked ${Math.min(calls, requests.length - 1)} times.`, usage };
      const id = `call_${requests.length}`;
      return {
        content: say,
        usage,
        toolCalls: [{ id, name: "look", arguments: { at: "door" } }],
      };
    },
  };
}

/**
 * The runtime for {@link watcher}; `look` says what call n sees. With `unsure`, the manager recalls nothing and ends a
 * run it has little confidence in, after the first call.
 */
export function watching(
  model: ModelProvider,
  look: (call: number, show: (parts: ContentPart[]) => void) => JsonValue,
  options: {
    readonly tool?: object;
    readonly maxTurns?: number;
    readonly unsure?: boolean;
    readonly trace?: TraceSink;
  } = {},
) {
  let calls = 0;
  const tool = defineTool({
    name: "look",
    description: "Look at something.",
    inputSchema: { type: "object", properties: { at: { type: "string" } } },
    async execute(_input, context) {
      calls += 1;
      return look(calls, (parts) => context.emitMedia?.(parts));
    },
    ...options.tool,
  });
  const contextManager = new RuntimeContextManager({
    thresholds: {
      compactAtTokenFraction: 0.99,
      consolidateAtEpisodicPressure: 1_000_000,
      stuckRepeatCount: 4,
      stallTurns: 6,
      maxFreshStarts: 3,
      ...(options.unsure === true ? { lowConfidence: 0.3 } : {}),
    },
    ...(options.unsure === true ? { recall: () => [] } : {}),
    windowMax: 100_000_000, // no compaction: a picture without a size counts as a large one
  });
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(model),
    tools: new ToolRegistry().register(tool),
    maxTurns: options.maxTurns ?? 100,
    contextManager,
    ...(options.trace !== undefined ? { trace: options.trace } : {}),
  });
  return { runtime, contextManager, looked: () => calls };
}
