/**
 * How many helpers of one team ask their model at the same time, through the real full-screen chat and the real line chat.
 * Both always have a counter of money, and a counter alone is no limit: with it 200 parts went four at a time.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  ModelProviderHttpError,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../../chat-command.js";
import { withLocalServerPatience } from "../../connect/local-server-patience.js";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

/** A model with a price, so that a limit of money can hold it. */
const MODEL = "gpt-4.1-mini";
const ASK = "Look at each of these files with a helper of its own";

/** The chat calls the tool once; each helper takes 300 ms, and the most of them at once is counted. */
class Counting implements ModelProvider {
  readonly id = MODEL;
  readonly supports = ["text"] as const;
  helpers = 0;
  most = 0;
  atWork = 0;
  private asked = 0;
  refused = 0;
  /** It asks for a plan with 200 agents before it asks for the helpers. */
  plansFirst = false;
  constructor(
    private readonly call: (nth: number) => JsonObject,
    /** It refuses a helper that comes when so many are at work. */
    private readonly takes = Number.POSITIVE_INFINITY,
  ) {}
  async generate(request: ModelRequest): Promise<ModelResponse> {
    const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };
    if (request.agent.id === "chat-society-member") {
      if (this.atWork >= this.takes) {
        this.refused += 1;
        throw new ModelProviderHttpError("Rate limit reached: too many requests", 429);
      }
      this.helpers += 1;
      this.atWork += 1;
      this.most = Math.max(this.most, this.atWork);
      await new Promise((resolve) => setTimeout(resolve, 300));
      this.atWork -= 1;
      return { content: "Looked at it. All is well.", usage };
    }
    const asked = request.messages
      .map((one) => JSON.stringify(one.content).includes(ASK))
      .lastIndexOf(true);
    if (request.agent.id !== "omega-chat" || asked < 0)
      return { content: "VERDICT: CORRECT", usage };
    const results = request.messages.slice(asked).filter((one) => one.role === "tool");
    if (
      this.plansFirst &&
      results.length < 2 &&
      !JSON.stringify(results).includes("mergedArtifact")
    ) {
      const back = JSON.stringify(results.at(-1)?.content ?? "");
      if (results.length === 0 || !back.includes("Nothing was started"))
        return results.length === 0
          ? {
              content: "",
              toolCalls: [
                {
                  id: "plan-1",
                  name: "run_task_tree",
                  arguments: { task: "Look at the files", route: "elastic", maxMembers: 200 },
                },
              ],
              usage,
            }
          : { content: "The plan ran.", usage };
    } else if (results.length > 0) return { content: "The helpers are done.", usage };
    this.asked += 1;
    return {
      content: "",
      toolCalls: [
        { id: `team-${this.asked}`, name: "delegate_to_society", arguments: this.call(this.asked) },
      ],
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
}

/** The person asked for as many as there are files. */
const files = (count: number): JsonObject => ({
  task: "Look at the files",
  atOnce: count,
  children: Array.from({ length: count }, (_, i) => ({
    id: `file-${i}`,
    goal: `Look at src/file-${i}.ts`,
    role: "explore",
    independent: true,
    scope: [`src/file-${i}.ts`],
    successCriterion: "answered",
  })),
});

const folders: string[] = [];
const controllers: ChatTuiController[] = [];
afterEach(async () => {
  for (const controller of controllers.splice(0))
    await (controller.shutdown?.() ?? controller.stop());
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});
const folder = (): string => {
  const made = mkdtempSync(path.join(tmpdir(), "omega-many-at-once-"));
  folders.push(made);
  return made;
};

/** A full-screen chat; `say` sends a message and waits until its answer is there. */
async function screen(
  provider: ModelProvider,
  args: readonly string[] = [],
  answer: "once" | "deny" = "once",
) {
  const [workspace, home] = [folder(), folder()];
  vi.stubEnv("OMEGA_HOME", home);
  vi.stubEnv("OMEGA_BRAIN_DIR", path.join(home, "brain"));
  recordDirectoryTrustDecision({
    workspaceRoot: workspace,
    decision: "trusted",
    sessionId: "fixture-trusted",
    env: process.env,
  });
  let settled = 0;
  const said: string[] = [];
  const asked: string[] = [];
  const beside: string[] = [];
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
    },
    onApproval: (request) => {
      asked.push(request.command);
      void controller.resolveApproval(request.id, answer);
    },
    onModelOptions: () => {},
    onSocietyTree: () => {},
    onTeamWatch: (event) => {
      if (
        (event.kind === "forming" || event.kind === "tasks") &&
        event.beside !== undefined &&
        !beside.includes(event.beside)
      )
        beside.push(event.beside);
    },
    onExit: () => {},
  };
  await controller.start(handlers);
  const say = async (text: string): Promise<void> => {
    const before = settled;
    controller.submit(text);
    await vi.waitFor(() => expect(settled).toBeGreaterThan(before), { timeout: 60_000 });
  };
  return { controller, said, asked, beside, say };
}

