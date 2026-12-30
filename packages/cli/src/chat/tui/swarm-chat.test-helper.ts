/** A full-screen chat without a screen whose model is a script, and whose agents wait at a gate until the test lets them go. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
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
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { vi } from "vitest";
import type { TeamWatchEvent } from "../../society/member-watch.js";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { type Job, jobsNow } from "./agent-groups.js";
import { createLiveTuiController } from "./live-controller.js";
import { TeamBoards } from "./team-boards.js";
import type {
  ChatTuiController,
  TuiApprovalRequest,
  TuiEventHandlers,
  TuiMessage,
  TuiStatus,
} from "./types.js";

export const swarmCall = (id: string, task: string, goals: readonly string[]): ToolCall => ({
  id,
  name: "delegate_to_society",
  arguments: {
    task,
    children: goals.map((goal, index) => ({
      id: `${id}-part-${index + 1}`,
      goal,
      role: "explore",
      independent: true,
      scope: [`area-${id}-${index + 1}`],
      successCriterion: 'The file listing holds exactly "a.js"',
    })),
  },
});

/** What the chat's own model says next: calls, or words. */
export interface Reply {
  readonly calls?: readonly ToolCall[];
  readonly text?: string;
  /** Words that wait at a gate of this name. */
  readonly gate?: string;
}

export const textOf = ({ messages }: ModelRequest): string =>
  messages
    .map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content)))
    .join("\n");

class ScriptedModel implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  /** As most services: an agent under a limit of money is told how long its answer may be. */
  readonly honorsMaxOutputTokens = true;
  /** The requests of the chat itself. */
  readonly chat: ModelRequest[] = [];
  /** The requests of agents. */
  readonly agents: ModelRequest[] = [];
  readonly open = new Map<string, () => void>();
  private readonly released = new Set<string>();

  constructor(
    private readonly replies: Reply[],
    private readonly member: (request: ModelRequest, goal: string) => MemberReply | undefined,
  ) {}

  release(names: readonly string[]): void {
    for (const name of names) {
      this.released.add(name);
      this.open.get(name)?.();
    }
  }

  add(...replies: Reply[]): void {
    this.replies.push(...replies);
  }

  private async gate(name: string, signal: AbortSignal | undefined): Promise<void> {
    if (this.released.has(name)) return;
    await new Promise<void>((resolve, reject) => {
      const end = (act: () => void) => () => {
        this.open.delete(name);
        act();
      };
      this.open.set(name, end(resolve));
      signal?.addEventListener(
        "abort",
        end(() => reject(signal.reason)),
        { once: true },
      );
    });
  }

  private async response(request: ModelRequest): Promise<ModelResponse> {
    const { id } = request.agent;
    if (id === "chat-society-member") {
      this.agents.push(request);
      const goal = /Assigned society subtask:\n([^\n]+)/u.exec(textOf(request))?.[1] ?? "?";
      const made = this.member(request, goal);
      if (made !== undefined) {
        const { after, ...response } = made;
        if (after !== undefined) await this.gate(after, request.signal);
        return response;
      }
      await this.gate(goal, request.signal);
      return { content: `${goal}: read src/a.js, nothing is wrong there.` };
    }
    if (id !== "omega-chat") return { content: '{"mode":"single","rationale":"one step"}' };
    this.chat.push(request);
    const reply = this.replies.shift() ?? { text: "Nothing more to say." };
    if (reply.gate !== undefined) await this.gate(reply.gate, request.signal);
    return {
      content: reply.text ?? "",
      ...(reply.calls === undefined ? {} : { toolCalls: [...reply.calls] }),
    };
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    // A chat with a limit of money sends nothing more to a model that does not say what it used.
    return { usage: { inputTokens: 100, outputTokens: 10 }, ...(await this.response(request)) };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const response = await this.generate(request);
    for (const toolCall of response.toolCalls ?? [])
      yield { kind: "model.stream.tool_call", toolCall };
    if (response.content.length > 0)
      yield { kind: "model.stream.delta", content: String(response.content) };
    yield { kind: "model.stream.completed", response };
  }
}

/** What an agent answers, once the gate `after` is open. */
export type MemberReply = ModelResponse & { readonly after?: string };

export interface SwarmChat {
  readonly controller: ChatTuiController;
  readonly model: ScriptedModel;
  readonly boards: TeamBoards;
  readonly messages: TuiMessage[];
  readonly status: Partial<TuiStatus>;
  readonly workspace: string;
  /** The cards that are open. */
  readonly cards: TuiApprovalRequest[];
  /** The person answers the card that is open. */
  readonly answer: (decision: "once" | "session" | "deny") => Promise<void>;
  /** Every card there was. */
  readonly asked: TuiApprovalRequest[];
  readonly send: (text: string) => void;
  /** Whether an agent with this part has an open request. */
  readonly atWork: (goal: string) => boolean;
  readonly release: (...goals: readonly string[]) => void;
  readonly jobs: () => readonly Job[];
  readonly answers: () => string;
  readonly until: (holds: () => boolean, ms?: number) => Promise<void>;
  /** `keep`: the folders stay, for a chat that is opened again. */
  readonly close: (how?: { readonly keep: true }) => Promise<void>;
}

