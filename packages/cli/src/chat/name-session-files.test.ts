// A saved chat is the only thing that says whose a plan, a shared page or an offloaded run of an earlier release is. Before the chat is
// removed, its user is written into what stays, so nobody else is given it afterwards. Temp folders, no model, made-up words.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentSpec } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_PLAN_KIND, type ChatPlan } from "../chat-plan.js";
import { memoryCommand } from "../memory-command.js";
import { chatPlanFilePath, loadChatPlanFile, renderChatPlanMarkdown } from "./plan-file.js";
import { persistTranscript, resolveSessionRecord } from "./session-controls.js";
import { sessionEntryRule } from "./session-entry-user.js";
import { fileSessionHandoffStore } from "./session-handoff.js";
import { ChatSessionStoreV2 } from "./session-store-v2.js";

const AGENT: AgentSpec = {
  id: "omega-chat",
  name: "Omega Chat",
  instructions: "Chat.",
  model: "fixture",
};
let ws = "";
beforeEach(() => {
  ws = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-name-session-files-")));
  mkdirSync(path.join(ws, ".omega", "shares"), { recursive: true });
  vi.stubEnv("OMEGA_HOME", path.join(ws, "home"));
  vi.stubEnv("OMEGA_TRAJECTDB_AUTODETECT", "0");
  vi.spyOn(process, "cwd").mockReturnValue(ws);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(ws, { recursive: true, force: true });
});

type Person = string | undefined;
const omega = (...parts: string[]): string => path.join(ws, ".omega", ...parts);
const sessions = (): string => omega("chat-sessions.json");
const as = (userId: Person) => ({ userId, sessionStorePath: sessions() });
/** An hour from now. */
async function later(work: () => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_600_000 });
  try {
    await work();
  } finally {
    vi.useRealTimers();
  }
}
/** The index as 1.9.3 wrote it: a row has neither the user nor the size and the time of its record. */
function indexOf193(): void {
  const file = path.join(ws, ".omega", "chat-sessions.v2", "index.json");
  const index = JSON.parse(readFileSync(file, "utf8")) as { entries: Record<string, unknown>[] };
  const keys = ["id", "file", "createdAt", "updatedAt", "chatSessionId", "projectId"];
  const entries = index.entries.map((row) =>
    Object.fromEntries(keys.map((key) => [key, row[key]])),
  );
  writeFileSync(file, JSON.stringify({ ...index, entries }));
}
async function saveChat(session: string, user: Person): Promise<void> {
  const store = new ChatSessionStoreV2(sessions(), { notify: () => undefined });
  const record = await resolveSessionRecord(store, AGENT, session, "shop", user);
  await persistTranscript(store, record.id, [
    { role: "user", content: `Hello from ${user ?? "nobody"}` },
    { role: "assistant", content: "Done." },
  ]);
}
/** What an earlier release left for a session: a plan, a shared page and an offloaded run, none with a user. */
function earlierFiles(session: string): void {
  const plan: ChatPlan = {
    kind: CHAT_PLAN_KIND,
    goal: `Plan of ${session}`,
    steps: [
      {
        id: 1,
        title: "Go",
        intent: "Go",
        risk: "low",
        reversible: true,
        reversibility: "not stated",
      },
    ],
  };
  const file = chatPlanFilePath(session, ws);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, renderChatPlanMarkdown(plan));
  writeFileSync(
    omega("shares", "index.json"),
    JSON.stringify({
      protocol: "p",
      shares: [{ id: "page", sessionId: session, token: "t".repeat(20) }],
    }),
  );
  writeFileSync(
    omega("handoff-runs.json"),
    JSON.stringify({
      protocol: "p",
      quarantined: [{ kept: true }],
      records: [{ id: "run", sessionId: session, hmac: "h" }],
    }),
  );
}
const entry = (file: string, key: string): { sessionId: string; ownerId?: string | null } =>
  (JSON.parse(readFileSync(file, "utf8")) as Record<string, { sessionId: string }[]>)[key]![0]!;
/** For dana, lee and a chat without a user: who is given the plan, the page and the run. */
const given = (session: string): Record<string, readonly boolean[]> => {
  const people: readonly Person[] = ["dana", "lee", undefined];
  const may = (item: { sessionId: string }) =>
    people.map((who) => sessionEntryRule(ws, as(who))(item) === "yes");
  return {
    plan: people.map((who) => loadChatPlanFile(session, ws, as(who)).ok),
    page: may(entry(omega("shares", "index.json"), "shares")),
    run: may(entry(omega("handoff-runs.json"), "records")),
  };
};
async function erase(...args: string[]): Promise<{ code: number; text: string }> {
  let text = "";
  const write = (chunk: string | Uint8Array): boolean => ((text += String(chunk)), true);
  vi.spyOn(process.stderr, "write").mockImplementation(write as typeof process.stderr.write);
  const code = await memoryCommand(
    [
      "erase",
      ...args,
      "--transcripts",
      "--session-store",
      sessions(),
      "--store",
      omega("chat-memory.json"),
      "--receipt-dir",
      path.join(ws, "receipts"),
    ],
    {
      stdout: { write },
      stdin: (async function* () {})(),
    },
  );
  return { code, text };
}

