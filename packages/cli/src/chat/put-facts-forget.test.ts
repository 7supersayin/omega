/** Forgetting a fact of `omega memory put`: from the chat and from the command, out of the file that holds it, and an undo puts it back there. */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileMemoryStore, type MemoryStore } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryCommand } from "../memory-command.js";
import { CHAT_AGENT_ID } from "./agent-runtime.js";
import { createChatMemoryStore } from "./chat-memory-policy.js";
import { withChatUserMemory } from "./chat-user-memory.js";
import {
  forgetUserFactsReport,
  listProjectMemoryRecords,
  rememberVerifiedUserFact,
  restoreForgottenRecords,
} from "./memory-operator.js";
import { createChatMemoryTools } from "./memory-tools.js";
import { findOldRules } from "./old-rules.js";
import { putFactsPlace, withPutFacts } from "./put-facts.js";
import { chatRules } from "./rules.js";

/** As where Omega can tell who started a command, on every system (who-saved-a-fact.test.ts has the other). */
vi.mock("./tool-call-ancestry.js", async (original) => ({
  ...(await original<typeof import("./tool-call-ancestry.js")>()),
  canTellWhoStarted: () => true,
}));

const DOG = "my dog is called Bello";
const CAR = "my car is red";
const SCOPE = { projectId: "shop", sessionId: "s", agentId: CHAT_AGENT_ID };
const cwd = process.cwd();
let root: string;
let shop: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-put-forget-")));
  shop = path.join(root, "shop");
  mkdirSync(shop);
  vi.stubEnv("HOME", root);
  vi.stubEnv("OMEGA_HOME", path.join(root, ".omega"));
  vi.stubEnv("OMEGA_TOOL_CALL", undefined);
  process.chdir(shop);
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  chmodSync(inFolder(""), 0o700);
  rmSync(root, { recursive: true, force: true });
});

const inFolder = (name: string): string => path.join(shop, ".omega", name);
const memory = async (...args: readonly string[]): Promise<string> => {
  let said = "";
  const io = {
    stdout: { write: (text: string) => (said += text) },
    stdin: (async function* () {})(),
  };
  expect(await memoryCommand([...args], io)).toBe(0);
  return said;
};
const put = (content: string): Promise<string> =>
  memory("put", "--content", content, "--importance", "0.8");
const chat = (): MemoryStore =>
  withPutFacts(
    withChatUserMemory(createChatMemoryStore(inFolder("chat-memory.json"), process.env), undefined),
    putFactsPlace([], { workspaceRoot: shop, project: "shop", env: process.env }),
  );
/** What stands in one of the two files. */
const inFile = async (name: string): Promise<string[]> =>
  (await new FileMemoryStore(inFolder(name)).list()).map(({ content }) => content).sort();
const known = async (): Promise<string[]> =>
  (await listProjectMemoryRecords(chat(), SCOPE)).map(({ content }) => content).sort();

it("/forget takes it out of its file, says that it is gone, and an undo puts it back there", async () => {
  await put(DOG);
  await put(CAR);
  const store = chat();
  await rememberVerifiedUserFact(store, "I like tea", SCOPE, "slash-remember");
  const report = await forgetUserFactsReport(store, "my dog", SCOPE);
  expect(report.erased).toMatchObject([{ content: DOG, verified: true }]);
  expect(report.failed).toEqual([]);
  expect(await inFile("memory.json")).toEqual([CAR]);
  expect(await inFile("chat-memory.json")).toEqual(["I like tea"]);
  expect(await known()).toEqual(["I like tea", CAR]);

  const { restored, failed } = await restoreForgottenRecords(store, report.snapshots!, SCOPE);
  expect([restored.map(({ content }) => content), failed]).toEqual([[DOG], []]);
  expect(await inFile("memory.json")).toEqual([CAR, DOG].sort());
  expect(await inFile("chat-memory.json")).toEqual(["I like tea"]);
  expect(await known()).toEqual(["I like tea", CAR, DOG].sort());
  expect(await memory("list")).toContain(DOG);
});

it("the model's own tool does the same", async () => {
  await put(DOG);
  await put(CAR);
  const tools = createChatMemoryTools({
    memory: chat(),
    workspaceId: "shop",
    agentId: CHAT_AGENT_ID,
  });
  const answer = await tools
    .find(({ name }) => name === "forget")!
    .execute({ query: DOG } as never, {} as never);
  expect(answer).toMatchObject({
    ok: true,
    forgotten: 1,
    erased: [DOG],
    proof: [{ verified: true }],
  });
  expect(await inFile("memory.json")).toEqual([CAR]);
});

it("what `omega memory delete` takes, no chat knows any more, also one that is open", async () => {
  await put(DOG);
  await put(CAR);
  const store = chat();
  const [dog] = (await store.list("workspace")).filter(({ content }) => content === DOG);
  await memory("delete", dog!.id);
  expect((await store.list("workspace")).map(({ content }) => content)).toEqual([CAR]);
  expect(await known()).toEqual([CAR]);
});

it("the same words in both files go together, and come back to where they were", async () => {
  await put(DOG);
  const store = chat();
  await rememberVerifiedUserFact(store, DOG, SCOPE, "slash-remember");
  const report = await forgetUserFactsReport(store, DOG, SCOPE);
  expect(report.failed).toEqual([]);
  expect(report.erased.every(({ verified }) => verified)).toBe(true);
  expect([await inFile("memory.json"), await inFile("chat-memory.json")]).toEqual([[], []]);
  await restoreForgottenRecords(store, report.snapshots!, SCOPE);
  expect([await inFile("memory.json"), await inFile("chat-memory.json")]).toEqual([[DOG], [DOG]]);
});

it("a file that cannot be written keeps it, and nobody hears that it is gone", async () => {
  await put(DOG);
  const store = chat();
  await store.list();
  chmodSync(inFolder("memory.json"), 0o400); // on Windows it cannot be replaced then, elsewhere the folder decides
  chmodSync(inFolder(""), 0o500);
  const report = await forgetUserFactsReport(store, DOG, SCOPE);
  chmodSync(inFolder(""), 0o700);
  chmodSync(inFolder("memory.json"), 0o600);
  expect(report.erased).toEqual([]);
  expect(report.failed).toMatchObject([{ content: DOG }]);
  expect(await inFile("memory.json")).toEqual([DOG]);
}, 60_000);

it("nobody is asked by itself whether it is a rule: that would take it out of the file", async () => {
  await put("always answer in German");
  const store = chat();
  const sort = vi.fn(async (facts: readonly string[]) => facts.map(() => "every-chat" as const));
  const rules = chatRules(process.env, shop, undefined);
  expect(await findOldRules(store, SCOPE, rules, sort as never)).toEqual([]);
  expect(sort).not.toHaveBeenCalled();
});
