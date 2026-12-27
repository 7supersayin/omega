/** "Put this line below that one" runs as an ordinary edit, on the lines that Omega has seen. The files are real ones. */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyFileEdits,
  withBuiltInToolIdentity,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ToolCall,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { filesSeenIn } from "./files-seen.js";
import { editForInsert, insertAsEditMiddleware } from "./insert-as-edit.js";
import { askingAsLane } from "./lane-approval-origin.js";
import { runAsBackgroundLane } from "./reduced-run-stop.js";
import type { ChatConfirmRequest, ChatEditDelta } from "./types.js";

const HOURS = "Cafe Linde\nMon to Fri 8 to 17, Sat 10 to 15\n12 Mill Lane\n";

/** What the editor of the vendor does with the same call. */
function inserted(file: string, line: number, text: string): string {
  const lines = file.split("\n");
  lines.splice(line, 0, ...text.replace(/\n$/u, "").split("\n"));
  return lines.join("\n");
}
function edited(file: string, line: number, text: string): string | undefined {
  const edit = editForInsert(file, line, text);
  if (edit === undefined) return undefined;
  const outcome = applyFileEdits(file, [edit]);
  return outcome.ok ? outcome.updated : `refused: ${outcome.error}`;
}

describe("the edit for a place in a file", () => {
  it("names one line, the one above the place", () => {
    expect(editForInsert(HOURS, 2, "Closed on public holidays\n")).toEqual({
      oldString: "Mon to Fri 8 to 17, Sat 10 to 15",
      newString: "Mon to Fri 8 to 17, Sat 10 to 15\nClosed on public holidays",
    });
  });

  it("puts the lines where the number says, at the beginning, in between and at the end, also without a last line end", () => {
    for (const file of [HOURS, HOURS.slice(0, -1), "one\n", "one"])
      for (let line = 0; line <= file.replace(/\n$/u, "").split("\n").length; line += 1)
        for (const text of ["new", "new\n", "new\nand another\n", "\n", "$& $1 $$\n"])
          expect(edited(file, line, text), JSON.stringify([file, line, text])).toBe(
            inserted(file, line, text),
          );
  });

  it("takes more lines around the place when one stands there several times, and never another place", () => {
    let seed = 7;
    const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
    let found = 0;
    for (let round = 0; round < 400; round += 1) {
      const file = `${Array.from({ length: 1 + next(12) }, () => ["{", "}", "", "  a();", "b"][next(5)]).join("\n")}\n`;
      const line = next(file.split("\n").length);
      const now = edited(file, line, "new\n");
      if (now === undefined) continue;
      found += 1;
      expect(now, JSON.stringify([file, line])).toBe(inserted(file, line, "new\n"));
    }
    expect(found).toBeGreaterThan(300);
  });

  it("leaves the mark in front of a file where it is, and does not take it for a part of the first line", () => {
    const mark = "\uFEFF";
    for (const file of [
      "using System;\nclass Shop {}\n",
      "a\r\nb\r\n",
      "same\nsame\nother\n",
      "\nsecond\n",
    ])
      for (const line of [0, 1, 2]) {
        const now = edited(`${mark}${file}`, line, "// new\n");
        expect(now, JSON.stringify([file, line])).toBe(`${mark}${edited(file, line, "// new\n")}`);
        expect(now!.lastIndexOf(mark)).toBe(0);
        expect(editForInsert(`${mark}${file}`, line, "// new\n")?.oldString).not.toContain(mark);
      }
    // The mark alone does not tell the first of two equal lines from the second.
    expect(editForInsert(`${mark}one\none\n`, 0, "new")?.oldString).toBe("one\none");
    expect(editForInsert(`${mark}one\r\ntwo\n`, 1, "new")).toBeUndefined();
  });

  it("keeps the line ends of Windows, and leaves a file with both kinds alone", () => {
    expect(edited("a\r\nb\r\n", 1, "new\n")).toBe("a\r\nnew\r\nb\r\n");
    expect(edited("a\r\nb\nc\n", 1, "new\n")).toBeUndefined();
    expect(edited("a\rb\r", 1, "new\n")).toBeUndefined();
  });

  it("is none for an empty file, for a line that is not there, and where only a great part of the file is one of its kind", () => {
    expect(edited("", 0, "new")).toBeUndefined();
    expect(edited(HOURS, 4, "new")).toBeUndefined();
    expect(edited("\n\n\n", 1, "new")).toBeUndefined();
    expect(edited("same\n".repeat(2_000), 900, "new")).toBeUndefined();
  });
});

