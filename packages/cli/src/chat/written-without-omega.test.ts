/** A memory file of a folder that is in clear text: whether its facts are used after Omega sealed it, and what the person reads. Real files. */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isSealedMemoryFile, type MemoryStore } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryCommand } from "../memory-command.js";
import { ensureOmegaUserDataMigrated, upgradeChatMemoryFile } from "../user-data-migration.js";
import { createChatMemoryStore } from "./chat-memory-policy.js";
import { withChatUserMemory } from "./chat-user-memory.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import {
  formatTuiMemoryBoard,
  listProjectMemoryRecords,
  rememberVerifiedUserFact,
} from "./memory-operator.js";
import { asThePerson } from "./places-of-words.js";
import { putFactsPlace, withPutFacts } from "./put-facts.js";

/** As where Omega can tell who started a command, on every system (who-saved-a-fact.test.ts has the other). */
vi.mock("./tool-call-ancestry.js", async (original) => ({
  ...(await original<typeof import("./tool-call-ancestry.js")>()),
  canTellWhoStarted: () => true,
}));

const GATE = "The gate code is with Ann.";
const TEA = "Bob likes green tea.";
const PLACE = { projectId: "shop", sessionId: "s", agentId: "omega-chat" };
const FILE = path.join(".omega", "memory.json");
const CHATS = path.join(".omega", "chat-memory.json");
const cwd = process.cwd();
let root: string;
let said: string[];
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-clear-text-")));
  said = [];
  mkdirSync(path.join(root, "shop"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("OMEGA_HOME", path.join(root, ".omega-home"));
  for (const name of ["OMEGA_TOOL_CALL", "OMEGA_HOOK_EVENT", "OMEGA_MEMORY_FILE_ENCRYPTION"])
    vi.stubEnv(name, undefined);
  process.chdir(path.join(root, "shop"));
  const here = { workspaceRoot: process.cwd(), env: process.env };
  recordDirectoryTrustDecision({ ...here, decision: "trusted", sessionId: "test" });
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** The file as an early version, or a program, writes it. */
function writeInClearText(...facts: readonly string[]): void {
  const at = "2026-12-01T03:06:02.660Z";
  const records = facts.map((content, n) => ({
    ...{ id: `mem_374e9385-724a-40a4-840d-33250000000${n}`, content, createdAt: at, updatedAt: at },
    ...{ scope: "workspace", workspaceId: "shop", tags: ["user-fact"], importance: 0.8 },
    metadata: { provenance: { protocol: "omega-memory-provenance/v0", source: "user" } },
  }));
  mkdirSync(".omega", { recursive: true });
  const file = { version: 2, records, blocks: [], links: [], operations: [] };
  writeFileSync(FILE, JSON.stringify(file));
}
/** What the next start of Omega in the folder does. */
const start = (): Promise<unknown> =>
  ensureOmegaUserDataMigrated({
    env: process.env,
    workspaceRoot: process.cwd(),
    notice: (line) => void said.push(line),
  });
function chat(): MemoryStore {
  const folder = process.cwd();
  const place = putFactsPlace([], { workspaceRoot: folder, project: "shop", env: process.env });
  const own = createChatMemoryStore(path.join(folder, CHATS));
  return withPutFacts(withChatUserMemory(own, undefined), place);
}
const known = async (): Promise<readonly string[]> =>
  [...new Set((await chat().list("workspace")).map(({ content }) => content))].sort();
const later = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

it("the facts of an early version are kept and not used by chats, and the person is told", async () => {
  writeInClearText(GATE, TEA);
  await start();
  expect(isSealedMemoryFile(readFileSync(FILE, "utf8"))).toBe(true);
  expect(await known()).toEqual([]);
  expect(said.join("\n")).toContain("Chats do not use 2 facts in .omega/memory.json");
  // A chat that is given this very file uses them as before.
  const given = withChatUserMemory(createChatMemoryStore(path.resolve(FILE)), undefined);
  const facts = (await given.list("workspace")).map(({ content }) => content);
  expect(facts.sort()).toEqual([TEA, GATE].sort());
});

it("nor when a chat saved something before the next start sealed the file", async () => {
  writeInClearText(GATE);
  await later();
  await rememberVerifiedUserFact(chat(), TEA, PLACE, "test");
  await start();
  expect(await known()).toEqual([TEA]);
});

it("nor in a chat that has just got the trust of the folder, and /remember keeps one", async () => {
  writeInClearText(GATE);
  await upgradeChatMemoryFile(path.resolve(CHATS), process.env, (line) => void said.push(line));
  expect(isSealedMemoryFile(readFileSync(FILE, "utf8"))).toBe(true);
  expect(await known()).toEqual([]);
  expect(said.join("\n")).toContain("Chats do not use one fact in .omega/memory.json");
  await rememberVerifiedUserFact(chat(), GATE, PLACE, "test");
  expect(await known()).toEqual([GATE]);
});

it("a file that came after the chats' own is of no use for chats, and the person is told", async () => {
  await rememberVerifiedUserFact(chat(), TEA, PLACE, "test");
  await later();
  writeInClearText(GATE);
  const early = new Date("2026-12-01T00:00:00Z");
  utimesSync(FILE, early, early);
  expect(await known()).toEqual([TEA]);
  await start();
  expect(await known()).toEqual([TEA]);
  expect(said.join("\n")).toContain("Chats do not use one fact in .omega/memory.json");
  const board = await asThePerson(async () =>
    formatTuiMemoryBoard(await listProjectMemoryRecords(chat(), PLACE)),
  );
  expect(board).toContain(`${GATE} (not used, Omega cannot tell who wrote it)`);
  await rememberVerifiedUserFact(chat(), GATE, PLACE, "test");
  expect(await known()).toEqual([TEA, GATE].sort());
});

it("one that git tracks stays in clear text, and no chat uses it", async () => {
  writeInClearText(GATE);
  for (const args of [
    ["init", "-q"],
    ["add", "-f", FILE],
  ])
    execFileSync("git", args);
  await start();
  expect(isSealedMemoryFile(readFileSync(FILE, "utf8"))).toBe(false);
  expect(await known()).toEqual([]);
});

it("nor is one that stays in clear text because the person switched the sealing off", async () => {
  vi.stubEnv("OMEGA_MEMORY_FILE_ENCRYPTION", "false");
  writeInClearText(GATE);
  await start();
  expect(isSealedMemoryFile(readFileSync(FILE, "utf8"))).toBe(false);
  expect(await known()).toEqual([]);
});

it("nor is one that a command inside Omega finds", async () => {
  writeInClearText(GATE);
  vi.stubEnv("OMEGA_TOOL_CALL", "omega chat");
  await start();
  vi.stubEnv("OMEGA_TOOL_CALL", undefined);
  expect(existsSync(`${CHATS}.key`)).toBe(false);
  expect(await known()).toEqual([]);
});

it("what the person puts there themselves afterwards is used", async () => {
  await rememberVerifiedUserFact(chat(), TEA, PLACE, "test");
  await later();
  writeInClearText(GATE);
  await start();
  const io = { stdout: { write: () => true }, stdin: (async function* () {})() };
  const put = ["put", "--content", GATE, "--importance", "0.8", "--tag", "user-fact"];
  expect(await memoryCommand(put, io)).toBe(0);
  expect(await known()).toEqual([TEA, GATE].sort());
});
