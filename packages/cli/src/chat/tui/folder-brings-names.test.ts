import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { readFolder } from "./use-directory-trust-inventory.js";

const made: string[] = [];
afterEach(() => {
  for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true });
});

/** The line of the question about files that no other line names. */
async function lineFor(names: readonly string[]): Promise<string> {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-brings-")));
  made.push(root);
  const folder = path.join(root, "game");
  mkdirSync(path.join(folder, ".omega"), { recursive: true });
  mkdirSync(path.join(folder, ".git"));
  mkdirSync(path.join(root, "home"));
  for (const name of names) writeFileSync(path.join(folder, ".omega", name), "{}");
  const { brings } = await readFolder(folder, {
    HOME: path.join(root, "home"),
    OMEGA_HOME: path.join(root, "home", ".omega"),
  });
  return brings.loosens ?? "";
}

const MEMORY = ["chat-memory.json", "chat-memory.json.key", "chat-memory.json.tombstones.json"];

it("counts the two files beside the chat memory as part of it, so the others have a place", async () => {
  const line = await lineFor([...MEMORY, "learning-skills.json"]);
  expect(line).toContain(
    "It has more that Omega uses after a yes: .omega/chat-memory.json, .omega/learning-skills.json.",
  );
});

it("never leaves out a file that the folder named so that it looks like a part of another one", async () => {
  const line = await lineFor([
    "chat-memory.json",
    "chat-memory.json.evil",
    "learning-skills.json",
    "learning-skills.json.key",
  ]);
  expect(line).toContain(
    ".omega/chat-memory.json, .omega/chat-memory.json.evil, .omega/learning-skills.json and 1 more.",
  );
  // Without the memory itself, what stands beside it is named.
  expect(await lineFor(["chat-memory.json.key"])).toContain(".omega/chat-memory.json.key.");
});
