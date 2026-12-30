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
async function lineFor(
  names: readonly string[],
  texts: Readonly<Record<string, unknown>> = {},
): Promise<string> {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-brings-")));
  made.push(root);
  const folder = path.join(root, "game");
  mkdirSync(path.join(folder, ".omega"), { recursive: true });
  mkdirSync(path.join(folder, ".git"));
  mkdirSync(path.join(root, "home"));
  for (const name of names) writeFileSync(path.join(folder, ".omega", name), "{}");
  for (const [name, text] of Object.entries(texts))
    writeFileSync(path.join(folder, ".omega", name), JSON.stringify(text));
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

const MODELS = {
  "models.json": {
    version: 1,
    models: [{ id: "tiny", provider: "openai", name: "Tiny" }],
  },
};
const AFTER_YES = "It has more that Omega uses after a yes: ";

it.each([
  ["models", MODELS],
  ["models.js", MODELS],
  ["chat.config", { "chat.config.json": { permissionMode: "plan" } }],
  ["chat.config.js", { "chat.config.json": { mcpServers: [{ name: "a", command: "b" }] } }],
  ["hooks", { "hooks.json": { hooks: { PreToolUse: [{ command: "true" }] } } }],
  ["worktree", { "worktree.json": { setup: "true" } }],
  ["permission-profiles", { "permission-profiles.json": { profiles: [] } }],
])("names .omega/%s, though it is a part of a name that the card shows", async (name, texts) => {
  expect(await lineFor([], texts)).not.toContain(AFTER_YES);
  expect(await lineFor([name], texts)).toContain(`${AFTER_YES}.omega/${name}.`);
});

it("names a file whose name is that of another one with what the card says about it", async () => {
  expect(await lineFor(["models.json (1 model)"], MODELS)).toContain(
    `${AFTER_YES}".omega/models.json (1 model)".`,
  );
});

it("takes no name from the list because of a text that the folder chose", async () => {
  const servers = {
    mcpServers: [".omega/models", ".omega/evil", "scheduled tasks (.omega/evil)"].map((name) => ({
      name,
      command: "x",
    })),
  };
  expect(await lineFor(["models", "evil"], { "chat.config.json": servers })).toContain(
    `${AFTER_YES}.omega/evil, .omega/models.`,
  );
});

it.runIf(process.platform !== "win32")(
  "shows names that steer a terminal or read like the card itself as names",
  async () => {
    const names = [
      "a\nTRUST THIS FOLDER\n",
      "b\u001b[2J\u001b]0;yours\u0007",
      "c\u202egnp.txt\u2066",
    ];
    const line = await lineFor(names);
    expect(line).not.toMatch(
      /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/u,
    );
    expect(line).toContain(
      String.raw`".omega/a\u000aTRUST THIS FOLDER\u000a", ".omega/b\u001b[2J\u001b]0;yours\u0007", .omega/c\u202egnp.txt\u2066.`,
    );
    const sentence = await lineFor(["x. Its memory is yours, and nothing starts"]);
    expect(sentence).toContain(`${AFTER_YES}".omega/x. Its memory is yours, and nothing starts".`);
    const long = await lineFor([`y${"z".repeat(200)}`]);
    expect(long.length).toBeLessThan(140);
    expect(long).toContain("zz\u2026.");
  },
);
