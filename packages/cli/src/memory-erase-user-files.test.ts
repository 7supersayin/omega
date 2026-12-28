// `omega memory erase --user` also takes what a chat keeps of its user beside the memory records with a name: saved plans, and lines that an
// earlier release kept ("Remember ...") without saying whose they are. What stays is named. Files are written as the earlier releases wrote
// them, beside chats saved by the chat's own store. Temp folders, no model, made-up words.
import {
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
import { FileMemoryStore, type AgentSpec } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_PLAN_KIND, type ChatPlan } from "./chat-plan.js";
import { withChatUserMemory } from "./chat/chat-user-memory.js";
import {
  chatPlanFilePath,
  loadChatPlanFile,
  renderChatPlanMarkdown,
  saveChatPlanFile,
} from "./chat/plan-file.js";
import { persistTranscript, resolveSessionRecord } from "./chat/session-controls.js";
import { ChatSessionStoreV2 } from "./chat/session-store-v2.js";
import {
  FileScheduledTaskStore,
  resolveScheduledTaskStorePath,
  userScheduledTaskStore,
} from "./chat/scheduler-store.js";
import { type ScheduledTask, SchedulerService } from "./chat/scheduler.js";
import { memoryCommand } from "./memory-command.js";

const AGENT: AgentSpec = {
  id: "omega-chat",
  name: "Omega Chat",
  instructions: "Chat.",
  model: "fixture",
};
let ws = "";
beforeEach(() => {
  ws = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-erase-user-files-")));
  mkdirSync(path.join(ws, ".omega"));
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
const memoryFile = (): string => path.join(ws, ".omega", "chat-memory.json");
const sessions = (): string => path.join(ws, ".omega", "chat-sessions.json");
const as = (userId: Person) => ({ userId, sessionStorePath: sessions() });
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
    { role: "user", content: `Plan it, says ${user ?? "nobody"}.` },
    { role: "assistant", content: "Done." },
  ]);
}
function earlierPlan(session: string, goal: string): string {
  const file = chatPlanFilePath(session, ws);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, renderChatPlanMarkdown(planOf(goal)));
  return file;
}
/** A turn, and the line that a chat of an earlier release kept from it without a name. */
async function keptEarlier(
  line: string,
  run: string,
  user: Person,
): Promise<{ turn: string; line: string }> {
  const store = new FileMemoryStore(memoryFile());
  const place = { scope: "workspace", workspaceId: "shop", agentId: "omega-chat" } as const;
  const turn = await store.put({
    ...place,
    ...(user !== undefined ? { ownerId: user } : {}),
    content: `Turn ${run}`,
    tags: ["conversation"],
    importance: 0.3,
    metadata: { runId: run, turnRole: "user" },
  });
  const kept = await store.put({
    ...place,
    kind: "procedural",
    content: line,
    tags: ["convention", "learned"],
    importance: 0.8,
    metadata: { learned: true, via: "lead-in", sourceRunId: run },
  });
  return { turn: turn.id, line: kept.id };
}
const read = async (user: Person): Promise<string> =>
  (await withChatUserMemory(new FileMemoryStore(memoryFile()), user).list())
    .map(({ content }) => content)
    .join("\n");

async function erase(...args: string[]): Promise<{ code: number; text: string }> {
  let text = "";
  const write = (chunk: string | Uint8Array): boolean => ((text += String(chunk)), true);
  vi.spyOn(process.stderr, "write").mockImplementation(write as typeof process.stderr.write);
  const code = await memoryCommand(
    ["erase", ...args, "--store", memoryFile(), "--receipt-dir", path.join(ws, "receipts")],
    {
      stdout: { write },
      stdin: (async function* () {})(),
    },
  );
  return { code, text };
}

describe("a line that an earlier release kept from a user's chat", () => {
  it("is used by that user's chats only, and goes with an erase of the user, before the turn that says whose it is", async () => {
    const dana = await keptEarlier("my boat is called Swift", "run-1", "dana");
    await keptEarlier("the door code is on the board", "run-2", undefined);
    for (const who of ["lee", undefined]) expect(await read(who)).not.toContain("Swift");
    expect(await read("dana")).toContain("Swift");
    const real = FileMemoryStore.prototype.delete;
    const asked: string[] = [];
    vi.spyOn(FileMemoryStore.prototype, "delete").mockImplementation(async function (
      this: FileMemoryStore,
      ...given
    ) {
      asked.push(given[0]);
      return await real.apply(this, given);
    });
    expect((await erase("--user", "dana")).code).toBe(0);
    expect(asked).toEqual([dana.line, dana.turn]);
    expect(await read(undefined)).toContain("door code");
    expect(await read(undefined)).not.toContain("Swift");
  });

  it("is used by nobody when its turn is gone and somebody has a user, and the erase says that it stays", async () => {
    const dana = await keptEarlier("my boat is called Swift", "run-1", "dana");
    await keptEarlier("the door code is on the board", "run-2", undefined);
    await keptEarlier("my cat is called Ink", "run-3", "dana");
    await new FileMemoryStore(memoryFile()).delete(dana.turn);
    for (const who of ["dana", "lee", undefined]) expect(await read(who)).not.toContain("Swift");
    expect(await read(undefined)).toContain("door code");
    const { text } = await erase("--user", "dana");
    expect(text).toContain(
      'still stored: 1 line that a chat kept ("Remember ...") and that does not say who said it',
    );
    expect(text).not.toContain("Swift");
  });

  it("stays in use where nobody has a user, also when its turn is gone", async () => {
    const { turn } = await keptEarlier("the door code is on the board", "run-2", undefined);
    await new FileMemoryStore(memoryFile()).delete(turn);
    expect(await read(undefined)).toContain("door code");
  });
});