/** A swarm whose agents only read goes on beside the chat when the answer is there. */
const allCame = async (provider: Counting, many: number): Promise<void> => {
  await vi.waitFor(() => expect(provider.helpers).toBe(many), { timeout: 60_000 });
};

describe("helpers at the same time in the full-screen chat", () => {
  it("lets every one of 20 parts work at once, and few under a limit of money", async () => {
    const free = new Counting(() => files(20));
    await (await screen(free)).say(ASK);
    await allCame(free, 20);
    // One asks first, the others when its answer is there (team-first-call.ts).
    expect(free.most).toBe(19);

    const limited = new Counting(() => files(20));
    await (await screen(limited, ["--max-budget-usd", "50"])).say(ASK);
    await allCame(limited, 20);
    expect(limited.helpers).toBe(20);
    expect(limited.most).toBe(4);
  }, 120_000);

  it("hands a plan for 200 agents back without a question, and the helpers come", async () => {
    const provider = new Counting(() => files(12));
    provider.plansFirst = true;
    const chat = await screen(provider);
    await chat.say(`${ASK}. use 200 agents`);
    await allCame(provider, 12);
    expect(provider.helpers).toBe(12);
    expect(chat.asked.filter((question) => /plan|task tree/iu.test(question))).toEqual([]);
  }, 120_000);

  it("asks a model on this computer for four answers at a time", async () => {
    const provider = new Counting(() => {
      const { atOnce: _notAsked, ...call } = files(12);
      return call;
    });
    const local = withLocalServerPatience(provider, {
      model: MODEL,
      baseUrl: "http://127.0.0.1:11434/v1",
    });
    await (await screen(local)).say(ASK);
    await allCame(provider, 12);
    expect(provider.most).toBe(4);
  }, 120_000);

  it("starts no plan that nobody said yes to, however often the model asks for one", async () => {
    // Typed in a hurry. Who writes "use 200 agents" has asked for agents, and gets a plan without a card, as before.
    const wish = `${ASK}. use 200s of aghent`;
    const calls: JsonObject[] = [
      { task: "Look at the files", route: "elastic", maxMembers: 200 },
      // Not the words of the person, and no number: only their message says that many are wanted.
      { task: "Inspect the sources" },
      { task: "Look at the files", route: "elastic", maxMembers: 300 },
    ];
    const run = async (from: number) => {
      const results: string[] = [];
      const others: string[] = [];
      const provider: ModelProvider = {
        id: MODEL,
        supports: ["text"],
        async generate(request: ModelRequest): Promise<ModelResponse> {
          const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110 };
          if (request.agent.id !== "omega-chat") {
            others.push(String(request.agent.id));
            return { content: "VERDICT: CORRECT", usage };
          }
          const begin = request.messages
            .map((one) => JSON.stringify(one.content).includes(ASK))
            .lastIndexOf(true);
          const heard = request.messages.slice(begin).filter((one) => one.role === "tool");
          results.splice(0, results.length, ...heard.map((one) => JSON.stringify(one.content)));
          const call = begin < 0 ? undefined : calls.slice(from)[heard.length];
          return call === undefined
            ? { content: "I stop here.", usage }
            : {
                content: "",
                toolCalls: [{ id: `plan-${heard.length}`, name: "run_task_tree", arguments: call }],
                usage,
              };
        },
        async *stream(request): AsyncIterable<ModelStreamEvent> {
          const response = await this.generate(request);
          for (const toolCall of response.toolCalls ?? [])
            yield { kind: "model.stream.tool_call", toolCall };
          if (response.content !== "")
            yield { kind: "model.stream.delta", content: String(response.content) };
          yield { kind: "model.stream.completed", response };
        },
      };
      const chat = await screen(provider, [], "deny");
      await chat.say(wish);
      return {
        results,
        asked: chat.asked,
        planned: others.filter((id) =>
          /plan|elastic|society|background|researcher|coder/u.test(id),
        ),
      };
    };
    const all = await run(0);
    // The first is handed back unasked. Whatever is not handed back is asked about, and here the answer is no.
    expect(all.results[0]).toContain("Nothing was started");
    expect(all.planned).toEqual([]);
    expect(all.asked.length).toBe(
      all.results.filter((one) => !one.includes("Nothing was started")).length,
    );
    expect(all.asked.length).toBeGreaterThan(0);
    const plain = await run(1);
    expect(plain.results[0]).toContain("Nothing was started");
    expect(plain.planned).toEqual([]);
  }, 120_000);

  it("goes on more slowly when the provider refuses, and every part is done", async () => {
    const provider = new Counting(() => files(40), 10);
    await (await screen(provider)).say(ASK);
    await allCame(provider, 40);
    expect(provider.most).toBe(10);
    // 40 begin, 10 are taken: without the pace the other 30 came back again and again.
    expect(provider.refused).toBeLessThan(60);
  }, 120_000);

  it("ends all of them with one stop, those at work and those in line", async () => {
    const provider = new Counting(() => files(60), 5);
    const chat = await screen(provider, ["--max-budget-usd", "50"]);
    chat.controller.submit(ASK);
    await vi.waitFor(() => expect(provider.helpers).toBeGreaterThan(5), { timeout: 30_000 });
    if (chat.beside[0] !== undefined) chat.controller.cancelBackgroundTask?.(chat.beside[0], true);
    else await chat.controller.interrupt();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const then = provider.helpers + provider.refused;
    expect(then).toBeLessThan(60);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(provider.helpers + provider.refused).toBe(then);
  }, 120_000);

  it("keeps few at work once a limit was set in the open chat", async () => {
    const provider = new Counting(() => files(12));
    const chat = await screen(provider);
    await chat.say(ASK);
    await allCame(provider, 12);
    expect(provider.most).toBe(11);
    // Swarms work side by side, under a limit too: only those of the second one are counted.
    await vi.waitFor(() => expect(provider.atWork).toBe(0), { timeout: 20_000 });
    provider.most = 0;
    chat.controller.raiseLimit!(50);
    await vi.waitFor(() => expect(chat.said.join("\n")).toContain("up to $50.00"), {
      timeout: 20_000,
    });
    await chat.say(`${ASK}, once more`);
    await allCame(provider, 24);
    expect(provider.helpers).toBe(24);
    expect(provider.most).toBe(4);
  }, 120_000);
});

