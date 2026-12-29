/** A memory that waits for the trust of its folder is named wherever a person is asked for that trust, or gives it with a flag. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { noteOwnMemoryKey } from "../own-memory-keys.js";
import { applyDirectoryTrustArgv } from "./directory-trust-argv.js";
import { runLineModeTrustCard } from "./directory-trust-line-card.js";
import {
  trustDirectoryStatusCommand,
  withDirectoryTrustInventory,
} from "./directory-trust-status.js";
import { memoryAfterYes } from "./memory-after-yes.js";

const SAID = "It has a memory that chats use after a yes: .omega/chat-memory.json.";
const SEALED = '{"omegaMemoryEncrypted":1}';

/** A folder with these files in its `.omega`, and a person whose Omega has not seen it. */
function computer(files: Readonly<Record<string, string>>): {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
} {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-after-yes-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project");
  const home = path.join(root, "home", ".omega");
  for (const one of [path.join(cwd, ".omega"), home]) mkdirSync(one, { recursive: true });
  for (const [name, text] of Object.entries(files))
    writeFileSync(path.join(cwd, ".omega", name), text);
  return { cwd, env: { ...process.env, HOME: path.dirname(home), OMEGA_HOME: home } };
}
const key = "ab".repeat(32);
const theirs = (): ReturnType<typeof computer> =>
  computer({ "chat-memory.json": SEALED, "chat-memory.json.key": key });
const own = (): ReturnType<typeof computer> => {
  const here = theirs();
  noteOwnMemoryKey(path.join(here.cwd, ".omega", "chat-memory.json.key"), here.env);
  return here;
};
const nothing = (): ReturnType<typeof computer> => computer({});

async function lineCard({ cwd, env }: ReturnType<typeof computer>): Promise<string> {
  let said = "";
  const write = (text: string): void => void (said += text);
  await runLineModeTrustCard({ workspaceRoot: cwd, env, write, readAnswer: async () => "" });
  return said;
}
async function command({ cwd, env }: ReturnType<typeof computer>): Promise<string> {
  let said = "";
  const stdout = { write: (text: string) => (said += text) };
  const io = { cwd, env, stdout, stderr: stdout };
  await withDirectoryTrustInventory({ ...io, ask: async () => "n" } as never).ask("Trust it?");
  return said;
}
async function status({ cwd, env }: ReturnType<typeof computer>): Promise<string> {
  let said = "";
  const stdout = { write: (text: string) => (said += text) };
  await trustDirectoryStatusCommand([], { cwd, env, stdout, stderr: stdout } as never);
  return said;
}

it.each([
  ["the question of a chat without the full screen", lineCard],
  ["the question of `omega permissions trust-directory`", command],
  ["its status", status],
] as const)("%s names somebody else's memory, and not the person's own", async (_name, ask) => {
  const words = async (here: ReturnType<typeof computer>): Promise<string> =>
    (await ask(here)).replace(/\s+/gu, " ");
  expect(await words(theirs())).toContain(SAID);
  for (const here of [own(), nothing()]) expect(await words(here)).not.toContain("chats use");
});

it("a yes by a flag says that chats use it", () => {
  const trust = ({ cwd, env }: ReturnType<typeof computer>): string | undefined => {
    const args = ["--trust-directory", "trusted"];
    return applyDirectoryTrustArgv({ args, workspaceRoot: cwd, env, ancestry: () => [] }).notice;
  };
  expect(trust(theirs())).toBe(
    "--trust-directory trusted: chats use the memory that is in this folder: .omega/chat-memory.json",
  );
  for (const here of [own(), nothing()]) expect(trust(here)).toBeUndefined();
});

it("does not name the memory of `omega memory`, which chats use only where it is the person's own", () => {
  const { cwd, env } = computer({ "memory.json": SEALED, "memory.json.key": key });
  expect(memoryAfterYes(cwd, env)).toBeUndefined();
});

it("names nothing where the folder's own .omega is Omega's home", () => {
  const { cwd, env } = theirs();
  expect(memoryAfterYes(cwd, env)).toBe(SAID);
  expect(memoryAfterYes(cwd, { ...env, OMEGA_HOME: path.join(cwd, ".omega") })).toBeUndefined();
});