describe("a lesson that a dream of an earlier release made of such lines", () => {
  /** Without a name, as those dreams saved it; it names the lines it was made of. */
  async function lesson(content: string, ...sources: readonly string[]): Promise<string> {
    const made = await new FileMemoryStore(memoryFile()).put({
      ...{ scope: "workspace", workspaceId: "shop", agentId: "omega-chat" },
      ...{ kind: "procedural", content, tags: ["dream-lesson"], importance: 0.8 },
      metadata: { consolidatedFrom: [...sources] },
    } as Parameters<FileMemoryStore["put"]>[0]);
    return made.id;
  }

  it("is used by the user of the lines only, and one of two users' lines by nobody", async () => {
    const dana = [
      await keptEarlier("my boat is Swift", "run-1", "dana"),
      await keptEarlier("my cat is Ink", "run-2", "dana"),
    ];
    const lee = await keptEarlier("my shed is green", "run-3", "lee");
    const nobody = [
      await keptEarlier("the door is blue", "run-4", undefined),
      await keptEarlier("the gate is low", "run-5", undefined),
    ];
    const hers = await lesson("LESSON-HERS", ...dana.map(({ line }) => line));
    await lesson("LESSON-MIXED", dana[0]!.line, lee.line);
    await lesson("LESSON-NOBODYS", ...nobody.map(({ line }) => line));
    await lesson("LESSON-OF-LESSON", hers);
    const lessons = async (who: Person): Promise<string[]> =>
      [...(await read(who)).matchAll(/LESSON-[A-Z-]+/gu)].map(([word]) => word).sort();
    expect(await lessons("dana")).toEqual(["LESSON-HERS", "LESSON-NOBODYS", "LESSON-OF-LESSON"]);
    for (const who of ["lee", undefined]) expect(await lessons(who)).toEqual(["LESSON-NOBODYS"]);
  });

  it("goes with an erase of any user whose line it holds, before the line", async () => {
    const dana = await keptEarlier("my boat is Swift", "run-1", "dana");
    const lee = await keptEarlier("my shed is green", "run-3", "lee");
    const mixed = await lesson("LESSON-MIXED", dana.line, lee.line);
    const real = FileMemoryStore.prototype.delete;
    const asked: string[] = [];
    vi.spyOn(FileMemoryStore.prototype, "delete").mockImplementation(async function (
      this: FileMemoryStore,
      ...given
    ) {
      asked.push(given[0]);
      return await real.apply(this, given);
    });
    await erase("--user", "dana");
    expect(asked).toEqual([mixed, dana.line, dana.turn]);
    expect(await read("lee")).toContain("my shed is green");
  });

  it("is used by nobody when a line of it is gone and somebody has a user, and by everybody as before where nobody has", async () => {
    const lines = [
      await keptEarlier("the door is blue", "run-4", undefined),
      await keptEarlier("the gate is low", "run-5", undefined),
    ];
    await lesson("LESSON-NOBODYS", ...lines.map(({ line }) => line));
    await new FileMemoryStore(memoryFile()).delete(lines[0]!.line);
    expect(await read(undefined)).toContain("LESSON-NOBODYS");
    await keptEarlier("my boat is Swift", "run-1", "dana");
    for (const who of ["dana", undefined]) expect(await read(who)).not.toContain("LESSON-NOBODYS");
  });
});

