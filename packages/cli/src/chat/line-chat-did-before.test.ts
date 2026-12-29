// What the next message of the line chat says of the steps before it: there the model reads a command's result as a text, and
// "exitCode=3" in its first line is all that tells of a failure. Real commands in a folder of their own, no model.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelStreamEvent,
  type ToolCall,
} from "@omega/core";
import { expect, it, onTestFinished } from "vitest";
import { chatCommand } from "../chat-command.js";
import { CHAT_AGENT_ID } from "./agent-runtime.js";
import { DID_BEFORE } from "./request-lines.js";

/** The rows under the heading in the last request, after a message for which `steps` were done one after the other. */
async function rowsAfter(
  steps: readonly (readonly [string, JsonObject])[],
): Promise<readonly string[]> {
  const workspace = mkdtempSync(path.join(tmpdir(), "omega-line-did-"));
  onTestFinished(() => rmSync(workspace, { recursive: true, force: true }));
  const requests: ModelRequest[] = [];
  const provider = {
    id: "fixture",
    supports: ["text"],
    async generate() {
      return { content: "VERDICT: CORRECT" };
    },
    async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
      const next = request.agent.id === CHAT_AGENT_ID ? steps[requests.length] : undefined;
      if (request.agent.id === CHAT_AGENT_ID) requests.push(request);
      const call = { id: `call-${requests.length}`, name: next?.[0], arguments: next?.[1] };
      const response =
        next === undefined ? { content: "Done." } : { content: "", toolCalls: [call as ToolCall] };
      if (next !== undefined) yield { kind: "model.stream.tool_call", toolCall: call as ToolCall };
      yield { kind: "model.stream.completed", response };
    },
  } as unknown as ModelProvider;
  async function* lines(): AsyncIterable<string> {
    yield* ["Do the work.", "What have you done so far?", "/exit"];
  }
  const quiet = { write: () => true };
  await chatCommand(["--no-tui", "--full-access", "--model", "fixture", "--session", "s1"], {
    ...{ stdout: quiet, stderr: quiet, provider, isTty: false, workspace, stdin: lines() },
    ...{ memory: new InMemoryMemoryStore(), sessionStore: new InMemoryDurableRunStore() },
    env: { PATH: process.env["PATH"], HOME: workspace, OMEGA_HOME: path.join(workspace, "home") },
  } as unknown as Parameters<typeof chatCommand>[1]);
  const texts = requests.at(-1)!.messages.map(({ content }) => String(content));
  const [, told = ""] = (texts.find((text) => text.includes(DID_BEFORE)) ?? "").split(DID_BEFORE);
  return told
    .split("\n\n")[0]!
    .split("\n")
    .filter((row) => row.startsWith("- "));
}

it("says how each command ended, and ok only of one with the exit code 0", async () => {
  expect(
    await rowsAfter([
      ["shell", { command: "exit 3" }],
      ["shell", { command: "echo exitCode=0" }],
    ]),
  ).toEqual(["- shell `exit`: ended with exit code 3, shell `echo`: ok"]);
}, 60_000);

it("reads the exit code of a command whose output is long, too", async () => {
  expect(await rowsAfter([["shell", { command: "seq 1 30000" }]])).toEqual(["- shell `seq`: ok"]);
  expect(await rowsAfter([["shell", { command: "seq 1 30000; exit 4" }]])).toEqual([
    "- shell `seq; exit`: ended with exit code 4",
  ]);
}, 60_000);

it("does not call a file that is not there read", async () => {
  expect(await rowsAfter([["file_read", { path: "gone.txt" }]])).toEqual([
    '- file_read "gone.txt": failed',
  ]);
}, 60_000);
