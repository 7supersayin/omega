/** A long file goes along with its start and its end, and says so. A script gets the first 400 lines, as ever. */
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPinnedContext } from "./context-files.js";
import { previewInputCost } from "./input-cost-preview.js";
import { resolveFileMentions } from "./input-workflow.js";
import { startAndEnd } from "./start-and-end.js";

const log = (lines: number): string =>
  Array.from({ length: lines }, (_, at) => `line ${at + 1} of the log\n`).join("");
let shop: string;
let sandbox: LocalSandbox;
beforeEach(() => {
  shop = mkdtempSync(path.join(tmpdir(), "omega-start-and-end-"));
  sandbox = new LocalSandbox(shop);
});
afterEach(() => rmSync(shop, { recursive: true, force: true }));
const put = (name: string, text: string | Uint8Array): void =>
  writeFileSync(path.join(shop, name), text);

describe("a long text", () => {
  it("has its first 100 and its last 300 lines, and says which", () => {
    const { text, cut } = startAndEnd(Buffer.from(log(5000)));
    const rows = text.split("\n");
    expect(rows[0]).toBe("line 1 of the log");
    expect(rows[99]).toBe("line 100 of the log");
    expect(rows[100]).toBe(
      "[Omega left out lines 101 to 4700 here. The file on the disk has them: read or search it there.]",
    );
    expect(rows[101]).toBe("line 4701 of the log");
    expect(rows.slice(-2)).toEqual(["line 5000 of the log", ""]);
    expect(cut).toEqual({
      shown: "lines 1 to 100 and 4701 to 5000 of 5000",
      said: "has 5,000 lines. Omega gets the first 100 and the last 300, and can look up the rest.",
    });
  });

  it.each([
    ["nothing", ""],
    ["one line", "a"],
    ["400 lines", log(400)],
    ["450 lines", log(450)],
    ["450 lines without a break at the end", log(450).slice(0, -1)],
    ["Windows line ends", log(20).replaceAll("\n", "\r\n")],
  ])("%s goes along whole", (_what, text) => {
    expect(startAndEnd(Buffer.from(text))).toEqual({ text });
  });

  it("is cut from 451 lines on, where that spares more than it costs to say", () => {
    for (const text of [log(451), log(451).slice(0, -1)])
      expect(startAndEnd(Buffer.from(text)).cut?.shown).toBe(
        "lines 1 to 100 and 152 to 451 of 451",
      );
  });

  it("with few but long lines stays small, and keeps lines whole", () => {
    const wide = Array.from({ length: 300 }, (_, at) => `w${at + 1} ${"x".repeat(3000)}`).join(
      "\n",
    );
    const { text, cut } = startAndEnd(Buffer.from(wide));
    expect(text.length).toBeLessThan(121_000);
    expect(cut?.shown).toBe("lines 1 to 9 and 272 to 300 of 300");
    expect(text).toContain("w9 xxx");
    expect(text.endsWith(`w300 ${"x".repeat(3000)}`)).toBe(true);
  });

  it("of one single line is cut between two letters, never inside one", () => {
    const { text, cut } = startAndEnd(Buffer.from(`<${"नमस्ते".repeat(60_000)}>`));
    expect(text).not.toContain("\ufffd");
    expect(text.startsWith("<न")).toBe(true);
    expect(text.endsWith(">")).toBe(true);
    expect(Buffer.byteLength(text)).toBeLessThan(121_000);
    expect(cut?.shown).toBe("the first 30 kB and the last 90 kB of 1.1 MB");
    expect(cut?.said).toBe(
      "is 1.1 MB long. Omega gets its start and its end, and can look up the rest.",
    );
  });
});

describe("a big file behind @", () => {
  it("goes along with its start and its end, for the model and in the words for the person", async () => {
    put("big.log", `${log(4999)}FATAL the price service refused\n`);
    const { input, notices } = await resolveFileMentions("why does @big.log fail", sandbox, {
      forPerson: true,
    });
    expect(input).toContain(
      'Referenced files:\n<file path="big.log" shown="lines 1 to 100 and 4701 to 5000 of 5000">\nline 1 of the log\n',
    );
    expect(input.endsWith("FATAL the price service refused\n\n</file>")).toBe(true);
    expect(notices).toEqual([
      "  \u21b3 big.log has 5,000 lines. Omega gets the first 100 and the last 300, and can look up the rest.",
    ]);
  });

  it("a small file, a range and a folder are the same bytes as for a script", async () => {
    put("small.txt", "one\ntwo\n");
    put("big.log", log(5000));
    for (const question of [
      "read @small.txt",
      "read @big.log:20-30",
      "what is in @./",
      "read @gone.txt",
    ])
      expect(await resolveFileMentions(question, sandbox, { forPerson: true })).toEqual(
        await resolveFileMentions(question, sandbox),
      );
  });

  it("is what it always was for a script: the first 400 lines", async () => {
    put("big.log", log(5000));
    const { input, notices } = await resolveFileMentions("why does @big.log fail", sandbox);
    expect(input).toBe(
      `why does @big.log fail\n\nReferenced files:\n<file path="big.log">\n${log(400).slice(0, -1)}\n</file>`,
    );
    expect(notices).toEqual(["  \u21b3 included big.log (truncated to first 400 lines)"]);
  });

  it("larger than anybody waits for: says that the end is missing", async () => {
    put("huge.log", log(5000));
    truncateSync(path.join(shop, "huge.log"), 3_000_000_000);
    const { input, notices } = await resolveFileMentions("why does @huge.log fail", sandbox, {
      forPerson: true,
    });
    expect(input).toContain(
      'shown="lines 1 to 400. The file is larger than 64 MB, and its end is not here"',
    );
    expect(input).toContain("[Omega left out all that follows, also the end.");
    expect(notices).toEqual([
      "  \u21b3 huge.log is larger than 64 MB. Omega gets only its start, not its end, and can look up the rest.",
    ]);
  });

  it("costs before Enter what it costs after it", async () => {
    put("wide.log", `${"x".repeat(3000)}\n`.repeat(300));
    const before = await previewInputCost("read @wide.log", sandbox, undefined, undefined, {
      forPerson: true,
    });
    expect(before?.tokens).toBeLessThan(31_000);
    expect((await previewInputCost("read @wide.log", sandbox))?.tokens).toBeGreaterThan(200_000);
  });
});

describe("a big file of /add", () => {
  const pins = [{ path: "big.log", mode: "read-only", addedAt: "" }] as const;
  it("has its start and its end in the chat, and its first 400 lines in a script", async () => {
    put("big.log", log(5000));
    const chat = await applyPinnedContext("why", pins, sandbox, { forPerson: true });
    expect(chat.input).toContain(
      '<pinned-file path="big.log" mode="read-only" shown="lines 1 to 100 and 4701 to 5000 of 5000">',
    );
    expect(chat.input).toContain("line 5000 of the log");
    expect(chat.notices).toEqual([
      "  \u21b3 pinned context: 1 item. big.log has 5,000 lines. Omega gets the first 100 and the last 300, and can look up the rest.",
    ]);
    const script = await applyPinnedContext("why", pins, sandbox);
    expect(script.input).toContain(
      '<pinned-file path="big.log" mode="read-only" truncated="first-400-lines">',
    );
    expect(script.notices).toEqual(["  \u21b3 pinned context: 1 item"]);
  });
});
