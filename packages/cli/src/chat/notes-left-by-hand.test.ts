/**
 * Versions before 1.12.0 left no mark of the chats that they erased, so nothing is taken out by itself there. The upgrade page names
 * the commands with which a person does it. They are read from the page and run as they stand there.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileMemoryStore } from "@omega/core";
import { afterEach, expect, it } from "vitest";
import { memoryCommand } from "../memory-command.js";

const PAGE = new URL("../../../../docs/public-docs/help/upgrading.md", import.meta.url);
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** The commands of the page's part about this, without `omega memory`. */
function commandsOfPage(): string[][] {
  const part = readFileSync(PAGE, "utf8").split("### What erased chats left in memory\n")[1] ?? "";
  const block = /```bash\n([^`]*)```/u.exec(part.split("\n### ")[0]!)?.[1] ?? "";
  return block
    .trim()
    .split("\n")
    .map((line) => line.replace(/^omega memory /u, "").split(" "));
}

it("the commands of the upgrade page find and erase the notes of a chat that is gone, and of no other", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "omega-notes-by-hand-"));
  folders.push(folder);
  mkdirSync(path.join(folder, ".omega"));
  const file = path.join(folder, ".omega", "chat-memory.json");
  // As Omega names chats: the second form is that of a chat begun with `/new`.
  const kept = "chat-0a1b2c3d-0000-4000-8000-000000000001";
  const gone = `${kept}-0a1b2c3d-0000-4000-8000-000000000002`;
  const note = (sessionId: string, content: string, isOwn: boolean) =>
    new FileMemoryStore(file).put({
      ...{
        scope: "workspace",
        workspaceId: "shop",
        agentId: "omega-chat",
        content,
        importance: 0.3,
      },
      ...{ tags: ["task-outcome"], metadata: isOwn ? {} : { sessionId } },
      ...(isOwn ? { sessionId } : {}),
    });
  await note(gone, "sail to Oslo", false);
  await note(gone, "asked for a boat", true);
  await note(kept, "the shed is blue", false);
  const stored = async () => (await new FileMemoryStore(file).list()).map(({ content }) => content);
  const run = async (command: readonly string[]) => {
    const out: string[] = [];
    const args = command.map((word) =>
      word === "<id>" ? gone : word === ".omega/chat-memory.json" ? file : word,
    );
    const code = await memoryCommand(args, {
      stdout: { write: (text: string) => out.push(text) },
      stdin: (async function* () {})(),
    });
    return { code, out: out.join("") };
  };

  const [list, look, erase, ...more] = commandsOfPage();
  expect([list?.[0], look?.[0], erase?.[0], more.length]).toEqual(["list", "erase", "erase", 0]);
  const listed = await run(list!);
  expect(listed.code).toBe(0);
  for (const id of [gone, kept]) expect(listed.out).toContain(`"sessionId": "${id}"`);
  expect(await run(look!)).toMatchObject({
    code: 0,
    out: expect.stringMatching(/with 2 notes that memory kept of this chat.*nothing erased/su),
  });
  expect(await stored()).toHaveLength(3);
  expect((await run(erase!)).code).toBe(0);
  expect(await stored()).toEqual(["the shed is blue"]);
}, 60_000);
