/** A turn's text names a file as written only when its write succeeded. */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ToolResult,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { ChatTuiController, TuiEventHandlers } from "./tui/types.js";
import { changedNothing, mayHaveWritten, writtenFilesFromToolResults } from "./written-files.js";

const LONG = "a line of the file as it was before\n".repeat(200);

/** Four file calls that fail in the tool itself, then `ok` (a write that succeeds) when it is given. */
class FileCallsProvider implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  constructor(private readonly ok?: string) {}

  async generate({ messages }: Parameters<ModelProvider["generate"]>[0]) {
    if (messages.some(({ role }) => role === "tool"))
      return { content: "I tried.\n```\nsome code\n```" };
    const edit = { oldString: "a line", newString: "one line", replaceAll: true };
    const missing = { oldString: "not in the file", newString: "x" };
    return {
      content: "",
      toolCalls: [
        { id: "c1", name: "edit_file", arguments: { path: "edit.txt", ...missing } },
        { id: "c2", name: "edit_file", arguments: { path: "batch.txt", edits: [edit, missing] } },
        { id: "c3", name: "file_write", arguments: { path: "short.txt", content: "x\n" } },
        { id: "c4", name: "file_write", arguments: { path: "nul.txt", content: "x\u0000\n" } },
        ...(this.ok === undefined
          ? []
          : [{ id: "c5", name: "file_write", arguments: { path: this.ok, content: "new\n" } }]),
      ],
    };
  }
}