describe("when the saved chats of the project are erased", () => {
  it.each<[string, readonly Person[], Record<string, readonly boolean[]>]>([
    [
      "dana's stays hers",
      ["dana"],
      { plan: [true, false, false], page: [true, false, false], run: [true, false, false] },
    ],
    [
      "one of dana and lee stays nobody's",
      ["dana", "lee"],
      { plan: [false, false, false], page: [false, false, false], run: [false, false, false] },
    ],
    [
      "one of a chat without a user stays in use",
      [undefined],
      { plan: [false, false, true], page: [true, true, true], run: [true, true, true] },
    ],
  ])("%s", async (_what, people, expected) => {
    for (const who of people) await saveChat("main", who);
    await saveChat("another", "eve");
    earlierFiles("main");
    expect(given("main")).toEqual(expected);
    expect((await erase("--workspace-id", "shop")).code).toBe(0);
    expect(given("main")).toEqual(expected);
    const saved = await new ChatSessionStoreV2(sessions(), { notify: () => undefined }).list();
    expect(saved).toEqual([]); // no saved chat says any more that somebody has a user
  });

  it("gives nobody what 1.9.3 left of a user who is erased with the chats", async () => {
    await saveChat("main", "dana");
    earlierFiles("main");
    indexOf193();
    const { text } = await erase("--user", "dana");
    expect(text).toContain("1 of 1 saved plan erased");
    await saveChat("main", undefined);
    expect(given("main")).toEqual({
      plan: [false, false, false],
      page: [true, false, false],
      run: [true, false, false],
    });
  });

  it("keeps from every chat what nobody could name before, when the last user goes", async () => {
    await saveChat("another", "dana");
    earlierFiles("main"); // no chat of this session is saved
    const nobodys = [false, false, false];
    const closed = { plan: nobodys, page: nobodys, run: nobodys };
    expect(given("main")).toEqual(closed);
    await erase("--user", "dana");
    rmSync(path.join(ws, "receipts"), { recursive: true });
    await saveChat("main", undefined);
    expect(given("main")).toEqual(closed);
  });

  it("removes what a write that was cut off left, not that of a running one", async () => {
    await saveChat("main", "dana");
    earlierFiles("main");
    const plan = chatPlanFilePath("main", ws);
    const dead = `${plan}.${2 ** 30}.abc.tmp`;
    const running = `${plan}.${process.pid}.abc.tmp`;
    for (const file of [dead, running]) writeFileSync(file, "Plan of main");
    await erase("--workspace-id", "shop");
    expect([existsSync(dead), existsSync(running), existsSync(plan)]).toEqual([false, true, true]);
  });

  it("leaves the queue of offloaded runs whole: its seal does not cover the user", async () => {
    await saveChat("main", "dana");
    const run = { sessionId: "main", projectId: "shop", instruction: "Paint", target: "daemon" };
    const store = fileSessionHandoffStore(ws);
    for (const turns of [1, 2]) store.append({ ...run, turns, transcriptDigest: "d" } as never);
    await erase("--workspace-id", "shop");
    const { records, chainOk, quarantined } = store.load();
    expect({ chainOk, quarantined }).toEqual({ chainOk: true, quarantined: undefined });
    expect(records.map(({ ownerId, turns }) => [ownerId, turns])).toEqual([
      ["dana", 1],
      ["dana", 2],
    ]);
  });

  it("keeps everything else in these files, and a plan still runs", async () => {
    await saveChat("main", "dana");
    earlierFiles("main");
    await erase("--workspace-id", "shop");
    expect(JSON.parse(readFileSync(omega("handoff-runs.json"), "utf8"))).toEqual({
      protocol: "p",
      quarantined: [{ kept: true }],
      records: [{ id: "run", sessionId: "main", hmac: "h", ownerId: "dana" }],
    });
    expect(loadChatPlanFile("main", ws, as("dana"))).toMatchObject({
      ok: true,
      plan: { goal: "Plan of main", steps: [{ title: "Go" }] },
    });
  });

  it("lets a later erase of the user take the marked plan", async () => {
    await saveChat("main", "dana");
    await saveChat("second", "dana");
    earlierFiles("main");
    await erase("--workspace-id", "shop");
    expect((await erase("--user", "dana")).text).toContain("1 of 1 saved plan erased");
    expect(existsSync(chatPlanFilePath("main", ws))).toBe(false);
  });
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "erases nothing when a plan cannot be marked, and says why",
  async () => {
    await saveChat("main", "dana");
    earlierFiles("main");
    chmodSync(omega("plans"), 0o500);
    try {
      const { code, text } = await erase("--workspace-id", "shop");
      expect(code).toBe(1);
      expect(text).toContain("could not be marked with its user");
      expect(given("main").plan).toEqual([true, false, false]);
      const saved = await new ChatSessionStoreV2(sessions(), { notify: () => undefined }).list();
      expect(saved).toHaveLength(1);
    } finally {
      chmodSync(omega("plans"), 0o700);
    }
  },
);
