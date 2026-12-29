// A chat that is opened again, in the same window or in a new one: the next request still says what was done for its earlier messages.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelRequest, type ToolCall } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { CHAT_AGENT_ID } from "./agent-runtime.js";
import { didBefore, withWhatItDid } from "./finished-steps.js";
import { DID_BEFORE } from "./request-lines.js";
import type { TuiEventHandlers, TuiStatus } from "./tui/types.js";

const RAN = "- shell `exit`: ended with exit code 3";
const READ = '- file_read "gone.txt": failed';
/** Stands for a key that the window holds: the file of a chat has another text in its place. */
const HELD = "heron-".repeat(5);
/** The tools that the chat gave the model, and whether it is to give it all that there are. */
const offered = new Set<string>();
let offersAll = false;
const CALLS: Readonly<Record<string, ToolCall>> = {
  "Run it.": { id: "c1", name: "shell", arguments: { command: "exit 3" } },
  "Read it.": { id: "c2", name: "file_read", arguments: { path: "gone.txt" } },
  "Run it with the key.": { id: "c4", name: "shell", arguments: { command: `exit 3 # ${HELD}` } },
  "Read the key.": { id: "c5", name: "file_read", arguments: { path: `${HELD}.txt` } },
  "Write it.": { id: "c6", name: "file_write", arguments: { path: "a.txt", content: "one" } },
  "Read it here.": { id: "c3", name: "file_read", arguments: { path: "gone.txt" } },
};

/** What each message was told of the steps before it, by its words. Each list is typed into a window of its own; a line with a slash is a command. */
type Play = (
  ...windows: readonly (readonly string[])[]
) => Promise<Readonly<Record<string, readonly string[]>>>;

function world() {
  const workspace = mkdtempSync(path.join(tmpdir(), "omega-did-again-"));
  const env = {
    PATH: process.env["PATH"],
    HOME: workspace,
    OMEGA_HOME: path.join(workspace, "home"),
    OMEGA_BRAIN_DIR: path.join(workspace, "brain"),
    HERON_API_KEY: HELD,
    ...(offersAll ? { OMEGA_CHAT_TOOL_SURFACE: "full" } : {}),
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
    respond({ agent, messages, tools }: ModelRequest) {
      if (agent.id !== CHAT_AGENT_ID) return "VERDICT: CORRECT";
      for (const { name } of tools) offered.add(name);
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
      if (words.includes("key")) return `It is ${HELD}.`;
      return `Answered: ${words} ${"with some words more ".repeat(30)}`; // `/compact` leaves a short chat alone
    },
  });
  return { workspace, env, provider, told };
}

const inLines: Play = async (...windows) => {
  const { workspace, env, provider, told } = world();
  const quiet = { write: () => true };
  for (const typed of windows) {
    async function* lines(): AsyncIterable<string> {
      yield* [...typed, "/exit"];
    }
    await chatCommand(["--no-tui", "--full-access", "--model", "fixture", "--session", "s1"], {
      ...{ stdout: quiet, stderr: quiet, provider, isTty: false, workspace, stdin: lines() },
      ...{ memory: new InMemoryMemoryStore(), env },
    } as unknown as Parameters<typeof chatCommand>[1]);
  }
  return told;
};

const onTheFullScreen: Play = async (...windows) => {
  const place = world();
  for (const typed of windows) await typeInto(place, typed);
  return place.told;
};

async function typeInto(
  { workspace, env, provider }: ReturnType<typeof world>,
  typed: readonly string[],
): Promise<void> {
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
  controller.setWorkflowMode?.("direct");
  for (const line of typed) {
    const [had, heard] = [statuses.length, said.length];
    if (line.startsWith("/")) {
      const goesTo =
        line === "/new"
          ? expect.stringMatching(/^(?!s1$)/u)
          : (/^\/(?:resume|fork) (\w+)$/u.exec(line)?.[1] ?? "s1");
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
  await controller.shutdown?.();
}

const BOTH = [
  ["the line chat", inLines],
  ["the full screen", onTheFullScreen],
] as const;

it.each(BOTH)(
  "in %s each tool that the chat offers counts as one of Omega's own",
  async (_where, play) => {
    offered.clear();
    offersAll = true;
    await play(["Repair the test in this folder."]).finally(() => (offersAll = false));
    const saysAnswered = (name: string): boolean =>
      didBefore([
        withWhatItDid({ role: "assistant", content: "Done." }, [
          { role: "assistant", content: "", toolCalls: [{ id: "c1", name, arguments: {} }] },
          { role: "tool", name, toolCallId: "c1", content: "Some words." },
        ]),
      ]).includes("answered");
    expect(offered.size).toBeGreaterThan(20);
    expect([...offered].filter(saysAnswered)).toEqual([]);
    expect(saysAnswered("send_mail")).toBe(true);
  },
  60_000,
);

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

it.each(BOTH)(
  "in %s a new window that opens the chat has its steps, and after /forget no name of them",
  async (_where, play) => {
    const forget = ["/remember I like herons", "/forget herons --yes", "Now?"];
    const told = await play(["Run it.", "Read it."], ["After closing?", ...forget], ["Later?"]);
    const plain = ["- shell: ended with exit code 3", "- file_read: failed"];
    expect(told).toMatchObject({
      "After closing?": [RAN, READ],
      "Now?": plain,
      "Later?": plain,
    });
  },
  60_000,
);

it.each(BOTH)(
  "in %s the next message knows that a person took a change back with /undo",
  async (_where, play) => {
    const told = await play(["Write it.", "/undo", "Is it there?", "/redo"], ["And now?"]);
    const back = '- file_write "a.txt": ok, /undo "a.txt": taken back by the person';
    expect(told).toMatchObject({
      "Is it there?": [back],
      "And now?": [`${back}, /redo "a.txt": put in again by the person`],
    });
  },
  60_000,
);

it.each(BOTH)(
  "in %s an answer that is masked in the file has its steps, and so has a fork without a message",
  async (_where, play) => {
    const told = await play([
      ...["Run it with the key.", "Read the key.", "/fork f1", "/resume s1", "The first?"],
      ...["/resume f1", "The fork?"],
    ]);
    const [ran, read] = told["The first?"]!;
    expect([ran, told["The fork?"]![0]]).toEqual([RAN, RAN]);
    expect(read).toMatch(/^- file_read .*: failed$/u);
    expect(told["The fork?"]![1]).toBe(read);
    expect(JSON.stringify(told)).not.toContain(HELD);
  },
  60_000,
);
