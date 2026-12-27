// Whose a saved plan is: a chat with `--user` has its own, and nobody is given, or replaces, a plan that can be another person's. Plans of
// earlier releases say nothing about their user, so they are written here as those releases wrote them, beside chats saved by the chat's
// own store. Temp folders, no model, made-up words.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentSpec, Message } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_PLAN_KIND, type ChatPlan } from "../chat-plan.js";
import {
  adoptChatPlanFile,
  chatPlanFilePath,
  ensureChatPlanContext,
  loadChatPlanFile,
  renderChatPlanMarkdown,
  saveChatPlanFile,
  saveChatPlanProposal,
} from "./plan-file.js";
import { persistTranscript, resolveSessionRecord } from "./session-controls.js";
import { ChatSessionStoreV2 } from "./session-store-v2.js";

const AGENT: AgentSpec = {
  id: "omega-chat",
  name: "Omega Chat",
  instructions: "Chat.",
  model: "fixture",
};
let ws = "";
beforeEach(() => {
  ws = mkdtempSync(path.join(tmpdir(), "omega-plan-user-"));
});
afterEach(() => rmSync(ws, { recursive: true, force: true }));

type Person = string | undefined;
const as = (userId: Person) => ({
  userId,
  sessionStorePath: path.join(ws, ".omega", "chat-sessions.json"),
});
const planOf = (goal: string): ChatPlan => ({
  kind: CHAT_PLAN_KIND,
  goal,
  steps: [
    {
      id: 1,
      title: goal,
      intent: goal,
      risk: "low",
      reversible: true,
      reversibility: "not stated",
    },
  ],
});
/** What the chat of this person gives the model for the session. */
const given = (session: string, who: Person): string => {
  const history: Message[] = [];
  ensureChatPlanContext(history, session, ws, as(who));
  return JSON.stringify(history);
};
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
  const store = new ChatSessionStoreV2(path.join(ws, ".omega", "chat-sessions.json"), {
    notify: () => undefined,
  });
  const record = await resolveSessionRecord(store, AGENT, session, "shop", user);
  await persistTranscript(store, record.id, [
    { role: "user", content: "Plan it." },
    { role: "assistant", content: "Done." },
  ]);
}
/** A plan at the place and in the form of an earlier release. */
function earlierPlan(session: string, goal: string): string {
  const file = chatPlanFilePath(session, ws);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, renderChatPlanMarkdown(planOf(goal)));
  return file;
}

describe("the plan of a session that several people use", () => {
  it("is each person's own: read, given to the model, replaced and adopted only by that person", async () => {
    await saveChatPlanFile(planOf("Danas doctor"), "main", ws, as("dana"));
    for (const who of ["lee", undefined]) {
      expect(loadChatPlanFile("main", ws, as(who)).ok).toBe(false);
      expect(given("main", who)).toBe("[]");
      expect((await adoptChatPlanFile("main", "other", ws, as(who))).ok).toBe(false);
    }
    await saveChatPlanFile(planOf("Lees boat"), "main", ws, as("lee"));
    await saveChatPlanFile(planOf("Nobodys door"), "main", ws, as(undefined));
    expect(given("main", "dana")).toContain("Danas doctor");
    expect(given("main", "lee")).toContain("Lees boat");
    expect(given("main", undefined)).toContain("Nobodys door");
    expect(given("main", undefined)).not.toMatch(/Danas|Lees/u);
    expect((await adoptChatPlanFile("main", "next", ws, as("dana"))).ok).toBe(true);
    expect(given("next", "dana")).toContain("Danas doctor");
    expect(given("next", undefined)).toBe("[]");
  });

  it("keeps a proposal of plan mode with its person too", async () => {
    await saveChatPlanProposal("Call the doctor first.", "Danas doctor", "main", ws, as("dana"));
    expect(given("main", "dana")).toContain("Danas doctor");
    expect(given("main", undefined)).toBe("[]");
  });

  it("does not mix up two users whose names read the same in a file name", async () => {
    await saveChatPlanFile(planOf("First"), "main", ws, as("a@b"));
    expect(given("main", "a_b")).toBe("[]");
  });
});

