/** A whole new text does not go over words that Omega has not read: it reads the file again first. The tools here write to a real folder. */
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  withBuiltInToolIdentity,
  type JsonObject,
  type ToolCall,
  type ToolResult,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noteAgreed } from "./agreed-text.js";
import {
  beginReply,
  createEditHistoryMiddleware,
  type ChatEditHistory,
} from "./edit-history-recorder.js";
import { createFilesSeenMiddleware, wroteAnew, wroteOver } from "./files-seen.js";
import { changedSinceRead } from "./look-again-words.js";
import { replacedChangeNotice } from "./tui/tool-output-preview.js";
import { formatTuiToolNotRun, whyToolDidNotRun } from "./tui/turn-error-copy.js";

const PAGE = "<h1>Hello</h1>\n<p>old</p>\n<footer>shop</footer>\n";
const MINE = PAGE.replace("old", "my own words");
let shop: string;
let reply = beginReply(1, "write it");
let history: ChatEditHistory;
let calls = 0;
const at = (name: string): string => path.join(shop, name);
const save = (name: string, text: string): void => writeFileSync(at(name), text);
const textOf = (name: string): string => readFileSync(at(name), "utf8");

beforeEach(() => {
  shop = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-files-seen-")));
  save("greet.html", PAGE);
  nextMessage();
  history = { undoStack: [], redoStack: [], reply: () => reply, isPerson: true };
});
afterEach(() => rmSync(shop, { recursive: true, force: true }));
const nextMessage = (): void => void (reply = beginReply(calls + 1, "go on"));

interface During {
  /** After the look before a card, and before the tool runs: a card, or a command of the same answer. */
  readonly waiting?: () => void;
  /** A hook that formats the file behind the tool. */
  readonly hook?: () => void;
  readonly agreedTo?: string;
  readonly id?: string;
}

async function run(name: string, args: JsonObject, during: During = {}): Promise<ToolResult> {
  const call: ToolCall = { id: during.id ?? `call-${(calls += 1)}`, name, arguments: args };
  const tool = { name, annotations: withBuiltInToolIdentity(name, {}) };
  const options = { workspaceRoot: shop, history, tools: [tool] };
  // Made anew for each call, as after a change of the model.
  const [undo, seen] = [createEditHistoryMiddleware(options), createFilesSeenMiddleware(options)];
  const context = { tool } as never;
  const early = await seen.last.beforeTool!(call, context);
  if (early !== undefined && "result" in early) return early.result as ToolResult;
  during.waiting?.();
  if (during.agreedTo !== undefined) noteAgreed(call, during.agreedTo);
  const result = await seen.last.wrapToolExecution!(
    call,
    () => undo.last.wrapToolExecution!(call, async () => tools(call), context),
    context,
  );
  during.hook?.();
  await seen.first.afterTool!(result, context);
  return result;
}

function tools({ id, name, arguments: args }: ToolCall): ToolResult {
  const file = String(args["path"] ?? args["from"]);
  const done = (content: JsonObject): ToolResult => ({ id, name, ok: true, content });
  if (name === "file_read") return done({ content: textOf(file) });
  if (name === "file_move") renameSync(at(file), at(String(args["to"])));
  else if (name === "edit_file")
    save(file, textOf(file).replace(String(args["oldString"]), String(args["newString"])));
  else if (args["mode"] === "append") save(file, textOf(file) + String(args["content"]));
  else save(file, String(args["content"]));
  return done({ path: file });
}
const read = (file = "greet.html") => run("file_read", { path: file });
const write = (content: string, during?: During, file = "greet.html") =>
  run("file_write", { path: file, content }, during);

