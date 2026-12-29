/**
 * A plan that is handed back because many agents may be wanted, through the real full-screen chat: once for a message, never
 * after a yes, and never when the way with many agents is closed. And a team that starts nobody is asked about by nobody.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { afterEach, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

/** The rules of the company. Their file counts only when it belongs to the administrator of the computer. */
const company = vi.hoisted(() => ({ tools: undefined as Record<string, string[]> | undefined }));
vi.mock("../managed-settings.js", async (original) => {
  const own = await original<typeof import("../managed-settings.js")>();
  return {
    ...own,
    managedSettingsStamp: (...env: Parameters<typeof own.managedSettingsStamp>) =>
      `${own.managedSettingsStamp(...env)} ${JSON.stringify(company.tools)}`,
    loadManagedSettings: (...env: Parameters<typeof own.loadManagedSettings>) => {
      const loaded = own.loadManagedSettings(...env);
      return company.tools === undefined
        ? loaded
        : { ...loaded, active: true, settings: { ...loaded.settings, tools: company.tools } };
    },
  };
});

const MODEL = "gpt-4.1-mini";
const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };

type Call = { readonly name: string; readonly arguments: JsonObject; readonly id?: string };

/** The model of the chat makes these calls for each message, one after the other, and then says a word. */
class Scripted implements ModelProvider {
  readonly id = MODEL;
  readonly supports = ["text"] as const;
  /** What the model heard back, message by message. */
  readonly heard: string[][] = [];
  /** Everybody else who asked: the planner of a plan, and agents. */
  readonly others: string[] = [];
  constructor(private readonly messages: ReadonlyMap<string, readonly Call[]>) {}
  async generate(request: ModelRequest): Promise<ModelResponse> {
    if (request.agent.id !== "omega-chat") {
      this.others.push(String(request.agent.id));
      return { content: "VERDICT: CORRECT", usage };
    }
    const texts = [...this.messages.keys()];
    const places = texts.map((text) =>
      request.messages
        .map((one) => one.role === "user" && JSON.stringify(one.content).includes(text))
        .lastIndexOf(true),
    );
    const nth = places.indexOf(Math.max(...places));
    if (places[nth]! < 0) return { content: "Hello.", usage };
    const results = request.messages.slice(places[nth]).filter((one) => one.role === "tool");
    this.heard[nth] = results.map((one) => JSON.stringify(one.content));
    const call = this.messages.get(texts[nth]!)![results.length];
    return call === undefined
      ? { content: `That was message ${nth + 1}.`, usage }
      : {
          content: "",
          toolCalls: [{ id: `call-${nth}-${results.length}`, ...call }],
          usage,
        };
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const response = await this.generate(request);
    for (const toolCall of response.toolCalls ?? [])
      yield { kind: "model.stream.tool_call", toolCall };
    if (response.content !== "")
      yield { kind: "model.stream.delta", content: String(response.content) };
    yield { kind: "model.stream.completed", response };
  }
  /** Whether a plan was made: its planner asked the model. */
  planned = (): number => this.others.filter((id) => /plan/u.test(id)).length;
}

const plan = (task: string, more: JsonObject = {}, id?: string): Call => ({
  name: "run_task_tree",
  arguments: { task, ...more },
  ...(id === undefined ? {} : { id }),
});

const folders: string[] = [];
const controllers: ChatTuiController[] = [];
afterEach(async () => {
  for (const controller of controllers.splice(0))
    await (controller.shutdown?.() ?? controller.stop());
  vi.unstubAllEnvs();
  company.tools = undefined;
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});
const folder = (): string => {
  const made = mkdtempSync(path.join(tmpdir(), "omega-plans-again-"));
  folders.push(made);
  return made;
};

/** A trusted folder, and every card gets a yes. */
async function played(
  script: Readonly<Record<string, readonly Call[]>>,
  { tools, args = [] }: { tools?: Record<string, string[]>; args?: readonly string[] } = {},
) {
  company.tools = tools;
  const [workspace, home] = [folder(), folder()];
  vi.stubEnv("OMEGA_HOME", home);
  vi.stubEnv("OMEGA_BRAIN_DIR", path.join(home, "brain"));
  recordDirectoryTrustDecision({
    workspaceRoot: workspace,
    decision: "trusted",
    sessionId: "fixture-trusted",
    env: process.env,
  });
  const provider = new Scripted(new Map(Object.entries(script)));
  let settled = 0;
  const said: string[] = [];
  const asked: string[] = [];
  const receipts: unknown[] = [];
  const controller = createLiveTuiController({
    io: { provider, memory: new InMemoryMemoryStore(), workspace },
    args: ["--model", MODEL, "--no-society-auto", "--no-learning", ...args],
    workspaceRoot: workspace,
  });
  controllers.push(controller);
  const handlers: TuiEventHandlers = {
    onMessage: (message) => said.push(message.text),
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: (status: Partial<TuiStatus>) => {
      if (status.settledTurn === true) settled += 1;
      if (status.workflowReceipt !== undefined) receipts.push(status.workflowReceipt);
    },
    onApproval: (request) => {
      asked.push(request.command);
      void controller.resolveApproval(request.id, "once");
    },
    onModelOptions: () => {},
    onSocietyTree: () => {},
    onExit: () => {},
  };
  await controller.start(handlers);
  for (const text of Object.keys(script)) {
    const before = settled;
    controller.submit(text);
    await vi.waitFor(() => expect(settled).toBeGreaterThan(before), { timeout: 60_000 });
  }
  return { provider, asked, said };
}

