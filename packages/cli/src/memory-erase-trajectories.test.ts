// `omega memory erase` takes the records of past turns out of their files: those of the erased user, or of the erased chats with
// `--transcripts`. Evidence class: deterministic fixtures through the public CLI entry (memoryCommand), with turns and chats
// written by the chat's own bridge and session store in temp folders. No model, no network. Made-up words.
import {
  appendFileSync,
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
import { type AgentSpec, FileMemoryStore } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { persistTranscript, resolveSessionRecord } from "./chat/session-controls.js";
import { ChatSessionStoreV2 } from "./chat/session-store-v2.js";
import {
  createTrajectDbBridge,
  defaultTrajectDbStorePath,
  type TrajectDbRemoteTransport,
} from "./chat/trajectdb-bridge.js";
import { memoryCommand } from "./memory-command.js";

const AGENT: AgentSpec = {
  ...{ id: "omega-chat", name: "Omega Chat" },
  ...{ instructions: "Chat.", model: "fixture" },
};
const ASKED = "where does the blue pangolin sleep";

/** While it is set, a file whose name begins with it cannot be replaced or removed, also not by root. */
const readOnly = vi.hoisted(() => ({ file: "" }));
/** Called once, right before a file of past turns is replaced. */
const between = vi.hoisted(() => ({ write: undefined as ((file: string) => void) | undefined }));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const renameSync = (from: string, to: string): void => {
    if (readOnly.file !== "" && path.basename(to).startsWith(readOnly.file))
      throw Object.assign(new Error("read-only file system"), { code: "EROFS" });
    const { write } = between;
    if (to.endsWith(".jsonl") && write !== undefined) {
      between.write = undefined;
      write(to);
    }
    real.renameSync(from, to);
  };
  const rmSync: typeof real.rmSync = (file, options) => {
    if (readOnly.file !== "" && path.basename(String(file)).startsWith(readOnly.file))
      throw Object.assign(new Error("read-only file system"), { code: "EROFS" });
    real.rmSync(file, options);
  };
  return { ...real, renameSync, rmSync, default: { ...real, renameSync, rmSync } };
});

