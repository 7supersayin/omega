/**
 * An ordinary question starts no agent, whatever words stand in it. Here the model is a script that answers in words, so
 * what is counted is Omega's own part: one request for each message, the same tools as for any other one, nothing planned,
 * nothing started and nothing asked. Whether a real model leaves the tool alone is measured with a real one.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelStreamEvent,
} from "@omega/core";
import { afterEach, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers } from "./types.js";

const QUESTIONS = [
  "what does index.ts export?",
  "why is the build slow?",
  "which files hold the login?",
  "explain this error: ECONNREFUSED 127.0.0.1:5432",
  "is 200 a prime number?",
  "how do I undo my last commit?",
  "what is the difference between a map and a set?",
  "rename foo to bar in index.ts",
  "write a haiku about rain",
  "thanks, that works",
  "what time is it in Tokyo when it is noon in Paris?",
  "which of the two is faster, for or forEach?",
  "how many agents can you run at once?",
  "can you use 200 agents?",
  "what is a swarm?",
  "does it cost more with many agents?",
  "how would you split this across a team?",
  "using socity, cn u run 1500 agents at once?",
  "why did you use only four agents before?",
  "should I use agents for a small change?",
  "do agents see my files?",
  "our support team has 40 agents, how do I store their shifts?",
  "the travel agency has three agents, make a table for them",
  "fix the bug in agents.ts",
  "add a column for the agent's phone number",
  "what does the user agent header say?",
  "the test for the swarm module is red, why?",
  "summarise the README in two lines",
  "¿puedes usar 50 agentes?",
  "wie viele Agenten können gleichzeitig arbeiten?",
  "can many workers write to one sqlite file?",
];

let controller: ChatTuiController | undefined;
const folders: string[] = [];
afterEach(async () => {
  await (controller?.shutdown?.() ?? Promise.resolve(controller?.stop()));
  controller = undefined;
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

it(`starts no agent for ${QUESTIONS.length} ordinary questions, also about agents`, async () => {
  const [workspace, home] = [0, 1].map(() => {
    const folder = mkdtempSync(path.join(tmpdir(), "omega-ordinary-"));
    folders.push(folder);
    return folder;
  }) as [string, string];
  vi.stubEnv("OMEGA_HOME", home);
  vi.stubEnv("OMEGA_BRAIN_DIR", path.join(home, "brain"));
  recordDirectoryTrustDecision({
    workspaceRoot: workspace,
    decision: "trusted",
    sessionId: "fixture-trusted",
    env: process.env,
  });
  const asked: { readonly by: string; readonly tools: string }[] = [];
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    async generate(request: ModelRequest) {
      asked.push({
        by: String(request.agent.id),
        tools: (request.tools ?? []).map((tool) => tool.name).join(" "),
      });
      return { content: "Answered in words." };
    },
    async *stream(request): AsyncIterable<ModelStreamEvent> {
      const response = await this.generate(request);
      yield { kind: "model.stream.delta", content: String(response.content) };
      yield { kind: "model.stream.completed", response };
    },
  };
  const seen: string[] = [];
  let settled = 0;
  const handlers: TuiEventHandlers = {
    onMessage: () => {},
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: (tool) => seen.push(`tool ${tool.name}`),
    onThinking: () => {},
    onStatus: (status) => {
      if (status.settledTurn === true) settled += 1;
    },
    onModelOptions: () => {},
    onSocietyTree: () => seen.push("team"),
    onTeamWatch: (event) => {
      if (event.kind !== "usage") seen.push(`watch ${event.kind}`);
    },
    onApproval: (request) => {
      seen.push(`question ${request.command}`);
      void controller?.resolveApproval(request.id, "deny");
    },
    onExit: () => {},
  };
  controller = createLiveTuiController({
    io: { provider, memory: new InMemoryMemoryStore(), workspace },
    args: ["--model", "fixture"],
    workspaceRoot: workspace,
  });
  await controller.start(handlers);
  for (const [nth, question] of QUESTIONS.entries()) {
    controller.submit(question);
    await vi.waitFor(() => expect(settled, question).toBe(nth + 1), { timeout: 30_000 });
    expect(seen, question).toEqual([]);
  }
  const own = asked.filter((one) => one.by === "omega-chat");
  expect(own).toHaveLength(QUESTIONS.length);
  for (const one of own)
    expect(one.tools).not.toMatch(/delegate_to_society|run_task_tree|start_background_task/u);
  expect(asked.filter((one) => /society|elastic|planner|worker/u.test(one.by))).toEqual([]);
}, 300_000);
