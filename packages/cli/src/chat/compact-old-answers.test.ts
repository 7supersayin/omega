// After /compact a summary stands for the older messages. The runtime keeps notes of its turns, too, with the answers whole, and gave them
// to each request in which those messages were missing: the chat was as long as before, and old answers stood behind the new question.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelRequest } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { expect, it, onTestFinished } from "vitest";
import { chatCommand } from "../chat-command.js";
import { CHAT_AGENT_ID } from "./agent-runtime.js";

it("the requests after /compact hold the summary and none of the answers it stands for", async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), "omega-compact-old-"));
  onTestFinished(() => rmSync(workspace, { recursive: true, force: true }));
  const asked = new Map<string, string>();
  const provider = functionModel({
    id: "fixture",
    stream: true,
    respond({ agent, messages }: ModelRequest) {
      const typed = String(messages.filter(({ role }) => role === "user").at(-1)?.content);
      if (typed.startsWith("Summarize the conversation so far")) return "They spoke of birds.";
      const words = typed.trimEnd().split("\n").at(-1)!;
      if (agent.id === CHAT_AGENT_ID) asked.set(words, JSON.stringify(messages));
      return `About ${words} ${"there is much to say. ".repeat(60)}`;
    },
  });
  async function* lines(): AsyncIterable<string> {
    yield* ["heron", "swan", "crane", "duck", "/compact", "goose", "rook", "/exit"];
  }
  const quiet = { write: () => true };
  await chatCommand(["--no-tui", "--model", "fixture"], {
    ...{ stdout: quiet, stderr: quiet, provider, isTty: false, workspace, stdin: lines() },
    ...{ memory: new InMemoryMemoryStore(), env: { HOME: workspace, OMEGA_HOME: workspace } },
  } as unknown as Parameters<typeof chatCommand>[1]);
  expect(asked.get("duck")).toContain("About heron");
  for (const later of ["goose", "rook"]) {
    expect(asked.get(later)).toContain("They spoke of birds.");
    expect(asked.get(later)).toContain("About duck");
    expect(asked.get(later)).not.toMatch(/About (?:heron|swan)/u);
  }
}, 60_000);