describe("the saved plans of a user", () => {
  it("go with the user's chats, also one of an earlier release, and nobody is given it afterwards", async () => {
    await saveChat("main", "dana");
    await saveChat("door", undefined);
    const earlier = earlierPlan("main", "Danas doctor");
    const own = (await saveChatPlanFile(planOf("Danas boat"), "boat", ws, as("dana")))!;
    const nobodys = (await saveChatPlanFile(planOf("Nobodys door"), "door", ws, as(undefined)))!;
    const lees = (await saveChatPlanFile(planOf("Lees garden"), "main", ws, as("lee")))!;
    const { code, text } = await erase(
      "--user",
      "dana",
      "--transcripts",
      "--session-store",
      sessions(),
    );
    expect(code).toBe(0);
    expect(text).toContain("2 of 2 saved plans erased");
    expect([earlier, own, nobodys, lees].map((file) => existsSync(file))).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(loadChatPlanFile("main", ws, as(undefined)).ok).toBe(false);
  });

  it("are named when they stay: without --transcripts, and when nothing says who made one", async () => {
    await saveChat("main", "dana");
    await saveChat("shared", "dana");
    await saveChat("shared", undefined);
    const mine = earlierPlan("main", "Danas doctor");
    const shared = earlierPlan("shared", "Somebodys secret");
    await keptEarlier("my boat is called Swift", "run-1", "dana");
    const { text } = await erase("--user", "dana", "--session-store", sessions());
    expect(text).toContain(
      "still stored: 1 saved plan of this user (add --transcripts to erase it)",
    );
    expect(text).toContain(
      `still stored: ${path.relative(ws, shared)}, a plan that can be this user's`,
    );
    expect(text).not.toContain("secret");
    expect(existsSync(mine) && existsSync(shared)).toBe(true);
    const json = JSON.parse(
      (await erase("--user", "dana", "--transcripts", "--session-store", sessions(), "--json"))
        .text,
    ) as object;
    expect(json).toMatchObject({ plansErased: 1, plansUnclear: [path.relative(ws, shared)] });
    expect([existsSync(mine), existsSync(shared)]).toEqual([false, true]);
  });

  it("are only listed by a dry run", async () => {
    await saveChat("main", "dana");
    const file = earlierPlan("main", "Danas doctor");
    const { text } = await erase(
      "--user",
      "dana",
      "--transcripts",
      "--session-store",
      sessions(),
      "--dry-run",
    );
    expect(text).toContain(`plan ${path.relative(ws, file)}`);
    expect(existsSync(file)).toBe(true);
  });
});

it("takes the plan of a user whose chat 1.9.3 saved, whoever opened a chat of that name since", async () => {
  await saveChat("main", "dana");
  const file = earlierPlan("main", "Danas doctor");
  await later(async () => await saveChat("main", undefined));
  indexOf193();
  const { text } = await erase("--user", "dana", "--transcripts", "--session-store", sessions());
  expect(text).toContain("1 of 1 saved plan erased");
  expect(existsSync(file)).toBe(false);
});

it("takes the plan of the project whose chats --session-store names, not that of the current folder", async () => {
  const here = ws;
  const nobodys = earlierPlan("main", "Nobodys door");
  ws = path.join(here, "other");
  await saveChat("main", "dana");
  const danas = earlierPlan("main", "Danas doctor");
  const store = sessions();
  ws = here;
  const { text } = await erase("--user", "dana", "--transcripts", "--session-store", store);
  expect(text).toContain("1 of 1 saved plan erased");
  expect([existsSync(nobodys), existsSync(danas)]).toEqual([true, false]);
});

it("names what is still stored of the user also when no record matches", async () => {
  await saveChat("main", "dana");
  const file = earlierPlan("main", "Danas doctor");
  const { code, text } = await erase("--user", "dana", "--session-store", sessions());
  expect(code).toBe(1);
  expect(text).toContain("0 records erased");
  expect(text).toContain(
    "Still stored: 1 saved plan of this user (add --transcripts to erase it).",
  );
  expect(existsSync(file)).toBe(true);
});

it("keeps a line nobody can name from every chat also after the last user is erased", async () => {
  const lost = await keptEarlier("my boat is called Swift", "run-1", "dana");
  await new FileMemoryStore(memoryFile()).delete(lost.turn); // as an erase by an earlier release
  await keptEarlier("my door is red", "run-2", "dana");
  expect(await read(undefined)).not.toContain("Swift");
  expect((await erase("--user", "dana")).text).toContain("still stored: 1 line that a chat kept");
  for (const who of ["dana", undefined]) expect(await read(who)).not.toContain("Swift");
  const [left] = await new FileMemoryStore(memoryFile()).list();
  expect(left).toMatchObject({ id: lost.line, metadata: { learned: true, saidBy: "?" } });
});

