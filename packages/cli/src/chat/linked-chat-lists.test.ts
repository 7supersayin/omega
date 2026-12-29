import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentSpec } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryEraseCommand } from "../memory-erase-command.js";
import { projectArchiveCommand } from "../project-archive.js";
import { runsCommand } from "../runs-command.js";
import { ownChatFiles, ChatSessionStoreV2 } from "./session-store-v2.js";
import { peekChatSessions } from "./session-controls.js";
import { savedChats } from "./plan-user.js";

/** A cloned project can bring a link to the chats of another project. Nothing behind it is listed, exported or opened. */

const AGENT = {
  id: "a",
  name: "A",
  instructions: "x",
  model: "echo",
  tools: [],
} as unknown as AgentSpec;
const WORDS = "the plans of the other project";
let top: string;
let other: string;
let project: string;
let record: string;

beforeEach(async () => {
  top = mkdtempSync(path.join(tmpdir(), "omega-linked-lists-"));
  other = path.join(top, "other");
  project = path.join(top, "project");
  vi.stubEnv("HOME", top);
  vi.stubEnv("OMEGA_HOME", path.join(top, "home"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  mkdirSync(path.join(other, ".omega"), { recursive: true });
  mkdirSync(project);
  await save(path.join(other, ".omega", "chat-sessions.json"), "secret-chat", WORDS);
  record = (await ownChatFiles(path.join(other, ".omega", "chat-sessions.json"))).names[0]!;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(top, { recursive: true, force: true });
});

const save = (store: string, chatSessionId: string, content: string) =>
  new ChatSessionStoreV2(store).create({
    agent: AGENT,
    input: { input: "", sessionId: chatSessionId, workspaceId: "p" },
    metadata: { chatSessionId, projectId: "p", transcript: [{ role: "user", content }] },
  });

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=n", "-c", "user.email=a@b.c", ...args], {
    cwd: project,
    stdio: "ignore",
  });

/** Links in the project's `.omega` to the other one, by what they lead to. */
const KINDS: Readonly<Record<string, () => void>> = {
  "the whole .omega": () => link("../other/.omega", ".omega"),
  "the folder of the chats": () =>
    link("../../other/.omega/chat-sessions.v2", ".omega/chat-sessions.v2"),
  "the records": () =>
    link("../../../other/.omega/chat-sessions.v2/records", ".omega/chat-sessions.v2/records"),
  "one record": () =>
    link(
      `../../../../other/.omega/chat-sessions.v2/records/${record}`,
      `.omega/chat-sessions.v2/records/${record}`,
    ),
  "the file of an earlier release": () => {
    const saved = readFileSync(path.join(other, ".omega/chat-sessions.v2/records", record), "utf8");
    writeFileSync(path.join(other, "old.json"), `[${saved}]`);
    link("../../other/old.json", ".omega/chat-sessions.json");
  },
};
function link(target: string, at: string): void {
  mkdirSync(path.dirname(path.join(project, at)), { recursive: true });
  symlinkSync(target, path.join(project, at));
}

/** Everything that the lists, the archive and the store show of the project's chats. */
async function shown(): Promise<string> {
  let said = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => ((said += String(text)), true));
  await runsCommand(["list", "--run-store", path.join(project, ".omega", "runs.json")]);
  vi.mocked(process.stdout.write).mockRestore();
  await projectArchiveCommand(["export", "out.json"], { cwd: project, print: () => undefined });
  said += readFileSync(path.join(project, "out.json"), "utf8");
  said += JSON.stringify(await peekChatSessions([], project));
  const store = new ChatSessionStoreV2(path.join(project, ".omega", "chat-sessions.json"));
  said += JSON.stringify(await store.list().catch(() => []));
  said += JSON.stringify(await store.get(record.replace(/\.json$/u, "")).catch(() => undefined));
  return said;
}
const stderr = (): string =>
  vi
    .mocked(process.stderr.write)
    .mock.calls.map(([text]) => String(text))
    .join("");