export async function openSwarmChat(options: {
  readonly replies: readonly Reply[];
  readonly args?: readonly string[];
  /** The folder of a chat that was closed with `keep`: its last chat is opened again. */
  readonly reopen?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** What an agent answers; undefined: it waits at the gate of its part and then reports. */
  readonly member?: (request: ModelRequest, goal: string) => MemberReply | undefined;
  readonly files?: Readonly<Record<string, string>>;
  /** As `--max-budget-usd 50`, for a model whose price is known. */
  readonly hasMoneyLimit?: true;
  /** What happens to a card; undefined: it stays open, but the one about beginning is answered with yes. */
  readonly onCard?: (card: TuiApprovalRequest) => "once" | "session" | "deny" | undefined;
}): Promise<SwarmChat> {
  const workspace = options.reopen ?? mkdtempSync(path.join(tmpdir(), "omega-swarm-chat-"));
  const home = `${workspace}-home`;
  for (const folder of [home, path.join(workspace, "src")]) mkdirSync(folder, { recursive: true });
  for (const [file, text] of Object.entries({
    "src/a.js": "export const a = 1;\n",
    ...options.files,
  }))
    writeFileSync(path.join(workspace, file), text, "utf8");
  vi.stubEnv("OMEGA_HOME", home);
  vi.stubEnv("OMEGA_BRAIN_DIR", path.join(home, "brain"));
  vi.stubEnv("OMEGA_CHAT_ORGANISM_AUTO", undefined);
  vi.stubEnv("OMEGA_CHAT_TOOL_SURFACE", undefined);
  for (const [name, value] of Object.entries(options.env ?? {})) vi.stubEnv(name, value);
  recordDirectoryTrustDecision({
    workspaceRoot: workspace,
    decision: "trusted",
    sessionId: "fixture-trusted",
    env: process.env,
  });
  const model = new ScriptedModel([...options.replies], options.member ?? (() => undefined));
  let sent = { text: "", at: Date.now() };
  const boards = new TeamBoards(() => sent);
  const messages: TuiMessage[] = [];
  const status: Partial<TuiStatus> = {};
  const cards: TuiApprovalRequest[] = [];
  const asked: TuiApprovalRequest[] = [];
  const deltas: string[] = [];
  let isAnswering = false;
  const controller = createLiveTuiController({
    io: { provider: model, memory: new InMemoryMemoryStore(), workspace },
    args: [
      "--model",
      ...(options.hasMoneyLimit === true ? ["gpt-4o-mini", "--max-budget-usd", "50"] : ["fixture"]),
      "--session",
      "swarm-chat",
      ...(options.args ?? []),
    ],
    workspaceRoot: workspace,
  });
  const handlers: TuiEventHandlers = {
    onMessage: (message) => messages.push(message),
    onStreamDelta: (delta) => deltas.push(delta),
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: (next) => {
      Object.assign(status, next);
      // As the screen does it (use-team-board.ts): the message is over with the busy time.
      if (next.busy === true && !isAnswering) {
        isAnswering = true;
        sent = { text: sent.text, at: Date.now() };
        boards.messageBegan();
      } else if (next.busy === false && isAnswering) {
        isAnswering = false;
        boards.messageEnded("ended", deltas.join(""));
      }
    },
    onModelOptions: () => {},
    onSocietyTree: () => {},
    onSocietyBoardEvent: (event: SocietyBoardEvent) => boards.event(event),
    onTeamWatch: (event: TeamWatchEvent) => boards.watch(event),
    onExit: () => {},
    onApproval: (card) => {
      asked.push(card);
      // The question whether agents may begin is not what these tests are about.
      const answer =
        options.onCard?.(card) ?? (/team of agents/u.test(card.command) ? "once" : undefined);
      if (answer === undefined) cards.push(card);
      else void controller.resolveApproval(card.id, answer);
    },
    onApprovalResolved: (id) => {
      const at = cards.findIndex((card) => card.id === id);
      if (at !== -1) cards.splice(at, 1);
    },
  };
  await controller.start(handlers);
  return {
    controller,
    model,
    boards,
    messages,
    status,
    workspace,
    cards,
    asked,
    send: (text) => {
      sent = { text, at: Date.now() };
      controller.submit(text);
    },
    answer: async (decision) => {
      const card = cards.shift();
      if (card !== undefined) await controller.resolveApproval(card.id, decision);
    },
    atWork: (goal) => model.open.has(goal),
    release: (...goals) => model.release(goals),
    jobs: () => jobsNow(boards, [], Date.now()).jobs,
    answers: () => deltas.join(""),
    until: (holds, ms = 20_000) =>
      vi.waitFor(
        () => {
          if (!holds())
            throw new Error(
              `not yet: ${JSON.stringify({ open: [...model.open.keys()], cards: cards.map(({ command }) => command), requests: model.chat.length, busy: status.busy, last: textOf({ messages: model.chat.at(-1)?.messages.slice(-2) ?? [] } as unknown as ModelRequest).slice(0, 700), messages: messages.slice(-4).map(({ text }) => text.slice(0, 200)) })}`,
            );
        },
        { timeout: ms, interval: 10 },
      ),
    close: async (how) => {
      await (controller.shutdown?.() ?? controller.stop());
      vi.unstubAllEnvs();
      if (how?.keep === true) return;
      for (const folder of [workspace, home])
        await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
    },
  };
}