const WISH = "use 200s of aghent to create fast";
const HANDED_BACK = /Nothing was started, and nothing went wrong/u;

it("runs the plan when the model asks for it again after the choice, and says of no plan that it already ran", async () => {
  const { provider, asked } = await played({
    [WISH]: [
      plan("Create it", { maxMembers: 200 }),
      plan("Create it step by step"),
      plan("And once more"),
    ],
  });
  const [heard] = provider.heard;
  expect(heard![0]).toMatch(HANDED_BACK);
  expect(heard![0]).toContain("delegate_to_society");
  expect(heard![0]).toContain("call `run_task_tree` again");
  expect(heard![1]).not.toMatch(HANDED_BACK);
  expect(provider.planned()).toBe(1);
  // Nobody was asked about the first one, and the third one is a second plan for the same message: it is left out as before.
  expect(asked).toHaveLength(1);
  expect(heard).toHaveLength(2);
}, 120_000);

it("lets the plan run at once when the agents in the message are people or figures", async () => {
  for (const text of [
    "There are 25 agents in agents.csv. Add a phone column, write the import and test it",
    "We have 200 workers in our plant, make the shift table",
    "build a job queue with 16 workers and tests",
  ]) {
    const { provider, asked } = await played({ [text]: [plan("Do the parts and test them")] });
    expect(provider.heard[0]![0], text).not.toMatch(HANDED_BACK);
    expect([provider.planned(), asked.length], text).toEqual([1, 1]);
  }
}, 120_000);

it("runs later plans too when the provider gives every call the same id", async () => {
  const { provider } = await played({
    [WISH]: [plan("Create it", { maxMembers: 200 }, "ollama_call_0")],
    "now work through the parts and test them": [plan("Work and test", {}, "ollama_call_0")],
    "now the docs please": [plan("Write the docs", {}, "ollama_call_0")],
  });
  expect(provider.heard[0]![0]).toMatch(HANDED_BACK);
  expect(provider.heard[1]![0]).not.toMatch(HANDED_BACK);
  expect(provider.heard[2]![0]).not.toMatch(HANDED_BACK);
  expect(provider.planned()).toBe(2);
}, 120_000);

it("asks and then runs the plan where the company closes the team, or wants to be asked about every plan", async () => {
  const closed = { deny: ["delegate_to_society"] };
  for (const tools of [closed, { ask: ["run_task_tree"] }]) {
    const { provider, asked } = await played(
      { [WISH]: [plan("Create it", { maxMembers: 200 })] },
      { tools },
    );
    expect(provider.heard[0]![0], JSON.stringify(tools)).not.toMatch(HANDED_BACK);
    expect([provider.planned(), asked.length], JSON.stringify(tools)).toEqual([1, 1]);
  }
  // With full access no gate stands before the tool, and the rule of the company still holds.
  const { provider } = await played(
    { [WISH]: [plan("Create it", { maxMembers: 200 })] },
    { tools: closed, args: ["--yolo"] },
  );
  expect(provider.heard[0]![0]).not.toMatch(HANDED_BACK);
  expect(provider.planned()).toBe(1);
}, 120_000);

it("asks nobody about a team of one, or with files that no agent can write, because nobody would start", async () => {
  const team = (children: JsonObject[]): Call => ({
    name: "delegate_to_society",
    arguments: { task: "Look at the game and say what is wrong with it", children },
  });
  const { provider, asked } = await played({
    "let an agent look at main.js": [team([{ goal: "Look at main.js and list its faults" }])],
  });
  expect(asked).toEqual([]);
  expect(provider.heard[0]![0]).toContain("start_background_task");
  expect(provider.others.filter((id) => id.includes("society"))).toEqual([]);
}, 120_000);