describe("the scheduled tasks of a user", () => {
  const NOW = 1_000;
  const file = (): string => resolveScheduledTaskStorePath(ws);
  /** What a chat of `user` that has just started works with. */
  const open = (user: Person, run: (task: ScheduledTask) => void = () => undefined, now = NOW) =>
    new SchedulerService({
      ...{ now: () => now, run },
      store: userScheduledTaskStore(new FileScheduledTaskStore(file()), user),
    });
  const later = (prompt: string) =>
    ({ prompt, trigger: { kind: "once", at: NOW + 60_000 } }) as const;
  const stored = (): string[] =>
    (JSON.parse(readFileSync(file(), "utf8")) as ScheduledTask[]).map(({ prompt }) => prompt);
  const seed = (): void => {
    open("dana").add(later("feed my dog Biscuit"));
    open("lee").add(later("water the Pepper plant"));
    open(undefined).add(later("calibrate the Compass"));
  };
  const OTHERS = ["water the Pepper plant", "calibrate the Compass"];
  const eraseChats = (...args: string[]) =>
    erase("--user", "dana", "--transcripts", "--session-store", sessions(), ...args);

  it("go with the user's chats, those of others and of nobody stay, and no text of one is shown", async () => {
    await keptEarlier("my boat is called Swift", "run-1", "dana");
    seed();
    const { code, text } = await eraseChats("--blocks");
    expect(code).toBe(0);
    expect(text).toContain("  1 scheduled task erased\n");
    expect(text).not.toContain("Biscuit");
    expect(stored()).toEqual(OTHERS);
  });

  it("go also when nothing else of the user is there, and are counted with --json", async () => {
    seed();
    const { code, text } = await eraseChats("--json");
    expect([code, JSON.parse(text)]).toEqual([
      0,
      expect.objectContaining({ scheduledTasksMatched: 1, scheduledTasksErased: 1 }),
    ]);
    expect(stored()).toEqual(OTHERS);
    expect((await eraseChats()).code).toBe(1);
  });

  it("are only counted by a dry run, and stay without --transcripts, which says so", async () => {
    await keptEarlier("my boat is called Swift", "run-1", "dana");
    seed();
    const before = readFileSync(file(), "utf8");
    expect((await eraseChats("--dry-run")).text).toContain("  1 scheduled task\n");
    expect(JSON.parse((await eraseChats("--dry-run", "--json")).text)).toMatchObject({
      scheduledTasksMatched: 1,
      scheduledTasksErased: 0,
    });
    expect((await erase("--user", "dana")).text).toContain(
      "still stored: 1 scheduled task of this user (add --transcripts to erase it)",
    );
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  it("are not written back, listed or run by a chat that was open, which keeps what it adds afterwards", async () => {
    seed();
    const ran: string[] = [];
    const danas = open("dana", ({ prompt }) => void ran.push(prompt), NOW + 60_000);
    const cancels = open("dana");
    await eraseChats();
    danas.tick();
    expect(ran).toEqual(["calibrate the Compass"]);
    danas.add(later("a new one"));
    cancels.cancel(cancels.list().find(({ prompt }) => prompt.includes("Compass"))!.id);
    expect(stored().sort()).toEqual([...OTHERS, "a new one"].sort());
    for (const chat of [danas, cancels])
      expect(chat.list().map(({ prompt }) => prompt)).not.toContain("feed my dog Biscuit");
  });

  it("go also when Omega cannot use one, and an entry that says nothing of a user stays", async () => {
    mkdirSync(path.dirname(file()), { recursive: true });
    const far = { id: "far", prompt: "far", trigger: { kind: "once", at: 9e15 } };
    writeFileSync(file(), JSON.stringify([{ ...far, userId: "dana" }, far, null]));
    expect((await eraseChats()).text).toContain("  1 scheduled task erased\n");
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual([far, null]);
  });

  it("make the erase end with 3 when their file cannot be read or changed, and it is named", async () => {
    await keptEarlier("my boat is called Swift", "run-1", "dana");
    mkdirSync(path.dirname(file()), { recursive: true });
    writeFileSync(file(), '[{"userId":"dana"');
    const broken = await eraseChats();
    expect(broken.code).toBe(3);
    expect(broken.text).toContain(
      `the scheduled tasks in ${path.relative(ws, file())} could not be erased (not valid JSON)`,
    );
    expect(readFileSync(file(), "utf8")).toBe('[{"userId":"dana"');
    rmSync(file());
    seed();
    mkdirSync(`${file()}.lock`); // as a chat has it that writes and does not end
    const { code, text } = await eraseChats("--json");
    expect([code, JSON.parse(text)]).toEqual([
      3,
      expect.objectContaining({
        scheduledTasksMatched: 1,
        scheduledTasksErased: 0,
        scheduledTasksFailed: [{ file: path.relative(ws, file()), code: expect.any(String) }],
      }),
    ]);
    expect(stored()).toHaveLength(3);
  }, 30_000);

  it("are written again by an open chat when the whole file is gone, as before", () => {
    const danas = open("dana");
    danas.add(later("one"));
    rmSync(file());
    danas.add(later("two"));
    expect(stored()).toEqual(["one", "two"]);
    writeFileSync(file(), "{ broken");
    danas.add(later("three"));
    expect(stored()).toEqual(["one", "two", "three"]);
  });
});
