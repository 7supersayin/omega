// A chat that a window leaves and opens again: its rows come from the file then, and the next request still says what was done for them.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelRequest, type ToolCall } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { CHAT_AGENT_ID } from "./agent-runtime.js";
import { DID_BEFORE } from "./request-lines.js";
import type { TuiEventHandlers, TuiStatus } from "./tui/types.js";

const RAN = "- shell: ended with exit code 3";
const READ = "- file_read: failed";
const CALLS: Readonly<Record<string, ToolCall>> = {
  "Run it.": { id: "c1", name: "shell", arguments: { command: "exit 3" } },
  "Read it.": { id: "c2", name: "file_read", arguments: { path: "gone.txt" } },
  "Read it here.": { id: "c3", name: "file_read", arguments: { path: "gone.txt" } },
};

/** What each message was told of the steps before it, by its words. A line with a slash is a command. */
type Play = (lines: readonly string[]) => Promise<Readonly<Record<string, readonly string[]>>>;

function world() {
  const workspace = mkdtempSync(path.join(tmpdir(), "omega-did-again-"));
  const env = {
    PATH: process.env["PATH"],
    HOME: workspace,
    OMEGA_HOME: path.join(workspace, "home"),
    OMEGA_BRAIN_DIR: path.join(workspace, "brain"),
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });
  const told: Record<string, readonly string[]> = {};
  const provider = functionModel({
    id: "fixture",
    stream: true,
    respond({ agent, messages }: ModelRequest) {
      if (agent.id !== CHAT_AGENT_ID) return "VERDICT: CORRECT";
      const at = messages.map(({ role }) => role).lastIndexOf("user");
      const asked = String(messages[at]?.content);
      const words = asked.trimEnd().split("\n").at(-1)!;
      const [, rows = ""] = asked.split(DID_BEFORE);
      told[words] ??= rows
        .split("\n\n")[0]!
        .split("\n")
        .filter((row) => row !== "");
      const call = CALLS[words];
      if (call !== undefined && at === messages.length - 1) return { toolCalls: [call] };
      return `Answered: ${words} ${"with some words more ".repeat(30)}`; // `/compact` leaves a short chat alone
    },
  });
  return { workspace, env, provider, told };
}

const inLines: Play = async (typed) => {
  const { workspace, env, provider, told } = world();
  async function* lines(): AsyncIterable<string> {
    yield* [...typed, "/exit"];
  }
  const quiet = { write: () => true };
  await chatCommand(["--no-tui", "--full-access", "--model", "fixture", "--session", "s1"], {
    ...{ stdout: quiet, stderr: quiet, provider, isTty: false, workspace, stdin: lines() },
    ...{ memory: new InMemoryMemoryStore(), env },
  } as unknown as Parameters<typeof chatCommand>[1]);
  return told;
};

const onTheFullScreen: Play = async (typed) => {
  const { workspace, env, provider, told } = world();
  const { createLiveTuiController } = await import("./tui/live-controller.js");
  const controller = createLiveTuiController({
    io: { provider, memory: new InMemoryMemoryStore(), workspace, env },
    args: ["--model", "fixture", "--full-access", "--no-society-auto", "--session", "s1"],
    workspaceRoot: workspace,
  });
  const statuses: Partial<TuiStatus>[] = [];
  const said: string[] = [];
  const nothing = () => {};
  const handlers: TuiEventHandlers = {
    ...{ onStreamDelta: nothing, onStreamEnd: nothing, onTool: nothing },
    onMessage: ({ text }) => void said.push(text),
    ...{ onThinking: nothing, onModelOptions: nothing, onExit: nothing },
    onStatus: (status) => void statuses.push(status),
    onApproval: ({ id }) => controller.resolveApproval(id, "once"),
  };
  await controller.start(handlers);
  onTestFinished(async () => void (await controller.shutdown?.()));
  controller.setWorkflowMode?.("direct");
  for (const line of typed) {
    const [had, heard] = [statuses.length, said.length];
    if (line.startsWith("/")) {
      const goesTo = expect.stringMatching(line === "/new" ? /^(?!s1$)/u : /^s1$/u);
      controller.dispatchSlash!(line);
      await vi.waitFor(() => {
        expect(controller.currentSessionId?.()).toEqual(goesTo);
        expect(said.length).toBeGreaterThan(heard);
      }, 20_000);
      continue;
    }
    controller.submit(line);
    await vi.waitFor(
      () => expect(statuses.slice(had).some(({ settledTurn }) => settledTurn === true)).toBe(true),
      20_000,
    );
  }
  return told;
};

const BOTH = [
  ["the line chat", inLines],
  ["the full screen", onTheFullScreen],
] as const;

it.each(BOTH)(
  "in %s a chat that is opened again has its own steps, and another chat has none of them",
  async (_where, play) => {
    const told = await play([
      ...[
        "Run it.",
        "Sure?",
        "/resume s1",
        "The same chat?",
        "/new",
        "Read it.",
        "In the new one?",
      ],
      ...["/resume s1", "Back again?", "Read it here.", "All of it?"],
    ]);
    expect(told).toMatchObject({
      "Sure?": [RAN],
      "The same chat?": [RAN],
      "Read it.": [],
      "In the new one?": [READ],
      "Back again?": [RAN],
      "All of it?": [RAN, READ],
    });
  },
  60_000,
);

it.each(BOTH)(
  "in %s the summary of a chat that is opened again stands for the steps as well",
  async (_where, play) => {
    const told = await play([
      ...["Run it.", "Two.", "Three.", "Four.", "/compact", "Short now?"],
      ...["/resume s1", "Opened again?"],
    ]);
    expect(told).toMatchObject({ "Short now?": [RAN], "Opened again?": [RAN] });
  },
  60_000,
);