describe("helpers at the same time in the line chat", () => {
  const line = async (provider: ModelProvider, args: readonly string[] = []): Promise<number> => {
    const [workspace, home] = [folder(), folder()];
    return chatCommand(
      ["--dangerously-allow-all-tools", "--model", MODEL, "--session", "many", ...args, ASK],
      {
        stdout: { write: () => true },
        isTty: false,
        color: false,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: home,
          OMEGA_HOME: path.join(home, ".omega"),
          OMEGA_BRAIN_DIR: path.join(home, "brain"),
          OMEGA_NO_UPDATE_CHECK: "1",
        },
        workspace,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        provider,
      },
    );
  };
  it("lets every one of 20 parts work at once, and few under a limit of money", async () => {
    const free = new Counting(() => files(20));
    expect(await line(free)).toBe(0);
    expect([free.helpers, free.most]).toEqual([20, 19]);
    const limited = new Counting(() => files(20));
    expect(await line(limited, ["--max-budget-usd", "50"])).toBe(0);
    expect([limited.helpers, limited.most]).toEqual([20, 4]);
    const busy = new Counting(() => files(40), 10);
    expect(await line(busy)).toBe(0);
    expect([busy.helpers, busy.most]).toEqual([40, 10]);
    expect(busy.refused).toBeLessThan(60);
  }, 120_000);
});
