import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatTurnSettle } from "./live-activity.js";
import { createLiveActivityTracker } from "./live-activity-tracker.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiMessage, TuiStatus } from "./types.js";

const CHECKERS = ["harness-skeptic", "omega-executed-spec-verifier", "chat-model-skeptic-verifier"];

/** Reads the same file in every round, whatever it is told, and says `last` when it has no tools any more. */
function circling(last: string): ModelProvider {
  let calls = 0;
  const answer = (request: ModelRequest): ModelResponse => {
    if (CHECKERS.includes(request.agent.id)) return { content: "VERDICT: CORRECT\n{}" };
    if (request.toolChoice === "none") return { content: last };
    calls += 1;
    if (calls > 90) return { content: "ran away" };
    const call = { id: `read-${calls}`, name: "file_read", arguments: { path: "f0.txt" } };
    return { content: "I am still looking.", toolCalls: [call] };
  };
  return {
    id: "fixture",
    supports: ["text"],
    generate: async (request) => answer(request),
    async *stream(request): AsyncIterable<ModelStreamEvent> {
      const response = answer(request);
      if (response.content.length > 0) {
        yield { kind: "model.stream.delta", content: response.content };
      }
      for (const toolCall of response.toolCalls ?? []) {
        yield { kind: "model.stream.tool_call", toolCall };
      }
      yield { kind: "model.stream.completed", response };
    },
  };
}

describe("a message stopped for going in circles, in the full-screen chat", () => {
  let workspace: string;
  let controller: ChatTuiController | undefined;

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-run-stopped-"));
    writeFileSync(path.join(workspace, "f0.txt"), "line 0\n");
    vi.stubEnv("HOME", workspace);
    vi.stubEnv("OMEGA_HOME", path.join(workspace, ".omega-home"));
    // The guard of this screen ends most circles sooner. This is the stop below it.
    vi.stubEnv("OMEGA_TOOL_REPETITION_GUARD", "off");
  });
  afterEach(async () => {
    await controller?.shutdown?.();
    controller = undefined;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });

  it.each(["", "The file says line 0. What to do with it is missing."])(
    "says that it is not finished, why, and what to do (last answer: %j)",
    async (last) => {
      const messages: TuiMessage[] = [];
      let settled = 0;
      // The status line below the transcript is made from the same events, as in the App.
      const activity = createLiveActivityTracker();
      const statusLines: string[] = [];
      const handlers: TuiEventHandlers = {
        onMessage: (message) => {
          messages.push(message);
          activity.message(message.role, message.text, Date.now());
        },
        onStreamDelta: (text) => activity.delta(text, Date.now()),
        onStreamEnd: () => {},
        onTool: (tool) => activity.tool(tool, Date.now()),
        onThinking: (thinking) => activity.thinking(thinking.text, Date.now()),
        onStatus: (status: Partial<TuiStatus>) => {
          const ended = activity.status(status, Date.now());
          if (ended !== undefined) statusLines.push(formatTurnSettle(ended));
          if (status.settledTurn === true) settled += 1;
        },
        onApproval: () => {},
        onModelOptions: () => {},
        onSocietyTree: () => {},
        onExit: () => {},
      };
      controller = createLiveTuiController({
        io: {
          provider: circling(last),
          memory: new InMemoryMemoryStore(),
          sessionStore: new InMemoryDurableRunStore(),
          workspace,
        },
        args: ["--model", "fixture", "--brain-dir", path.join(workspace, "brain")],
        workspaceRoot: workspace,
      });
      let terminal = "";
      vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
        terminal += chunk.toString();
        return true;
      });
      await controller.start(handlers);
      controller.submit("read f0.txt");
      await vi.waitFor(() => expect(settled).toBe(1), { timeout: 40_000 });
      const shown = messages
        .filter((message) => message.role === "system")
        .map((message) => message.text);
      // One row, the same with an answer and without; the screen puts the cross in front of the first (run-status.ts).
      const lines = shown.filter((text) => text.includes("Not finished: "));
      expect(lines).toHaveLength(1);
      expect(lines[0]!.split("\n")[0]!.replace(/^✗ /u, "")).toMatch(
        /^Not finished: the same step came 3\d times, reading 1 file\.$/u,
      );
      expect(shown.join("\n")).not.toContain("did not accept the draft answer");
      await vi.waitFor(() => expect(terminal).toContain("Omega — "));
      if (last.length > 0) {
        // It ended with an answer, and the line stands below it.
        expect(messages.some(({ role, text }) => role === "assistant" && text === last)).toBe(true);
        expect(statusLines.at(-1)).toMatch(/^✓ /u);
        return;
      }
      expect(statusLines.at(-1)).toMatch(
        /^✗ failed after \S+ — the same step came 3\d times, reading 1 file/u,
      );
      expect(terminal).toContain("Omega — turn failed: the last steps brought nothing new");
      expect(terminal).not.toMatch(/Omega — (?:finished|done)/u);
    },
    60_000,
  );
});
