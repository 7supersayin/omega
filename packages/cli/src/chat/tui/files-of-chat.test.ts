import path from "node:path";
import type { Message } from "@omega/core";
import { describe, expect, it } from "vitest";
import { isInFolderOf, kindOfFile, namesOfChat, whyOfChat } from "./files-of-chat.js";

const ROOT = path.resolve("/work/shop");
const answer = (content: string, createdAt?: string): Message => ({
  role: "assistant",
  content,
  ...(createdAt === undefined ? {} : { createdAt }),
});
const step = (given: Record<string, unknown>): Message =>
  ({
    role: "assistant",
    content: "",
    toolCalls: [{ id: "1", name: "x", arguments: given }],
  }) as Message;
const read = (...messages: Message[]): string[] => [...namesOfChat(ROOT, () => messages).names()];

describe("the files a chat names", () => {
  it("in an answer: as code, as a link, as a word, with a line, and with blanks in signs", () => {
    expect(
      read(
        answer(
          "The page is [ready](city/index.html). See `src/cart.js:12`, out/sales.png, and `docs/How we price.md`.",
        ),
      ),
    ).toEqual(
      expect.arrayContaining([
        "city/index.html",
        "src/cart.js",
        "out/sales.png",
        "docs/How we price.md",
      ]),
    );
  });

  it("a word is no name in an answer, and in a command it can be a folder", () => {
    expect(read(answer("The chart is ready"))).toEqual([]);
    const names = namesOfChat(ROOT, () => []);
    names.note(step({ command: `mkdir -p out && python3 draw.py > '${ROOT}/out/sales.png'` }));
    expect([...names.names()]).toEqual(expect.arrayContaining(["out", "draw.py", "out/sales.png"]));
  });

  it("nothing outside the project, no address, and nothing of what a step writes", () => {
    const names = namesOfChat(ROOT, () => []);
    names.note(
      step({ path: "/etc/passwd", more: "../other/a.js ~/b.js https://example.com/c.js --d.js" }),
    );
    names.note(step({ path: "src/a.js", content: 'import "./hidden.js"', newString: "x.js" }));
    names.note(step({ file_path: "docs/How we price.md" }));
    expect([...names.names()]).toEqual(["src/a.js", "docs/How we price.md"]);
  });

  it("a step that was called with nothing, or with something that is no list of names, says nothing", () => {
    const names = namesOfChat(ROOT, () => []);
    for (const given of [undefined, null, 7, "{bad json", [], { path: null }])
      names.note(step(given as unknown as Record<string, unknown>));
    expect([...names.names()]).toEqual([]);
  });

  it("a file is changed, not made, when a step changed a part of it", () => {
    const names = namesOfChat(ROOT, () => []);
    names.note(step({ path: "src/a.js", oldString: "a", newString: "b" }));
    names.note(step({ path: "src/b.js", content: "b" }));
    expect([names.isEdited("src/a.js"), names.isEdited("src/b.js")]).toEqual([true, false]);
  });

  it("the newest last, no more than ten thousand, and another chat begins with none", () => {
    let messages = [answer("`a.js` `b.js`"), answer("`a.js`")];
    const names = namesOfChat(ROOT, () => messages);
    expect([...names.names()]).toEqual(["b.js", "a.js"]);
    messages = [...messages, answer("`c.js`")];
    expect([...names.names()]).toEqual(["b.js", "a.js", "c.js"]);
    names.note(step({ files: Array.from({ length: 10_050 }, (_, at) => `n${at}.js`) }));
    expect(names.names().size).toBe(10_000);
    messages = [answer("`other.js`")];
    expect([...names.names()]).toEqual(["other.js"]);
  });

  it("the chat writes its rows anew while it answers, and stays the same chat; /new is another one", () => {
    const ask = (content: string): Message => ({ role: "user", content });
    let messages: Message[] = [];
    const names = namesOfChat(ROOT, () => messages, 1_000_000);
    names.names();
    messages = [ask("a chart")];
    names.names();
    messages = [ask("a chart")];
    names.note(step({ command: "cp a.png out/b.png" }));
    messages = [ask("a chart"), answer("It is `out/b.png`.")];
    expect([...names.names()]).toEqual(expect.arrayContaining(["a.png", "out/b.png"]));
    expect(names.since()).toBeLessThanOrEqual(1_000_000);
    messages = [ask("something else")];
    names.note(step({ command: "touch out/c.png" }));
    expect([...names.names()]).toEqual(["touch", "out/c.png"]);
    messages = [];
    expect([...names.names()]).toEqual([]);
  });

  it("an older chat runs since its first message", () => {
    const at = Date.parse("2026-12-01T10:00:00.000Z");
    const names = namesOfChat(ROOT, () => [answer("hello", "2026-12-01T10:00:00.000Z")]);
    names.names();
    expect(at - names.since()).toBeLessThan(5_000);
    expect(names.since()).toBeLessThanOrEqual(at);
    // The saved messages have no time of their own; the saved chat has one.
    const again = namesOfChat(ROOT, () => [answer("hello")]);
    again.openedAgain("2026-12-01T10:00:00.000Z");
    again.names();
    expect(again.since()).toBe(names.since());
  });

  it("a long answer without a blank costs no time", () => {
    const from = performance.now();
    read(answer("`".repeat(50_000)), answer("(".repeat(50_000)), answer(".".repeat(50_000)));
    expect(performance.now() - from).toBeLessThan(500);
  });
});

describe("why a file stands in the list", () => {
  it("what it is and when Omega made it", () => {
    const now = 1_000_000_000_000;
    const ago = (minutes: number): number => now - minutes * 60_000;
    expect(whyOfChat("out/sales.png", true, ago(3), now)).toBe("picture, made 3 min ago");
    expect(whyOfChat("sales.csv", true, ago(0), now)).toBe("table, made just now");
    expect(whyOfChat("src/cart.js", false, ago(125), now)).toBe("changed 2 h ago");
    expect(whyOfChat("src/cart.js", false, ago(60 * 30), now)).toBe("changed 1 day ago");
    expect(whyOfChat("a.html", false, ago(60 * 24 * 3), now)).toBe("page, changed 3 days ago");
    expect(kindOfFile("README")).toBeUndefined();
  });

  it("a folder the chat names holds its files", () => {
    const names = new Set(["out", "dist/app"]);
    expect(isInFolderOf(names, "out/a/b.png")).toBe(true);
    expect(isInFolderOf(names, "dist/other.js")).toBe(false);
    expect(isInFolderOf(names, "out")).toBe(false);
  });
});
