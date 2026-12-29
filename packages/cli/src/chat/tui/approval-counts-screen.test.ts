import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type ToolCall,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTelemetryClient, resetTelemetryClientForTests } from "../../telemetry/client.js";
import { saveApprovalRule } from "../approval-rules.js";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController } from "./types.js";

type Step = Pick<ToolCall, "name" | "arguments">;

/** Asks for one call after the other, then ends the turn. */
class Caller implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  #next = 0;
  constructor(private readonly steps: readonly Step[]) {}
  async generate(_request: ModelRequest): Promise<ModelResponse> {
    const step = this.steps[this.#next++];
    return step === undefined
      ? { content: "done." }
      : { content: "", toolCalls: [{ id: `call-${this.#next}`, ...step }] };
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const response = await this.generate(request);
    for (const toolCall of response.toolCalls ?? [])
      yield { kind: "model.stream.tool_call", toolCall };
    yield { kind: "model.stream.completed", response };
  }
}

describe("the counts of a turn in the full screen", () => {
  let root: string;
  let workspace: string;
  let live: ChatTuiController | undefined;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-approval-screen-")));
    workspace = path.join(root, "work");
    mkdirSync(workspace);
    vi.stubEnv("HOME", root);
    vi.stubEnv("OMEGA_HOME", path.join(root, "home"));
    resetTelemetryClientForTests();
    recordDirectoryTrustDecision({ workspaceRoot: workspace, decision: "trusted", sessionId: "s" });
  });
  afterEach(async () => {
    await (live?.shutdown?.() ?? Promise.resolve(live?.stop()));
    live = undefined;
    resetTelemetryClientForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  /** One turn with these calls; each card gets the next answer. Returns the cards shown and what would be sent. */
  async function turn(steps: readonly Step[], answers: ("once" | "deny")[]) {
    const client = getTelemetryClient();
    vi.spyOn(client, "isEnabled").mockReturnValue(true);
    const sent = vi.spyOn(client, "capture").mockReturnValue(undefined).mock.calls;
    let cards = 0;
    let isSettled = false;
    const controller = createLiveTuiController({
      io: { provider: new Caller(steps), memory: new InMemoryMemoryStore(), workspace },
      args: ["--model", "fixture", "--max-retries", "0", "--no-society-auto", "--no-learning"],
      workspaceRoot: workspace,
    });
    live = controller;
    const nothing = () => {};
    await controller.start({
      onMessage: nothing,
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
      onStatus: (status) => {
        if (status.busy === false && status.settledTurn === true) isSettled = true;
      },
      onApproval: (request) => {
        cards += 1;
        void controller.resolveApproval(request.id, answers.shift() ?? "deny");
      },
      onModelOptions: nothing,
      onSocietyTree: nothing,
      onExit: nothing,
    });
    controller.setWorkflowMode?.("direct");
    controller.submit("please do what is needed here");
    await vi.waitFor(() => expect(isSettled).toBe(true), { timeout: 20_000 });
    const of = (name: string) =>
      sent.filter(([event]) => event === name).map(([, properties]) => properties ?? {});
    const counts = of("tui_turn_completed").map((event) => [
      event.approvals_asked,
      event.approvals_granted,
      event.approvals_denied,
    ]);
    return { cards, decisions: of("tui_tool_approval").map(({ decision }) => decision), counts };
  }

  it("are a person's answers about files", async () => {
    for (const name of ["kept.txt", "gone.txt"]) writeFileSync(path.join(workspace, name), "old");
    const steps: Step[] = [
      { name: "file_write", arguments: { path: "yes.txt", content: "new" } },
      { name: "file_write", arguments: { path: "no.txt", content: "new" } },
      { name: "file_delete", arguments: { path: "gone.txt" } },
      { name: "file_delete", arguments: { path: "kept.txt" } },
    ];
    expect(await turn(steps, ["once", "deny", "once", "deny"])).toEqual({
      cards: 4,
      decisions: ["granted", "denied", "granted", "denied"],
      counts: [[4, 2, 2]],
    });
    const files = readdirSync(workspace).filter((name) => name.endsWith(".txt"));
    expect(files.sort()).toEqual(["kept.txt", "yes.txt"]);
  }, 40_000);

  it("hold no question where an answer saved earlier decided", async () => {
    saveApprovalRule({ workspaceRoot: workspace, pattern: "touch new.txt", sessionId: "s" });
    const step: Step = {
      name: "terminal_exec",
      arguments: { command: "touch", args: ["new.txt"] },
    };
    expect(await turn([step], [])).toEqual({
      cards: 0,
      decisions: ["auto_approved"],
      counts: [[0, 0, 0]],
    });
  }, 40_000);
});