describe("a plan of an earlier release", () => {
  it("is still used by a chat without --user where nobody used --user", async () => {
    const file = earlierPlan("main", "Nobodys door");
    expect(given("main", undefined)).toContain("Nobodys door"); // no chat is saved
    await saveChat("main", undefined);
    expect(given("main", undefined)).toContain("Nobodys door");
    expect(given("main", "lee")).toBe("[]");
    await saveChatPlanFile(planOf("A new door"), "main", ws, as(undefined));
    expect(readFileSync(file, "utf8")).toContain("A new door"); // at the place it always had
    expect(given("main", undefined)).toContain("A new door");
  });

  it("is its user's when only that user has the session, and the file stays where it is", async () => {
    const file = earlierPlan("main", "Danas doctor");
    await saveChat("main", "dana");
    const before = readFileSync(file, "utf8");
    expect(given("main", "dana")).toContain("Danas doctor");
    for (const who of ["lee", undefined]) expect(given("main", who)).toBe("[]");
    const refused = loadChatPlanFile("main", ws, as(undefined));
    expect(refused).toMatchObject({
      ok: false,
      missing: true,
      reason: expect.stringContaining(file),
    });
    await saveChatPlanFile(planOf("Nobodys door"), "main", ws, as(undefined));
    await saveChatPlanFile(planOf("Danas new doctor"), "main", ws, as("dana"));
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(given("main", undefined)).toContain("Nobodys door");
    expect(given("main", "dana")).toContain("Danas new doctor");
  });

  it.each<[string, readonly Person[]]>([
    ["a user and a chat without one", ["dana", undefined]],
    ["two users", ["dana", "lee"]],
  ])("is used by nobody when the session was that of %s", async (_who, people) => {
    const file = earlierPlan("main", "Danas doctor");
    for (const who of people) await saveChat("main", who);
    for (const who of ["dana", "lee", undefined]) expect(given("main", who)).toBe("[]");
    expect(existsSync(file)).toBe(true);
  });

  it.each<[string, () => void]>([
    ["is that of 1.9.3", indexOf193],
    [
      "is damaged",
      () => writeFileSync(path.join(ws, ".omega", "chat-sessions.v2", "index.json"), "{ half"),
    ],
    [
      "is not made yet, and the chats are in one file",
      () => {
        const store = path.join(ws, ".omega", "chat-sessions.v2");
        const records = readdirSync(path.join(store, "records")).map(
          (name) => JSON.parse(readFileSync(path.join(store, "records", name), "utf8")) as unknown,
        );
        rmSync(store, { recursive: true });
        writeFileSync(path.join(ws, ".omega", "chat-sessions.json"), JSON.stringify(records));
      },
    ],
  ])("is its user's when the index of the saved chats %s", async (_what, change) => {
    await saveChat("main", "dana");
    await saveChat("another", undefined);
    earlierPlan("main", "Danas doctor");
    change();
    for (const who of ["lee", undefined]) expect(given("main", who)).toBe("[]");
    expect(given("main", "dana")).toContain("Danas doctor");
  });

  it.each([
    ["my plan", "my-plan"],
    ["main", "Main"],
  ])(
    "is used by nobody when the sessions of two people, %s and %s, can have one file",
    async (hers, his) => {
      await saveChat(hers, "dana");
      await saveChat(his, "lee");
      earlierPlan(hers, "Danas doctor");
      expect([given(hers, "dana"), given(his, "lee"), given(hers, undefined)]).toEqual([
        "[]",
        "[]",
        "[]",
      ]);
    },
  );

  it.each<[string, string, string, boolean]>([
    ["of the user", "dana", "after", false],
    ["of the user, made before the plan", "dana", "before", true],
    ["by session, which does not tell of a user", "sessions:main", "after", true],
  ])("asks the receipts of an erase: %s", async (_what, requestedBy, when, isUsed) => {
    earlierPlan("main", "A doctor");
    const erasedAt = new Date(Date.now() + (when === "after" ? 1 : -1) * 3_600_000).toISOString();
    const receipts = path.join(ws, ".omega", "erase-receipts");
    mkdirSync(receipts, { recursive: true });
    const receipt = { kind: "chat-session", sessionId: "main", requestedBy, erasedAt };
    writeFileSync(path.join(receipts, "durable_run_1.json"), JSON.stringify(receipt));
    writeFileSync(path.join(receipts, "mem_1.json"), "{ half");
    await saveChat("main", undefined);
    expect(given("main", undefined).includes("A doctor")).toBe(isUsed);
    expect(given("main", "dana")).toBe("[]");
  });

  it("is its user's when the chats are saved in another place since", async () => {
    await saveChat("main", "dana");
    earlierPlan("main", "Danas doctor");
    const sessionStorePath = path.join(ws, "elsewhere", "chat-sessions.json");
    for (const userId of ["lee", undefined])
      expect(loadChatPlanFile("main", ws, { userId, sessionStorePath }).ok).toBe(false);
    expect(loadChatPlanFile("main", ws, { userId: "dana", sessionStorePath }).ok).toBe(true);
  });

  it("stays its user's when others open a chat of that name later", async () => {
    await saveChat("main", "dana");
    earlierPlan("main", "Danas doctor");
    await later(async () => {
      await saveChat("main", undefined);
      await saveChat("main", "lee");
    });
    for (const who of ["lee", undefined]) expect(given("main", who)).toBe("[]");
    expect(given("main", "dana")).toContain("Danas doctor");
  });

  it("is used by nobody when only a chat without --user was there and a user opens one later: the user can have had one before", async () => {
    await saveChat("main", undefined);
    earlierPlan("main", "Danas doctor");
    await later(async () => await saveChat("main", "dana"));
    for (const who of ["dana", "lee", undefined]) expect(given("main", who)).toBe("[]");
  });

  it("is used by nobody when its session is not saved any more and somebody in the folder uses --user", async () => {
    const file = earlierPlan("main", "Danas doctor");
    await saveChat("another", "dana");
    for (const who of ["dana", "lee", undefined]) expect(given("main", who)).toBe("[]");
    await saveChatPlanFile(planOf("Nobodys door"), "main", ws, as(undefined));
    expect(readFileSync(file, "utf8")).toContain("Danas doctor");
    expect(given("main", undefined)).toContain("Nobodys door");
  });

  it("is used by nobody when a saved chat cannot be read", async () => {
    await saveChat("main", undefined);
    earlierPlan("main", "Danas doctor");
    writeFileSync(path.join(ws, ".omega", "chat-sessions.v2", "records", "damaged.json"), "{ half");
    for (const who of ["dana", undefined]) expect(given("main", who)).toBe("[]");
  });
});
