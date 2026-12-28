/** A project can hold a file whose name a terminal would act on. The line chat writes such a name out, on one line. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type Message } from "@omega/core";
import { afterAll, describe, expect, it } from "vitest";
import { formatBackgroundArtifact, type ChatBackgroundTask } from "./background-tasks.js";
import { chatCompletionFileCheck } from "./completion-contract-surface.js";
import {
  buildWorkspaceMap,
  formatWorkspaceMap,
  handleListCommand,
  handlePinCommand,
} from "./context-files.js";
import { formatRecentEditDiffs } from "./diff-surface.js";
import { createEditHistorySlashCommands } from "./edit-history-surface.js";
import { createRewindCheckpointStore } from "./rewind-checkpoints.js";
import { createRewindSlashCommand } from "./rewind-surface.js";
import { renderChatStatusline } from "./statusline.js";
import type { ChatEditDelta } from "./types.js";

/** A control character, a line break and a mark that turns the reading direction. */
const NAME = "a\u001b[2Jb\nc\u202ed.txt";
const SHOWN = "a\\u001b[2Jb\\u000ac\\u202ed.txt";
const MARKED = "c\u202ed.txt";

const folders: string[] = [];
function folder(...files: readonly string[]): string {
  const root = mkdtempSync(path.join(tmpdir(), "omega-printed-names-"));
  folders.push(root);
  for (const file of files) writeFileSync(path.join(root, file), "after");
  return root;
}
afterAll(() => {
  for (const root of folders) rmSync(root, { recursive: true, force: true });
});

function output() {
  const parts: string[] = [];
  const stdout = { write: (text: string) => parts.push(text) > 0 };
  return { io: { stdout }, text: () => parts.join("") };
}

function expectWrittenOut(text: string, shown = SHOWN): void {
  expect(text).toContain(shown);
  expect(text).not.toMatch(/[\u001b\u202e]/u);
  expect(text).not.toContain("b\nc");
}

describe("names that a command only repeats", () => {
  it("/diff", () => {
    const deltas = [{ path: NAME, before: null, after: "text" }];
    expectWrittenOut(formatRecentEditDiffs(deltas, false, false));
    expectWrittenOut(formatRecentEditDiffs(deltas, false, false, undefined, NAME));
    expectWrittenOut(formatRecentEditDiffs(deltas, false, false, undefined, "other.txt"));
  });

  it("the merges of a background task", () => {
    const edits = [{ path: NAME, action: "created", removedLines: 0, addedLines: 1 }];
    const mergeReceipts = [{ id: "merge-1", turn: 1, status: "applied", edits }];
    const artifact = { id: "artifact-1", agent: "coder", task: "t", result: "done", mergeReceipts };
    const task = { id: "bg-1", status: "done", artifact };
    expectWrittenOut(formatBackgroundArtifact(task as unknown as ChatBackgroundTask, false));
  });

  it("the branch in the status line", () => {
    const line = renderChatStatusline({
      sessionId: "chat-1",
      projectId: "omega",
      model: "a-model",
      providerId: "a-provider",
      turn: 1,
      historyMessages: 1,
      pinnedContexts: 0,
      cost: { inputTokens: 1, outputTokens: 1, usd: 0, priced: true },
      backgroundTasks: [],
      gitBranch: "main\u202etxt",
    });
    expectWrittenOut(line, "branch=main\\u202etxt");
  });
});

describe.skipIf(process.platform === "win32")("names of files in the project", () => {
  it("the file check after a turn", () => {
    const root = folder(NAME);
    const completionContract = {
      missingOutputs: [],
      missingClaimedFiles: [`missing-${NAME}`],
      uncheckedPaths: [`unchecked-${NAME}`],
    };
    const output = { metadata: { completionContract }, toolResults: [] };
    const check = chatCompletionFileCheck(output, root, [NAME])!;
    expect(check.notice!.split("\n")).toEqual([
      `Files written and checked: ${path.join(root, SHOWN)}`,
      `File check failed (missing or empty): ${path.join(root, `missing-${SHOWN}`)}`,
      `File check could not complete: ${path.join(root, `unchecked-${SHOWN}`)}`,
    ]);
    // The record keeps the name as it is.
    expect(check.written).toEqual([path.join(root, NAME)]);
  });

  it("/undo and /redo, done and refused", async () => {
    const root = folder(NAME);
    const undoStack: ChatEditDelta[] = [{ path: NAME, before: "before", after: "after" }];
    const redoStack: ChatEditDelta[] = [];
    const run = async (name: "/undo" | "/redo"): Promise<string> => {
      const out = output();
      const commands = createEditHistorySlashCommands({
        workspaceRoot: root,
        io: out.io,
        json: false,
        undoStack,
        redoStack,
      });
      await commands.find((command) => command.name === name)!.run(name, undefined as never);
      return out.text();
    };
    const undone = await run("/undo");
    expect(undone).toContain("undid edit");
    expectWrittenOut(undone);
    const redone = await run("/redo");
    expect(redone).toContain("redid edit");
    expectWrittenOut(redone);
    writeFileSync(path.join(root, NAME), "of the person");
    const refused = await run("/undo");
    expect(refused).toContain("could not undo");
    expectWrittenOut(refused);
  });

  it("/ls, /add and /map", async () => {
    const root = folder(NAME);
    const sandbox = new LocalSandbox(root);
    const listed = output();
    await handleListCommand(".", sandbox, listed.io, false);
    expectWrittenOut(listed.text());
    const added = output();
    await handlePinCommand([NAME, `missing-${NAME}`], "read-only", [], sandbox, added.io, false);
    expectWrittenOut(added.text());
    expectWrittenOut(added.text(), `missing-${SHOWN}`);
    // The map leaves out a name with a control character.
    const map = formatWorkspaceMap(
      await buildWorkspaceMap(new LocalSandbox(folder(MARKED))),
      false,
    );
    expectWrittenOut(map, "c\\u202ed.txt");
  });

  it("/rewind, before and after, with the text of the files", async () => {
    const root = folder("kept.txt");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
    git("init", "-q");
    git("add", "kept.txt");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "first");
    const store = createRewindCheckpointStore({ workspaceRoot: root });
    await store.captureCheckpoint({ label: "turn-1" });
    writeFileSync(path.join(root, NAME), "text\u001b[2J\n");
    const history: Message[] = [
      { role: "user", content: "write it" },
      { role: "assistant", content: "written" },
    ];
    for (const line of ["/rewind 1 --files --dry-run", "/rewind 1 --files --yes"]) {
      const out = output();
      const command = createRewindSlashCommand<void>({
        io: out.io,
        json: false,
        workspaceRoot: root,
        checkpointStore: store,
        getHistory: () => history,
        afterRewind: async () => undefined,
      });
      await command.run(line, undefined as never);
      expect(out.text()).not.toMatch(/[\u001b\u202e]/u);
      expect(out.text()).toContain(`    D ${SHOWN}\n`);
    }
  });
});
