/**
 * `/context` says what the newest request really carried: the memory recalled for it, and only the tools that were
 * sent. The estimate above it adds up every tool of the chat and knows nothing of recalled memory.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ToolDefinition,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@omega/browser-tools-provider", () => ({
  chromiumExecutableAvailable: () => true,
  createOmegaPlaywrightBrowserToolsProvider: () => ({
    close: async () => {},
    lockAgentInput: () => {},
    unlockAgentInput: () => {},
    isAgentInputLocked: () => false,
  }),
  createBrowserToolsForProvider: () => [],
  createOmegaBrowserTools: () => [],
}));

import { chatCommand } from "../chat-command.js";
import {
  buildContextSnapshot,
  renderContextSnapshotText,
  type ChatContextSnapshotInput,
} from "./status-formatters.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-last-request-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function* lines(values: readonly string[]): AsyncIterable<string> {
  for (const value of values) yield value;
}

/** A line-mode chat; the provider keeps the requests that carry tools, which are the chat's own turns. */
async function chat(commands: readonly string[]) {
  const requests: ModelRequest[] = [];
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    generate: async (request) => {
      if (request.tools.length > 0) requests.push(request);
      return { content: "The word is zebra.", usage: { inputTokens: 4_321, outputTokens: 5 } };
    },
  };
  let output = "";
  await chatCommand(["--model", "fixture", "--session", "last-request", "--project", "dana"], {
    stdout: {
      write: (value: string) => {
        output += value;
        return true;
      },
    },
    isTty: false,
    env: { OMEGA_HOME: path.join(dir, "home") },
    provider,
    workspace: dir,
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    stdin: lines([...commands, "/exit"]),
    confirm: async () => true,
  });
  const json = output.split("\n").find((line) => line.includes('"omega-chat-context/v0"'));
  const { context } = JSON.parse(json!) as {
    context: { budget: { lastRequest?: Record<string, number>; toolDefinitions: number } };
  };
  return { output, requests, budget: context.budget };
}

describe("the last request in /context", () => {
  it("is measured on what the provider received, recalled memory included", async () => {
    const fact = `the deploy word is zebra, and ${"the zebra waits in the yard ".repeat(40)}`;
    const { output, requests, budget } = await chat([
      `/remember ${fact}`,
      "what is the deploy word?",
      "/context",
      "/context --json",
    ]);
    const sent = requests.at(-1)!;
    expect(JSON.stringify(sent.messages)).toContain("the zebra waits in the yard");
    expect(budget.lastRequest).toMatchObject({ tools: sent.tools.length, inputTokens: 4_321 });
    expect(budget.lastRequest!["messageChars"]).toBeGreaterThan(fact.length);
    expect(output).toContain("last answered    : 4321 tokens (counted by the provider)");
    expect(output).toContain(`schemas of ${sent.tools.length} of ${budget.toolDefinitions} tools`);
  }, 60_000);

  it("is left out before the first answer", async () => {
    const { output, budget } = await chat(["/context", "/context --json"]);
    expect(budget.lastRequest).toBeUndefined();
    expect(output).not.toContain("last answered");
  }, 60_000);

  it.each(["/clear", "/new"])(
    "is left out after %s until this conversation has an answer",
    async (command) => {
      const { output, budget } = await chat([
        "what is the deploy word?",
        command,
        "/context",
        "/context --json",
      ]);
      expect(budget.lastRequest).toBeUndefined();
      expect(output).not.toContain("last answered");
    },
    60_000,
  );

  it("counts only the tools that were sent, and estimates where the provider reported nothing", () => {
    const tool = (name: string): ToolDefinition => ({
      name,
      description: "d".repeat(100 - name.length),
      inputSchema: {},
      execute: async () => null,
    });
    const tools = [tool("one"), tool("two"), tool("three")];
    const input = {
      sessionId: "s",
      projectId: "p",
      workspaceRoot: dir,
      model: "m",
      providerId: "fixture",
      history: [],
      pinnedContexts: [],
      backgroundTasks: [],
      tools,
      mcpToolNames: new Set<string>(),
      operator: {
        rawMode: false,
        verboseMode: false,
        fastMode: false,
        effort: "medium",
        personality: "concise",
        goal: "",
        theme: "auto",
        statusline: true,
        keymap: "default",
        vimMode: false,
        activeAgent: "chat",
        sideNotes: [],
        feedbackCount: 0,
        approvedCommands: [],
        extraReadDirs: [],
      },
      lastExchange: {
        request: { messages: [{ role: "user", content: "x".repeat(400) }], tools: [tool("one")] },
        response: {},
      },
    } as unknown as ChatContextSnapshotInput;
    const snapshot = buildContextSnapshot(input);
    expect(snapshot.budget.lastRequest).toEqual({
      messageChars: 400,
      estimatedMessageTokens: 100,
      tools: 1,
      toolSchemaChars: 102,
      estimatedToolSchemaTokens: 26,
    });
    expect(renderContextSnapshotText(snapshot)).toContain(
      "last answered    : ~126 tokens · ~100 instructions, recalled memory and messages · ~26 schemas of 1 of 3 tools",
    );
  });
});