let root = "",
  shop = "",
  shared = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-erase-past-turns-")));
  shop = path.join(root, "shop");
  mkdirSync(path.join(shop, ".omega"), { recursive: true });
  for (const [name, value] of Object.entries({
    ...{
      HOME: path.join(root, "home"),
      USERPROFILE: path.join(root, "home"),
      OMEGA_HOME: path.join(root, "omega"),
    },
    ...{ OMEGA_TRAJECTDB_AUTODETECT: "0", OMEGA_TRAJECTDB_URL: undefined },
    TRAJECTDB_URL: undefined,
  }))
    vi.stubEnv(name, value);
  vi.spyOn(process, "cwd").mockReturnValue(shop);
  shared = defaultTrajectDbStorePath(process.env);
});
afterEach(() => {
  readOnly.file = "";
  between.write = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const own = (user: string): string => defaultTrajectDbStorePath(process.env, user);
const bridge = (user?: string, more = {}) =>
  createTrajectDbBridge({
    ...{ workspaceRoot: shop, env: process.env, autoDetect: false },
    ...(user !== undefined ? { userId: user } : {}),
    ...more,
  });
const turn = (words: string, sessionId: string, user?: string, folder = shop) =>
  bridge(user, { workspaceRoot: folder }).recordTurn({
    ...{ workspace: folder, goal: `${ASKED} ${words}`, model: "fixture", sessionId },
    ...{ toolsUsed: ["shell"], status: "completed" },
  });
async function chat(name: string, user?: string, project = "shop"): Promise<void> {
  const file = path.join(shop, ".omega", "chat-sessions.json");
  const store = new ChatSessionStoreV2(file, { notify: () => undefined });
  const record = await resolveSessionRecord(store, AGENT, name, project, user);
  await persistTranscript(store, record.id, [
    { role: "user", content: `Hello from ${name} in ${project}.` },
    { role: "assistant", content: "Noted." },
  ]);
}
const remember = (ownerId: string, what = "A fact") =>
  new FileMemoryStore(path.join(shop, ".omega", "chat-memory.json")).put({
    ...{ scope: "user", ownerId, content: `${what} of ${ownerId}` },
    ...{ tags: [], importance: 0.5 },
  });
/** Every turn that is still in a file, by the words behind the question; also in what a stopped erase left. */
function left(): string[] {
  const folder = path.dirname(shared);
  return (readdirSync(folder, { recursive: true }) as string[])
    .filter((name) => name.includes(".jsonl"))
    .flatMap((name) => readFileSync(path.join(folder, name), "utf8").split("\n"))
    .flatMap((line) => /"goal":"([^"]*)"/u.exec(line)?.[1]?.replace(`${ASKED} `, "") ?? [])
    .sort();
}
async function erase(...args: string[]): Promise<{ code: number; text: string }> {
  let text = "";
  const write = (chunk: string | Uint8Array): boolean => ((text += String(chunk)), true);
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const at = (name: string): string => path.join(shop, ".omega", name);
  const files = ["--store", at("chat-memory.json"), "--receipt-dir", at("receipts")];
  if (args.includes("--transcripts")) files.push("--session-store", at("chat-sessions.json"));
  const code = await memoryCommand(["erase", ...args, ...files], {
    stdout: { write },
    stdin: (async function* () {})(),
  });
  return { code, text };
}
const json = async (...args: string[]) => {
  const { code, text } = await erase(...args, "--json");
  return { code, body: JSON.parse(text) as Record<string, unknown> };
};

describe("the records of past turns of an erased user", () => {
  it("are counted by a dry run, then gone from every file; those of others stay", async () => {
    await remember("dana");
    await turn("one", "s1", "dana");
    await turn("two", "s2", "dana");
    writeFileSync(shared, `${readFileSync(own("dana"), "utf8").split("\n")[0]!}\n`); // of a chat with one file for all
    await turn("lee", "s1", "lee");
    await turn("nobody", "s1");
    const preview = await erase("--user", "dana", "--dry-run");
    expect([preview.code, preview.text]).toEqual([
      0,
      expect.stringContaining("  3 records of past turns\n"),
    ]);
    expect((await json("--user", "dana", "--dry-run")).body).toMatchObject({
      trajectoriesMatched: 3,
      trajectoriesErased: 0,
    });
    expect(left()).toEqual(["lee", "nobody", "one", "one", "two"]);
    const { code, body } = await json("--user", "dana", "--blocks", "--transcripts");
    expect([code, body]).toEqual([
      0,
      expect.objectContaining({ trajectoriesMatched: 3, trajectoriesErased: 3 }),
    ]);
    for (const field of ["trajectoriesLeft", "pastTurnsMarked", "trajectoryFilesFailed"])
      expect(body).not.toHaveProperty(field);
    expect(left()).toEqual(["lee", "nobody"]);
    expect(existsSync(own("dana"))).toBe(false); // it has the name of the user
    expect(readFileSync(shared, "utf8")).not.toMatch(/dana|pangolin sleep one/u);
    expect(bridge("dana").listRecent(9)).toEqual([]);
    expect((await erase("--user", "dana")).code).toBe(1);
  });

  it("go when nothing else of the user is there, and the last line has nothing more to name", async () => {
    await turn("one", "s1", "dana");
    const { code, text } = await erase("--user", "dana", "--blocks", "--transcripts");
    expect([code, text]).toEqual([
      0,
      expect.stringContaining("  1 record of a past turn erased\n"),
    ]);
    expect(text.trimEnd().split("\n").at(-1)).toBe("not erased here: nothing");
    expect(left()).toEqual([]);
  });

  it("stay with --org-id: they name no org", async () => {
    await turn("one", "s1", "dana");
    await erase("--user", "dana", "--org-id", "acme");
    expect(left()).toEqual(["one"]);
  });

  it("keep a turn that another chat writes while the file is replaced", async () => {
    await turn("one", "s1");
    await turn("two", "s2");
    await chat("s1");
    const late = `${readFileSync(shared, "utf8").trim().split("\n")[1]!.replace("two", "late")}\n`;
    between.write = (file) => appendFileSync(file, late);
    expect((await erase("--sessions", "s1", "--transcripts")).code).toBe(0);
    expect(left()).toEqual(["late", "two"]);
  });

  it("make the erase end with 3 when their file cannot be changed: it is named, and no chat recalls them", async () => {
    await remember("dana");
    await turn("one", "s1", "dana");
    readOnly.file = "dana-";
    const { code, body } = await json("--user", "dana");
    expect([code, body]).toEqual([
      3,
      expect.objectContaining({
        ...{ trajectoriesMatched: 1, trajectoriesErased: 0 },
        ...{ trajectoriesLeft: 1, trajectoriesLeftIn: [own("dana")] },
        trajectoryFilesFailed: [{ file: own("dana"), code: "EROFS" }],
      }),
    ]);
    expect((await bridge("dana").recallForPrompt(ASKED)).hits).toEqual([]);
    const { text } = await erase("--user", "dana");
    expect(text).toContain(
      `the records of past turns in ${own("dana")} (it could not be changed: EROFS)`,
    );
    readOnly.file = "";
    expect((await erase("--user", "dana")).code).toBe(0);
    expect(left()).toEqual([]);
  });

  it("make it end with 3 when a file with some cannot be read, and the rest goes", async () => {
    await remember("dana");
    await turn("one", "s1", "dana");
    const beside = path.join(shop, ".omega", "trajectories.jsonl");
    mkdirSync(beside);
    const { code, body } = await json("--user", "dana");
    expect([code, body]).toEqual([
      3,
      expect.objectContaining({
        trajectoriesErased: 1,
        trajectoryFilesFailed: [{ file: beside, code: "not a file" }],
      }),
    ]);
    expect(left()).toEqual([]);
  });

  it("make it end with 3 for a damaged line that names the user, and not for one that does not", async () => {
    await remember("dana");
    await turn("one", "s1", "dana");
    await turn("two", "s1", "dana");
    const [first, second] = readFileSync(own("dana"), "utf8").trim().split("\n") as [
      string,
      string,
    ];
    const half = second.slice(1);
    writeFileSync(own("dana"), `${first}\n${half}\n`);
    const bad = await erase("--user", "dana");
    expect(bad.code).toBe(3);
    expect(bad.text).toContain(
      `line 1 of ${own("dana")}, which is damaged and still names what was erased`,
    );
    expect(readFileSync(own("dana"), "utf8")).toContain(half);
    writeFileSync(own("dana"), `${first}\n{"id":"trj-ha\n`);
    await remember("dana", "Another one");
    const { code, text } = await erase("--user", "dana");
    expect(code).toBe(0);
    expect(text).toContain(
      `line 1 of ${own("dana")}, which is damaged: nobody can tell whose it is`,
    );
  });

  it("are not given to a chat again by a server that has copies, not even to another user's", async () => {
    await turn("one", "s1", "dana");
    await turn("nobody", "s1");
    await chat("s1");
    const records = [shared, own("dana")].flatMap((file) =>
      readFileSync(file, "utf8").trim().split("\n"),
    );
    const copies = records.map((line) => JSON.parse(line) as { id: string; goal: string });
    const transport = {
      health: async () => true,
      ingest: async () => undefined,
      searchHybrid: async () =>
        copies.map(({ id, goal }) => ({ trace_id: id, preview: goal, rrf_score: 0.5 })),
    } as unknown as TrajectDbRemoteTransport;
    const found = async (user?: string) => {
      const one = bridge(user, { url: "http://127.0.0.1:1", transport });
      await one.probeAndConnect();
      return (await one.recallForPrompt(ASKED)).hits.map(({ record }) => record.goal);
    };
    expect(await found()).toEqual([`${ASKED} nobody`]);
    await erase("--user", "dana", "--transcripts");
    expect([await found(), await found("dana")]).toEqual([[`${ASKED} nobody`], []]);
    await erase("--sessions", "s1", "--transcripts");
    expect([await found(), await found("dana")]).toEqual([[], []]);
  });
});

describe("the records of past turns of erased chats", () => {
  it("go with a project's chats, not those of another folder, chat or user", async () => {
    await chat("s1");
    await chat("s2", "lee");
    await turn("mine", "s1");
    await turn("lees", "s2", "lee");
    await turn("other folder", "s1", undefined, path.join(root, "bakery"));
    await turn("other chat", "s9");
    await turn("other user", "s1", "dana");
    const { code, body } = await json("--workspace-id", "shop", "--transcripts", "--blocks");
    expect([code, body]).toEqual([0, expect.objectContaining({ trajectoriesErased: 2 })]);
    expect(left()).toEqual(["other chat", "other folder", "other user"]);
  });

  it("stay, and are named, when another project of the folder has a chat of the same name and user", async () => {
    await chat("main", undefined, "shop");
    await chat("main", undefined, "bakery");
    await turn("whose", "main");
    const { code, text } = await erase("--workspace-id", "shop", "--transcripts", "--blocks");
    expect(code).toBe(0);
    expect(text).toContain("that may be of these chats");
    expect(left()).toEqual(["whose"]);
    await erase("--workspace-id", "bakery", "--transcripts");
    expect(left()).toEqual([]);
  });

  it("stay without --transcripts, which erases no chat", async () => {
    await chat("s1");
    await turn("mine", "s1");
    await erase("--sessions", "s1");
    expect(left()).toEqual(["mine"]);
  });

  it("go with the line that an earlier version marked them with, which names the chat", async () => {
    await chat("s1", "dana");
    await turn("one", "s1", "dana");
    bridge("dana").markChatDeleted!("s1");
    await turn("lee", "s1", "lee");
    bridge("lee").markChatDeleted!("s1");
    writeFileSync(shared, readFileSync(own("dana"), "utf8") + readFileSync(own("lee"), "utf8"));
    await erase("--user", "dana", "--transcripts");
    const rest = readFileSync(shared, "utf8");
    expect(rest).not.toContain("dana");
    expect(rest).toContain('"deletedChat":{"sessionId":"s1"');
    expect(left()).toEqual(["lee", "lee"]);
  });
});