describe.skipIf(process.platform === "win32")("chats behind a link", () => {
  it.each(Object.keys(KINDS))(
    "%s: a link that came with the project shows nothing, and that is said",
    async (kind) => {
      git("init", "-q");
      KINDS[kind]!();
      git("add", "-f", "-A", ".");
      git("commit", "-qm", "c");
      const said = await shown();
      expect(said).not.toContain(WORDS);
      expect(said).not.toContain("secret-chat");
      expect(stderr()).toContain("omega permissions trust-directory trusted");
      expect(stderr()).toContain("Some saved chats are not in the archive");
    },
  );

  it.each(Object.keys(KINDS))("%s: a person's own link is followed, as before", async (kind) => {
    git("init", "-q");
    KINDS[kind]!();
    expect(await shown()).toContain(WORDS);
    expect(stderr()).not.toContain("not in the archive");
  });

  it.each([
    ["came with the project", true],
    ["is the person's own", false],
  ])(
    "an erase takes no saved chat behind a link that %s, and says that it stays",
    async (_whose, isTracked) => {
      git("init", "-q");
      KINDS["one record"]!();
      if (isTracked) {
        git("add", "-f", "-A", ".");
        git("commit", "-qm", "c");
      }
      const store = path.join(project, ".omega", "chat-sessions.json");
      await save(store, "own-chat", "our own words");
      const erase = async (
        ...more: string[]
      ): Promise<{ code: number; stdout: string; stderr: string }> => {
        let stdout = "";
        let stderr = "";
        const code = await memoryEraseCommand(
          [
            ...["--store", path.join(project, "memory.json"), "--session-store", store],
            ...["--receipt-dir", path.join(project, "receipts"), "--transcripts", ...more],
          ],
          {
            stdout: { write: (text: string) => ((stdout += text), true) },
            stderr: { write: (text: string) => ((stderr += text), true) },
          } as never,
        );
        return { code, stdout, stderr };
      };
      const line = `Not looked at: ${path.join("chat-sessions.v2", "records", record)} is a symbolic link`;
      const none = await erase("--sessions", "secret-chat", "--dry-run");
      expect(none.code).toBe(1);
      expect(none.stderr).toContain(line);
      const json = await erase("--sessions", "own-chat", "--dry-run", "--json");
      expect(JSON.parse(json.stdout)).toMatchObject({
        sessionsMatched: 1,
        linkedChatFiles: [path.join("chat-sessions.v2", "records", record)],
      });
      const real = await erase("--sessions", "own-chat,secret-chat");
      expect(real.code).toBe(0);
      expect(real.stderr).toContain(line);
      expect(real.stdout).not.toContain("secret-chat:");
      expect(
        readFileSync(path.join(other, ".omega/chat-sessions.v2/records", record), "utf8"),
      ).toContain(WORDS);
      expect(
        lstatSync(path.join(project, ".omega/chat-sessions.v2/records", record)).isSymbolicLink(),
      ).toBe(true);
    },
  );

  it("the project's own chats beside a linked record are listed", async () => {
    git("init", "-q");
    KINDS["one record"]!();
    git("add", "-f", "-A", ".");
    git("commit", "-qm", "c");
    await save(path.join(project, ".omega", "chat-sessions.json"), "own-chat", "our own words");
    const said = await shown();
    expect(said).toContain("own-chat");
    expect(said).toContain("our own words");
    expect(said).not.toContain(WORDS);
  });
});

describe.skipIf(process.platform === "win32")("whose an old plan is (plan-user.ts)", () => {
  const sessions = () => savedChats(project)?.map(({ sessionId }) => sessionId);

  it.each(Object.keys(KINDS))("%s: a link that came with the project is no answer", (kind) => {
    git("init", "-q");
    KINDS[kind]!();
    git("add", "-f", "-A", ".");
    git("commit", "-qm", "c");
    expect(sessions()).toBeUndefined();
  });

  it.each(Object.keys(KINDS))("%s: a person's own link is followed", (kind) => {
    git("init", "-q");
    KINDS[kind]!();
    expect(sessions()).toEqual(["secret-chat"]);
  });

  it("a pipe in the place of a saved chat is not read", () => {
    const records = path.join(project, ".omega/chat-sessions.v2/records");
    mkdirSync(records, { recursive: true });
    execFileSync("mkfifo", [path.join(records, "chat.json")]);
    expect(sessions()).toBeUndefined();
  });
});
