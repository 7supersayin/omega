// Whose a shared page or an offloaded run is: each names its user, or says that its chat had none. An entry of an earlier release says
// neither; the saved chats of its session tell, and where they do not, no chat lists it. Temp folders, no model, made-up words.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentSpec, Message } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryCommand } from "../memory-command.js";
import { persistTranscript, resolveSessionRecord } from "./session-controls.js";
import { sessionEntryRule } from "./session-entry-user.js";
import { ChatSessionStoreV2 } from "./session-store-v2.js";
import { createShareSlashCommand } from "./share-surface.js";

const AGENT: AgentSpec = {
  id: "omega-chat",
  name: "Omega Chat",
  instructions: "Chat.",
  model: "fixture",
};
let ws = "";
beforeEach(() => {
  ws = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-session-entry-")));
  mkdirSync(path.join(ws, ".omega"));
  vi.stubEnv("OMEGA_HOME", path.join(ws, "home"));
  vi.stubEnv("OMEGA_TRAJECTDB_AUTODETECT", "0");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(ws, { recursive: true, force: true });
});

type Person = string | undefined;
const sessions = (): string => path.join(ws, ".omega", "chat-sessions.json");
const sharesIndex = (): string => path.join(ws, ".omega", "shares", "index.json");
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
    { role: "user", content: "Share it." },
    { role: "assistant", content: "Done." },
  ]);
}
/** Types `/share ...` in the chat of this person. */
async function share(who: Person, line: string, session = "main"): Promise<string> {
  let text = "";
  const history: Message[] = [
    { role: "user", content: `Notes of ${who ?? "nobody"}` },
    { role: "assistant", content: "Written." },
  ];
  const command = createShareSlashCommand({
    io: { stdout: { write: (chunk: string) => ((text += chunk), true) } },
    ...{ json: false, workspaceRoot: ws, sessionStorePath: sessions() },
    ...(who !== undefined ? { userId: who } : {}),
    getSessionId: () => session,
    getHistory: () => history,
    getDeliverable: () => undefined,
  } as unknown as Parameters<typeof createShareSlashCommand>[0]);
  await command.run(line, undefined as never);
  return text;
}
const idOf = (): string =>
  readdirSync(path.join(ws, ".omega", "shares"))
    .find((name) => name.endsWith(".html"))!
    .replace(".html", "");
/** The index as an earlier release wrote it: no entry says whose it is. */
function forgetOwners(): void {
  const strip = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(strip)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => key !== "ownerId")
              .map(([key, inner]) => [key, strip(inner)]),
          )
        : value;
  writeFileSync(
    sharesIndex(),
    JSON.stringify(strip(JSON.parse(readFileSync(sharesIndex(), "utf8")))),
  );
}

describe("the rule for an entry", () => {
  const answer = (entry: object, who: Person): string =>
    sessionEntryRule(ws, { userId: who, sessionStorePath: sessions() })({
      sessionId: "main",
      ...entry,
    });

  it("takes the user it names, and `null` for a chat without one", () => {
    expect([
      answer({ ownerId: "dana" }, "dana"),
      answer({ ownerId: "dana" }, "lee"),
      answer({ ownerId: "dana" }, undefined),
    ]).toEqual(["yes", "no", "no"]);
    expect([answer({ ownerId: null }, "dana"), answer({ ownerId: null }, undefined)]).toEqual([
      "yes",
      "yes",
    ]);
  });

  it.each<[string, readonly Person[], readonly string[]]>([
    ["only dana had the session", ["dana"], ["yes", "no", "no"]],
    ["only a chat without a user had it", [undefined], ["yes", "yes", "yes"]],
    ["dana and lee had it", ["dana", "lee"], ["unclear", "unclear", "unclear"]],
    [
      "dana and a chat without a user had it",
      ["dana", undefined],
      ["unclear", "unclear", "unclear"],
    ],
  ])("asks the saved chats for an earlier one: %s", async (_why, people, expected) => {
    for (const who of people) await saveChat("main", who);
    expect(["dana", "lee", undefined].map((who) => answer({}, who))).toEqual(expected);
  });

  it("asks the records where the index is that of 1.9.3, and does not count a chat that began after the entry", async () => {
    await saveChat("main", "dana");
    indexOf193();
    const createdAt = new Date().toISOString();
    expect(["dana", "lee", undefined].map((who) => answer({ createdAt }, who))).toEqual([
      "yes",
      "no",
      "no",
    ]);
    await later(async () => await saveChat("main", undefined));
    expect(["dana", undefined].map((who) => answer({ createdAt }, who))).toEqual(["yes", "no"]);
    expect(answer({}, "dana")).toBe("unclear"); // it does not say when it was made
  });

  it("leaves an earlier one of a session that is not saved to nobody where somebody has a user, and to everybody where nobody has", async () => {
    await saveChat("another", undefined);
    expect(answer({}, undefined)).toBe("yes");
    await saveChat("third", "dana");
    for (const who of ["dana", undefined]) expect(answer({}, who)).toBe("unclear");
  });
});

describe("/share in a project that several people use", () => {
  it("lists and takes back a page only in the chats of the user who made it", async () => {
    await share("dana", "/share");
    const id = idOf();
    for (const who of ["lee", undefined]) {
      const list = await share(who, "/share list");
      expect(list).toContain("There are no pages of your chats.");
      expect(list).not.toContain(id);
      expect(await share(who, `/share revoke ${id}`)).toContain(`No share ${id}`);
    }
    expect(await share("dana", "/share list")).toContain(id);
    expect(await share("dana", `/share revoke ${id}`)).toContain(`revoked ${id}`);
  });

  it("does not list an earlier page that can be another user's, says so without its id, and still takes it back", async () => {
    await saveChat("main", "dana");
    await saveChat("main", undefined);
    await share("dana", "/share");
    const id = idOf();
    forgetOwners();
    const list = await share(undefined, "/share list");
    expect(list).toContain(
      "1 more shared page of an earlier release can be from a chat with --user",
    );
    expect(list).not.toContain(id);
    expect(await share(undefined, `/share revoke ${id}`)).toContain(`revoked ${id}`);
  });

  it("lists what it always listed where nobody uses --user", async () => {
    await saveChat("main", undefined);
    await share(undefined, "/share");
    forgetOwners();
    const list = await share(undefined, "/share list");
    expect(list).toContain(idOf());
    expect(list).not.toContain("earlier release");
  });
});

it("an erase of the user names the pages that stay, and leaves them", async () => {
  await share("dana", "/share");
  await share(undefined, "/share", "other");
  vi.spyOn(process, "cwd").mockReturnValue(ws);
  await saveChat("main", "dana");
  let text = "";
  await memoryCommand(
    [
      "erase",
      "--user",
      "dana",
      "--transcripts",
      "--session-store",
      sessions(),
      "--store",
      path.join(ws, ".omega", "chat-memory.json"),
      "--receipt-dir",
      path.join(ws, "receipts"),
    ],
    {
      stdout: { write: (chunk: string) => (text += chunk) },
      stdin: (async function* () {})(),
    },
  );
  expect(text).toContain("still stored: 1 shared page that is this user's or can be");
  expect(existsSync(sharesIndex())).toBe(true);
});