describe("a call that inserts", () => {
  let base: string;
  let shop: string;
  let undoStack: ChatEditDelta[];
  const place = (name: string): string => path.join(shop, name);
  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-insert-")));
    shop = path.join(base, "shop");
    mkdirSync(shop);
    for (const name of ["HOME", "OMEGA_HOME", "OMEGA_BRAIN_DIR"])
      vi.stubEnv(name, path.join(base, "home"));
    writeFileSync(place("hours.txt"), HOURS);
    undoStack = [];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  });
  const read = (name = "hours.txt", text = HOURS): void =>
    filesSeenIn(undoStack).note(place(name), text);

  const own = (name: string) => ({ name, annotations: withBuiltInToolIdentity(name, {}) });
  const insert = (more: JsonObject = {}): JsonObject => ({
    command: "insert",
    path: "hours.txt",
    insert_line: 2,
    insert_text: "Closed on public holidays\n",
    ...more,
  });
  const RUN = { runId: "chat" } as never;
  /** What the call runs with, after the others of the same answer, or why it does not; undefined when it is left alone. */
  async function runsWith(
    args: JsonObject,
    before: readonly ToolCall[] = [],
    tools = [own("edit_file"), own("file_read"), own("file_write")],
  ) {
    const middleware = insertAsEditMiddleware({ tools, workspaceRoot: shop, undoStack });
    const call: ToolCall = { id: "insert", name: "edit_file", arguments: args };
    await middleware.afterModel!({ toolCalls: [...before, call] } as never, RUN);
    // A small helper answers while the call is on its way, once with a call of the same id.
    for (const toolCalls of [[], [call]])
      await middleware.afterModel!({ toolCalls } as never, { runId: "helper" } as never);
    const result = (await middleware.beforeTool!(call, RUN)) as
      | { readonly arguments?: JsonObject; readonly limit?: "refuse"; readonly message?: string }
      | undefined;
    // The runtime takes no longer words, and none with a value of the call.
    expect(result?.message?.length ?? 0).toBeLessThanOrEqual(200);
    expect(result?.message ?? "").not.toContain("hours.txt");
    const says = middleware.editsArguments;
    expect(typeof says === "function" && says(call, {} as never)).toBe(result !== undefined);
    return result?.arguments ?? result?.message;
  }
  const OTHER_WAY = "use str_replace with the lines above the place as old_str.";
  const UNREAD = `Nothing was inserted: read the file first, as it is now, or ${OTHER_WAY}`;
  const AS_EDIT = {
    path: "hours.txt",
    oldString: "Mon to Fri 8 to 17, Sat 10 to 15",
    newString: "Mon to Fri 8 to 17, Sat 10 to 15\nClosed on public holidays",
  };

  it("becomes an edit of a file that Omega has read", async () => {
    read();
    expect(await runsWith(insert())).toEqual(AS_EDIT);
    expect(await runsWith(insert({ path: place("hours.txt") }))).toEqual({
      ...AS_EDIT,
      path: place("hours.txt"),
    });
    expect(
      await runsWith(insert(), [{ id: "r", name: "file_read", arguments: { path: "a" } }]),
    ).toEqual(AS_EDIT);
  });

  it("does nothing when Omega has not read the file, or it has changed since, and says so", async () => {
    expect(await runsWith(insert())).toBe(UNREAD);
    read();
    writeFileSync(place("hours.txt"), `Mine\n${HOURS}`);
    expect(await runsWith(insert())).toBe(UNREAD);
  });

  it("does nothing behind a call of the same answer that may have moved the lines", async () => {
    read();
    const why = `Nothing was inserted: another call came before this one, so the line number can be old. Read the file again, or ${OTHER_WAY}`;
    for (const name of ["edit_file", "file_write", "shell"])
      expect(await runsWith(insert(), [{ id: "b", name, arguments: {} }]), name).toBe(why);
    // A tool that only has the name of one that reads can do anything.
    expect(
      await runsWith(
        insert(),
        [{ id: "b", name: "file_read", arguments: {} }],
        [own("edit_file"), { name: "file_read", annotations: {} } as never],
      ),
    ).toBe(why);
  });

  it("goes on behind a call of the same answer that changed another file", async () => {
    read();
    writeFileSync(place("other.txt"), HOURS);
    const other = (name: string, path: string): ToolCall => ({
      id: "b",
      name,
      arguments: { path },
    });
    for (const name of ["edit_file", "file_write"]) {
      expect(await runsWith(insert(), [other(name, "other.txt")]), name).toEqual(AS_EDIT);
      expect(await runsWith(insert(), [other(name, "./hours.txt")]), name).toMatch(
        /another call came/u,
      );
    }
  });

  it("does nothing for a helper, which reads and changes files beside the chat, and its answers count for none of the chat's", async () => {
    read();
    const HELPER =
      "Nothing was inserted: here only str_replace works. Give the lines above the place as old_str.";
    expect(await runAsBackgroundLane(() => runsWith(insert()))).toBe(HELPER);
    expect(
      await askingAsLane(
        (ask) => ask,
        () => runsWith(insert()),
      ),
    ).toBe(HELPER);
    const middleware = insertAsEditMiddleware({
      tools: [own("edit_file")],
      workspaceRoot: shop,
      undoStack,
    });
    const call: ToolCall = { id: "insert", name: "edit_file", arguments: insert() };
    const moved: ToolCall = { id: "b", name: "shell", arguments: {} };
    await middleware.afterModel!({ toolCalls: [moved, call] } as never, RUN);
    await runAsBackgroundLane(() => middleware.afterModel!({ toolCalls: [call] } as never, RUN));
    expect(await middleware.beforeTool!(call, RUN)).toMatchObject({ limit: "refuse" });
  });

  it("does nothing for a file outside the folder, also through a link, and for a folder; a tool that is not Omega's is left alone", async () => {
    writeFileSync(path.join(base, "other.txt"), HOURS);
    symlinkSync(path.join(base, "other.txt"), place("link.txt"));
    mkdirSync(place("src"));
    filesSeenIn(undoStack).note(path.join(base, "other.txt"), HOURS);
    for (const file of ["../other.txt", "link.txt", "src", "missing.txt"])
      expect(await runsWith(insert({ path: file })), file).toBe(
        "Nothing was inserted: this works only for a text file in the open folder.",
      );
    read();
    expect(
      await runsWith(insert(), [], [{ name: "edit_file", annotations: {} } as never]),
    ).toBeUndefined();
  });

  it("does nothing for a line that is not there, and is left alone when it is written in any other way", async () => {
    read();
    expect(await runsWith(insert({ insert_line: 99 }))).toBe(
      `Nothing was inserted: that line is not there, or it cannot be told from others. Instead, ${OTHER_WAY}`,
    );
    for (const args of [
      insert({ insert_line: -1 }),
      insert({ insert_line: 1.5 }),
      insert({ insert_line: "2" }),
      insert({ insert_text: "" }),
      insert({ insert_text: null }),
      insert({ command: "undo_edit" }),
      insert({ also: true }),
      { path: "hours.txt", oldString: "a", newString: "b" },
    ])
      expect(await runsWith(args), JSON.stringify(args)).toBeUndefined();
  });

  /** Looks at the file when it `reads`, puts a line in, and ends. */
  class Inserts implements ModelProvider {
    readonly id = "fixture-tools";
    readonly supports = ["text"] as const;
    readonly answers: string[] = [];
    constructor(private readonly reads: boolean) {}
    generate(request: ModelRequest): Promise<ModelResponse> {
      if ((request.tools ?? []).length === 0) return Promise.resolve({ content: "done" });
      const results = request.messages.filter(({ role }) => role === "tool");
      const step = results.length + (this.reads ? 0 : 1);
      this.answers.splice(0, Infinity, ...results.map(({ content }) => JSON.stringify(content)));
      const call = (id: string, name: string, args: JsonObject): ModelResponse => ({
        content: "",
        toolCalls: [{ id, name, arguments: args }],
      });
      if (step === 0) return Promise.resolve(call("look", "file_read", { path: "hours.txt" }));
      if (step === 1) return Promise.resolve(call("put", "edit_file", insert()));
      return Promise.resolve({ content: "done" });
    }
  }
  async function chat(provider: ModelProvider): Promise<readonly ChatConfirmRequest[]> {
    const asked: ChatConfirmRequest[] = [];
    const code = await chatCommand(["--json", "--model", "fixture-tools", "--session", "insert"], {
      stdout: { write: () => true },
      isTty: false,
      workspace: shop,
      provider,
      stdin: (async function* () {
        yield "write below the hours: closed on public holidays";
        yield "/exit";
      })(),
      confirm: async (request) => {
        asked.push(request);
        return true;
      },
    });
    expect(code).toBe(0);
    return asked;
  }

  it("is asked about and done as an edit in a chat, with only the new line on the question", async () => {
    const asked = await chat(new Inserts(true));
    expect(asked.map(({ command }) => command)).toEqual(["edit hours.txt"]);
    expect(asked[0]!.detail?.split("\n").filter((line) => /^[+-]/u.test(line))).toEqual([
      "+Closed on public holidays",
    ]);
    expect(readFileSync(place("hours.txt"), "utf8")).toBe(
      inserted(HOURS, 2, "Closed on public holidays"),
    );
  }, 60_000);

  it("asks nobody in a chat when Omega has not read the file, and tells the model what to do", async () => {
    const provider = new Inserts(false);
    expect(await chat(provider)).toEqual([]);
    expect(provider.answers.join()).toContain(UNREAD);
    expect(readFileSync(place("hours.txt"), "utf8")).toBe(HOURS);
  }, 60_000);
});