describe("a whole new text for a file that somebody else changed", () => {
  const REFUSED =
    "Not written: greet.html has changed since you read it, and this would have written over that. Read it again, and make your change on the new text.";

  it("is not written before Omega has read the file again", async () => {
    await read();
    save("greet.html", MINE);
    const refused = await write("new\n");
    expect(refused).toMatchObject({ ok: false, error: REFUSED, metadata: { toolExecuted: false } });
    // Not with a second try either, as long as it has not looked.
    expect((await write("new\n")).ok).toBe(false);
    expect(textOf("greet.html")).toBe(MINE);
    await read();
    expect((await write("new, with my own words\n")).ok).toBe(true);
    expect(textOf("greet.html")).toBe("new, with my own words\n");
    expect(history.undoStack).toHaveLength(1);
  });

  it("is not written either when the file changes while a command of the same answer runs", async () => {
    await read();
    const result = await write("new\n", { waiting: () => save("greet.html", MINE) });
    expect(result.error).toBe(REFUSED);
    expect(textOf("greet.html")).toBe(MINE);
  });

  it("holds in the next message, and after Omega's own write", async () => {
    await write(PAGE);
    nextMessage();
    save("greet.html", MINE);
    expect((await write("new\n")).ok).toBe(false);
  });

  it("goes on when the file changes again after that look, and the person hears that /undo has it", async () => {
    await read();
    save("greet.html", "row 1\n");
    expect((await write("new\n")).ok).toBe(false);
    await read();
    save("greet.html", "row 2\n");
    const written = await write("new\n");
    expect([written.ok, wroteOver(written)]).toEqual([true, { said: undefined, canUndo: true }]);
    // The next message begins from the start.
    nextMessage();
    save("greet.html", "row 3\n");
    expect((await write("newer\n")).ok).toBe(false);
  });

  it("is written when nothing would be lost, or a part is changed, or a person said yes to this text on a card", async () => {
    await read();
    save("greet.html", "new\n");
    expect((await write("new\n")).ok).toBe(true);
    save("greet.html", MINE);
    const edit = { path: "greet.html", oldString: "Hello", newString: "Hi" };
    expect((await run("edit_file", edit)).ok).toBe(true);
    expect(
      (await run("file_write", { path: "greet.html", content: "end\n", mode: "append" })).ok,
    ).toBe(true);
    expect(textOf("greet.html")).toBe(`${MINE.replace("Hello", "Hi")}end\n`);
    // The edit showed Omega nothing of the person's line, so that is still not read.
    expect((await write("new\n")).ok).toBe(false);
    await read();
    save("greet.html", PAGE);
    await read();
    const onCard = await write("new\n", {
      waiting: () => save("greet.html", MINE),
      agreedTo: MINE,
    });
    expect([onCard.ok, wroteOver(onCard).said]).toEqual([true, undefined]);
  });

  it("is not written when the file changed after the yes on the card", async () => {
    await read();
    const result = await write("new\n", {
      agreedTo: PAGE,
      waiting: () => save("greet.html", MINE),
    });
    expect(result.error).toBe(REFUSED);
  });

  it("mixes up no two calls of a server that gives every call the same id", async () => {
    const id = "call";
    // A yes to a card whose call never ran, then the same words again without a card.
    noteAgreed({ id, arguments: { path: "greet.html", content: "new\n" } }, "older\n");
    expect((await write("new\n", { id })).ok).toBe(true);
    noteAgreed({ id, arguments: { path: "about.html", content: "x\n" } }, "older\n");
    expect((await write("newer\n", { id })).ok).toBe(true);
  });

  it("counts what a hook made of Omega's own text as read, and follows a renamed file", async () => {
    await write("a=1\n", { hook: () => save("greet.html", "a = 1;\n") });
    expect((await write("a=2\n")).ok).toBe(true);
    await run("file_move", { from: "greet.html", to: "about.html" });
    save("about.html", MINE);
    expect((await write("new\n", {}, "about.html")).ok).toBe(false);
  });

  it("is written as before for a script, and for a file that is gone", async () => {
    await read();
    rmSync(at("greet.html"));
    expect((await write("new\n")).ok).toBe(true);
    history = { ...history, isPerson: false };
    save("greet.html", MINE);
    const written = await write("newer\n");
    expect([written.ok, written.metadata]).toEqual([true, undefined]);
  });

  it("says that /undo has the version that was written over", () => {
    const result = {
      changedSinceRead: true,
      path: "greet.html",
      replacedDiff: "@@ -1 +1 @@\n-mine\n+new",
    };
    const words = "This write replaced that version; /undo brings it back.";
    for (const surface of ["card", "line"] as const) {
      expect(replacedChangeNotice(result, surface, true)).toContain(words);
      expect(replacedChangeNotice(result, surface)).not.toContain("/undo");
    }
  });

  it("is a short line in both chats, with the name of the file", () => {
    expect(changedSinceRead(REFUSED)).toBe("greet.html");
    expect(changedSinceRead("Not written: greet.html has 9 bytes")).toBeUndefined();
    const card = formatTuiToolNotRun("file_write", REFUSED) ?? "";
    expect(whyToolDidNotRun(card)).toBe("greet.html has changed since Omega read it");
  });
});

describe("a whole new text over a file that Omega has not read in this chat", () => {
  const said = async (before: string | Uint8Array, after: string) => {
    writeFileSync(at("old.txt"), before);
    history = { ...history, undoStack: [] };
    return wroteOver(await write(after, {}, "old.txt")).said;
  };

  it("is written, and the person hears what was there", async () => {
    expect(await said(PAGE, "new\n")).toBe(
      "Wrote old.txt anew over the 3 lines that were there; /undo brings them back.",
    );
    expect(await said("one\n", "new\n")).toBe(
      "Wrote old.txt anew over the line that was there; /undo brings it back.",
    );
    expect(await said(Uint8Array.of(0xff, 0xfe, 0x00), "new\n")).toBe(
      "Wrote old.txt anew over what was there; /undo brings it back.",
    );
  });

  it("shows signs in the name that a terminal obeys as signs", async () => {
    save("a\u001b[31mb.txt", "one\n");
    const { said: line } = wroteOver(await write("new\n", {}, "a\u001b[31mb.txt"));
    expect(line).toContain("anew over the line that was there");
    expect(line).not.toContain("\u001b");
  });

  it("is not mentioned when no line is gone", async () => {
    expect(await said("", "new\n")).toBeUndefined();
    expect(await said("one\n", "one\ntwo\n")).toBeUndefined();
  });

  it("says when /undo has not kept it", () => {
    const before = { text: "one\ntwo\n", isText: true };
    expect(wroteAnew("old.txt", before, "new\n", "it is larger than 64 MB")).toBe(
      "Wrote old.txt anew over the 2 lines that were there; /undo cannot bring them back: it is larger than 64 MB.",
    );
  });

  it("is not mentioned for a new file, or for one that Omega read or wrote before", async () => {
    expect(wroteOver(await write("x\n", {}, "fresh.txt")).said).toBeUndefined();
    expect(wroteOver(await write("y\n", {}, "fresh.txt")).said).toBeUndefined();
    await read();
    expect(wroteOver(await write("z\n")).said).toBeUndefined();
  });
});