describe("the files a turn reports as written", () => {
  let root: string;
  let controller: ChatTuiController | undefined;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "omega-written-files-"));
    vi.stubEnv("OMEGA_HOME", path.join(root, ".omega-home"));
    for (const name of ["edit.txt", "batch.txt", "short.txt", "nul.txt"])
      await writeFile(path.join(root, name), LONG);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await controller?.shutdown?.();
    controller = undefined;
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });

  async function untouched(): Promise<void> {
    for (const name of ["edit.txt", "batch.txt", "short.txt", "nul.txt"])
      expect(await readFile(path.join(root, name), "utf8"), name).toBe(LONG);
  }

  async function screen(
    ok?: string,
    provider: ModelProvider = new FileCallsProvider(ok),
    ready = "Displayed code is a suggestion.",
    says: "session" | "deny" = "session",
  ): Promise<string> {
    const said: string[] = [];
    const handlers: TuiEventHandlers = {
      onMessage: ({ text }) => said.push(text),
      onStreamDelta: () => {},
      onStreamEnd: () => {},
      onTool: () => {},
      onThinking: () => {},
      onStatus: () => {},
      onApproval: ({ id }) => controller?.resolveApproval(id, says),
      onModelOptions: () => {},
      onSocietyTree: () => {},
      onExit: () => {},
    };
    controller = createLiveTuiController({
      io: { provider, workspace: root },
      args: ["--model", "fixture", "--no-society-auto"],
      workspaceRoot: root,
    });
    await controller.start(handlers);
    if (says === "session") controller.setPermissionMode?.("full-access");
    controller.setWorkflowMode?.("direct");
    controller.submit("change the files");
    await vi.waitFor(() => expect(said.join("\n")).toContain(ready), {
      timeout: 30_000,
    });
    return said.join("\n");
  }

  it("are none in the full screen when every file call failed", async () => {
    const text = await screen();
    await untouched();
    expect(text).not.toContain("Files written and checked");
    expect(text).toContain("No applied edits recorded.");
  }, 60_000);

  it.skipIf(process.platform === "win32")(
    "say nothing untrue after a command that changed a file in a folder below, in the full screen",
    async () => {
      await mkdir(path.join(root, "shop", "src"), { recursive: true });
      await writeFile(path.join(root, "shop", "src", "price.js"), "old\n");
      // A link is not followed, so the name in the answer cannot be looked up everywhere.
      await symlink(path.join(root, "shop"), path.join(root, "another"));
      const command = "cd shop && sed -i.bak s/old/new/ src/price.js";
      const provider: ModelProvider = {
        id: "fixture",
        supports: ["text"],
        generate: async ({ messages }) =>
          messages.some(({ role }) => role === "tool")
            ? { content: "Fixed `src/price.js`:\n```js\nnew\n```\nThat is all." }
            : { content: "", toolCalls: [{ id: "c1", name: "shell", arguments: { command } }] },
      };
      const text = await screen(undefined, provider, "That is all.");
      await controller?.shutdown?.();
      expect(await readFile(path.join(root, "shop", "src", "price.js"), "utf8")).toBe("new\n");
      expect(text).not.toContain("No applied edits recorded.");
      expect(text).not.toContain("File check");
    },
    60_000,
  );

  it.each([false, true])("say that nothing was changed when the person declined the command, in the full screen, read before: %s", async (readsFirst) => {
    const read = { id: "c0", name: "shell", arguments: { command: "cat edit.txt" } };
    const change = { id: "c1", name: "shell", arguments: { command: "echo new > edit.txt" } };
    const provider: ModelProvider = {
      id: "fixture",
      supports: ["text"],
      generate: async ({ messages }) =>
        messages.filter(({ role }) => role === "tool").length > (readsFirst ? 1 : 0)
          ? { content: "Put this in:\n```js\nnew\n```\nThat is all." }
          : {
              content: "",
              toolCalls: [readsFirst && !messages.some(({ role }) => role === "tool") ? read : change],
            },
    };
    const text = await screen(undefined, provider, "That is all.", "deny");
    await controller?.shutdown?.();
    await untouched();
    expect(text).toContain("No applied edits recorded.");
  }, 60_000);

  it("are only the ones that were written, in the full screen", async () => {
    const text = await screen("good.txt");
    await untouched();
    expect(text.split("\n").filter((line) => line.startsWith("Files written"))).toEqual([
      `Files written and checked: ${path.join(root, "good.txt")}`,
    ]);
    expect(text).toContain("Applied changes recorded in 1 file(s).");
  }, 60_000);

  it("leave out a write of the same content, and have a file that was refused first and written later", async () => {
    const calls = [
      [
        { id: "c1", name: "file_write", arguments: { path: "edit.txt", content: LONG } },
        { id: "c2", name: "file_write", arguments: { path: "short.txt", content: "x\n" } },
        { id: "c3", name: "file_write", arguments: { path: "new.txt", content: "x\u0000\n" } },
      ],
      [
        {
          id: "c4",
          name: "file_write",
          arguments: { path: "short.txt", content: "x\n", overwrite: true },
        },
      ],
    ];
    const record = async (rounds: number) => {
      const out: string[] = [];
      await chatCommand(
        ["--model", "fixture", "--no-learning", "--dangerously-allow-all-tools", "--json"],
        {
          stdin: (async function* () {
            yield "change the files";
          })(),
          provider: {
            id: "fixture",
            supports: ["text"],
            generate: async ({ messages }) => {
              const round = messages.filter(({ role }) => role === "assistant").length;
              return round < rounds
                ? { content: "", toolCalls: calls[round] ?? [] }
                : { content: "I wrote `new.txt`." };
            },
          },
          stdout: { write: (value: string) => out.push(value) > 0 },
          workspace: root,
          memory: new InMemoryMemoryStore(),
          sessionStore: new InMemoryDurableRunStore(),
        },
      );
      const line = out
        .join("")
        .split("\n")
        .find((text) => text.startsWith("{"));
      const { completionFileCheck } = JSON.parse(line!) as {
        completionFileCheck: Record<"written" | "missing" | "unchecked", string[]>;
      };
      // A slow machine may have no time left to look for a file that the answer names.
      const { written, missing, unchecked } = completionFileCheck;
      expect([...missing, ...unchecked]).toEqual([path.join(root, "new.txt")]);
      return written;
    };
    expect(await record(1)).toEqual([]);
    await untouched();
    expect(await record(2)).toEqual([path.join(root, "short.txt")]);
  }, 60_000);

  it.each([undefined, "good.txt"])(
    "are the same in a --json record (%s)",
    async (ok) => {
      const out: string[] = [];
      await chatCommand(
        ["--model", "fixture", "--no-learning", "--dangerously-allow-all-tools", "--json"],
        {
          stdin: (async function* () {
            yield "change the files";
          })(),
          provider: new FileCallsProvider(ok),
          stdout: { write: (value: string) => out.push(value) > 0 },
          workspace: root,
          memory: new InMemoryMemoryStore(),
          sessionStore: new InMemoryDurableRunStore(),
        },
      );
      await untouched();
      const record = JSON.parse(
        out
          .join("")
          .split("\n")
          .find((line) => line.startsWith("{"))!,
      ) as { completionFileCheck?: { written: string[] } };
      expect(record.completionFileCheck?.written).toEqual(
        ok === undefined ? undefined : [path.join(root, ok)],
      );
    },
    60_000,
  );

  /** Runs one command with the real shell tool and returns the files its --json record names. */
  async function writtenBy(command: string, timeoutMs?: number): Promise<string[]> {
    const out: string[] = [];
    const args = { command, ...(timeoutMs === undefined ? {} : { timeoutMs }) };
    // The files made for the test must be older than the turn by more than a clock tick.
    await new Promise((resolve) => setTimeout(resolve, 250));
    await chatCommand(
      ["--model", "fixture", "--no-learning", "--dangerously-allow-all-tools", "--json"],
      {
        stdin: (async function* () {
          yield "run it";
        })(),
        provider: {
          id: "fixture",
          supports: ["text"],
          generate: async ({ messages }) =>
            messages.some(({ role }) => role === "tool")
              ? { content: "Done." }
              : { content: "", toolCalls: [{ id: "s1", name: "shell", arguments: args }] },
        },
        stdout: { write: (value: string) => out.push(value) > 0 },
        workspace: root,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
      },
    );
    const line = out
      .join("")
      .split("\n")
      .find((text) => text.startsWith("{"));
    const record = JSON.parse(line!) as { completionFileCheck?: { written: string[] } };
    return (record.completionFileCheck?.written ?? []).map((file) => path.relative(root, file));
  }

  it.skipIf(process.platform === "win32").each([
    ["a later command fails", "echo new > a.txt; false", ["a.txt"]],
    ["the test after it fails", "echo new > a.txt && test -f nothing", ["a.txt"]],
    ["the script it wrote fails", "cat > a.js <<'EOF'\nprocess.exit(3)\nEOF\nnode a.js", ["a.js"]],
    ["the second write fails", "echo new > a.txt; cat nothing > b.txt", ["a.txt"]],
    ["another write has no folder", "echo new > a.txt; echo x > no/dir/b.txt", ["a.txt"]],
    ["tee fails for one of two files", "echo new | tee a.txt no/x.txt", ["a.txt"]],
    ["nothing went wrong", "echo new > a.txt; echo new > b.txt", ["a.txt", "b.txt"]],
    ["the write was skipped and the command failed", "false && echo x > edit.txt", []],
    ["the write was skipped", "test -f edit.txt || echo x > edit.txt", []],
  ])(
    "are the ones a command wrote when %s",
    async (_when, command, files) => {
      expect(await writtenBy(command)).toEqual(files);
    },
    60_000,
  );

  it.skipIf(process.platform === "win32")(
    "are the ones a command wrote before its time ran out",
    async () => {
      expect(await writtenBy("echo new > a.txt; sleep 30", 1_500)).toEqual(["a.txt"]);
    },
    60_000,
  );

  const result = (name: string, content: object, ok = true) =>
    ({ id: "r", name, ok, content }) as unknown as ToolResult;
  const command = (line: string, end: object) =>
    result("shell", { ...end, evidence: { commandLine: ["bash", "-lc", line] } });

  it("leave out a call that was denied, and every file of a patch that failed", () => {
    const written = (one: ToolResult) => writtenFilesFromToolResults([one], root, 0);
    expect(
      written(result("file_write", { path: "edit.txt", approval: "rejected" }, false)),
    ).toEqual([]);
    const patch = { committed: ["edit.txt", "batch.txt"] };
    expect(written(result("edit_file", { ok: false, rolledBack: false, ...patch }))).toEqual([]);
    expect(written(result("edit_file", { ok: true, atomic: true, ...patch }))).toEqual([
      "batch.txt",
      "edit.txt",
    ]);
    // Written, although the formatter after it failed.
    expect(
      written(result("edit_file", { ok: false, path: "edit.txt", editApplied: true })),
    ).toEqual(["edit.txt"]);
    const verification = { status: "mismatch" };
    expect(written(result("edit_file", { ok: false, path: "edit.txt", verification }))).toEqual([]);
  });

  it("take a file that another tool names only when it changed during the turn", () => {
    const since = (startedAt: number, one: ToolResult) =>
      writtenFilesFromToolResults([one], root, startedAt);
    const later = Date.now() + 60_000;
    for (const one of [
      command("echo x > edit.txt", { exitCode: 1 }),
      command("echo x > edit.txt", { exitCode: 0, timedOut: true }),
      result("mcp__git__apply", { changedFiles: ["edit.txt"] }),
    ]) {
      expect(since(0, one)).toEqual(["edit.txt"]);
      expect(since(later, one)).toEqual([]);
    }
  });

  it("know an edit that was written before a later step failed", () => {
    expect(changedNothing(result("edit_file", { ok: false, path: "a", error: "no match" }))).toBe(
      true,
    );
    expect(changedNothing(result("edit_file", { ok: false, path: "a", editApplied: true }))).toBe(
      false,
    );
    const verification = { status: "mismatch" };
    expect(changedNothing(result("edit_file", { ok: false, path: "a", verification }))).toBe(false);
    expect(changedNothing(command("echo x > a", { exitCode: 1 }))).toBe(false);
    expect(changedNothing(result("file_write", { path: "a", bytes: 1, unchanged: true }))).toBe(
      true,
    );
  });
});

it("a command that only looks or checks leaves the files alone, any other one may have changed them", () => {
  const may = (command: string, ok = true): boolean =>
    mayHaveWritten({ id: "c", name: "shell", ok, content: { exitCode: 0 } }, () => false, [
      { id: "c", arguments: { command } },
    ]);
  for (const command of ["cat a.js", "ls -la", "grep -n x a.js | head", "git diff", "cd shop && cat src/a.js", "npm test", "cd shop && npm test 2>&1 | tail -5"])
    expect(may(command), command).toBe(false);
  for (const command of ["sed -i s/a/b/ a.js", "echo x > a.js", "cat a.js > b.js", "node build.mjs", "cat a.js && rm a.js"])
    expect(may(command), command).toBe(true);
  expect(mayHaveWritten({ id: "c", name: "shell", ok: true, content: {} }, () => false)).toBe(true);
});
