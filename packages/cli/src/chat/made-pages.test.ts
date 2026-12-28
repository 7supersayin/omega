import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject, RuntimeMiddlewareToolResultContext } from "@omega/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CHAT_AGENT_ID } from "./agent-runtime.js";
import {
  createMadePages,
  factsOf,
  unseenLines,
  webFilesNamedIn,
  whatWasSeen,
  withPagesSeen,
} from "./made-pages.js";
import { NO_BROWSER, NOT_STARTED, type PageLook } from "./page-look.js";

type Look = (signal?: AbortSignal, isShown?: boolean) => Promise<string | undefined>;

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "made-pages-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const PAGE = "<!doctype html><h1>x</h1>";
const put = (name: string, text = PAGE): void => {
  mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
  writeFileSync(path.join(folder, name), text);
};
const clean = (page: string): PageLook => ({
  page,
  opened: true,
  judged: true,
  faults: [],
  seen: [],
});

/** One run of the chat: what it calls, and whether an answer would wait for a look. */
function run(
  options: {
    readonly found?: (page: string) => PageLook;
    readonly isTrusted?: () => boolean;
    readonly agent?: string;
    readonly wish?: () => string;
  } = {},
) {
  const opened: string[] = [];
  const rows: string[] = [];
  const unseen: string[] = [];
  const { middleware, seen } = createMadePages({
    workspaceRoot: folder,
    isTrusted: options.isTrusted ?? (() => true),
    ...(options.wish === undefined ? {} : { wish: options.wish }),
    onLook: (page, seen) => rows.push(seen === undefined ? `opening ${page}` : factsOf(seen)),
    onUnseen: (line) => unseen.push(line),
    look: async (_root, page) => {
      opened.push(page);
      return (options.found ?? clean)(page);
    },
  });
  let context = { agent: { id: options.agent ?? CHAT_AGENT_ID }, state: new Map() };
  const beforeEnd = (
    middleware as unknown as Record<symbol, (context: unknown) => Look | undefined>
  )[Symbol.for("omega.runtime.before-end")]!;
  beforeEnd(context);
  return {
    opened,
    rows,
    unseen,
    seen,
    async calls(name: string, args: JsonObject, ok = true): Promise<void> {
      const call = { id: "1", name, arguments: args };
      await middleware.afterTool!({ id: "1", name, ok, content: "" }, {
        ...context,
        call,
      } as unknown as RuntimeMiddlewareToolResultContext);
    },
    /** A call and the files it writes. */
    async makes(name: string, args: JsonObject, files: Record<string, string>): Promise<void> {
      const call = { id: "1", name, arguments: args };
      const at = { ...context, call } as unknown as RuntimeMiddlewareToolResultContext;
      expect(await middleware.beforeTool!(call, at)).toBeUndefined();
      for (const [file, text] of Object.entries(files)) put(file, text);
      await middleware.afterTool!({ id: "1", name, ok: true, content: "" }, at);
    },
    /** What goes to the model. */
    sends(messages: readonly object[]): void {
      void middleware.beforeModel!({ messages } as never, context as never);
    },
    nextMessage(): void {
      context = { ...context, state: new Map() };
      beforeEnd(context);
    },
    waits: (): boolean => beforeEnd(context) !== undefined,
    look: (): Look | undefined => beforeEnd(context),
    answers: async (): Promise<string | undefined> => await beforeEnd(context)?.(undefined),
  };
}

it("opens a page once after it was made, and again only after a change, three times at the most", async () => {
  const chat = run();
  expect(chat.waits()).toBe(false);
  put("index.html");
  await chat.calls("file_write", { path: "index.html" });
  await chat.calls("edit_file", { path: path.join(folder, "index.html") });
  // Nothing is wrong, so the person gets the answer that is there.
  expect(await chat.answers()).toBeUndefined();
  expect(chat.waits()).toBe(false);
  for (let change = 0; change < 4; change += 1) {
    await chat.calls("edit_file", { path: "index.html" });
    await chat.answers();
  }
  expect(chat.opened).toEqual(["index.html", "index.html", "index.html"]);
  expect(chat.rows.slice(-2)).toEqual([
    "opening index.html",
    "- It opened, with no error in the console and no file missing.",
  ]);
});

it("opens the page a changed script belongs to", async () => {
  put("web/index.html", '<!doctype html><script src="js/game.js"></script>');
  put("web/js/game.js", "1");
  put("lib/add.js", "1");
  const chat = run();
  await chat.calls("edit_file", { path: "lib/add.js" });
  expect(chat.waits()).toBe(false);
  await chat.calls("edit_file", { path: "web/js/game.js" });
  await chat.answers();
  expect(chat.opened).toEqual([path.join("web", "index.html")]);
});

it("counts a page a command names when the command changed it, and no other", async () => {
  put("old.html");
  utimesSync(path.join(folder, "old.html"), new Date(0), new Date(0));
  put("sub/new.html");
  const chat = run();
  await chat.calls("shell", { command: "cat old.html | wc -l; git checkout main" });
  expect(chat.waits()).toBe(false);
  await chat.calls("shell", { command: "cd sub && cat > new.html" });
  await chat.answers();
  expect(chat.opened).toEqual([path.join("sub", "new.html")]);
});

it("counts nothing of a call that was refused or stopped", async () => {
  put("index.html");
  put("game/package.json", '{"devDependencies":{"vite":"1"}}');
  const chat = run();
  await chat.calls("shell", { command: "cat > index.html" }, false);
  await chat.calls("file_write", { path: "index.html" }, false);
  await chat.calls("file_move", { from: "a.html", to: "index.html" }, false);
  expect(chat.waits()).toBe(false);
  await chat.calls("shell", { command: "cat > index.html" });
  expect(chat.waits()).toBe(true);
});

it("finds the names that one expression over the whole command finds", () => {
  const whole = (command: string): readonly string[] =>
    command.match(/[^\s'"`;&|<>()=]+\.(?:html?|m?js|css)\b/giu) ?? [];
  expect(webFilesNamedIn("cd app && cp a.html b/c.htm; sed -i x 'my page.html' > out.JS")).toEqual([
    ...["a.html", "b/c.htm", "page.html", "out.JS"],
  ]);
  expect(webFilesNamedIn("a.html,b.css.map .html x.htmlx a.b.mjs--c")).toEqual([
    ...["a.html,b.css", "a.b.mjs"],
  ]);
  const parts = [
    ...["a", ".", ".html", ".htm", ".js", ".mjs", ".css", ".HTML", "/", "-", "_", "b1", ",", "x"],
    ...[" ", "\n", "'", '"', "=", ";", "&", "|", "<", ">", "(", ")", "é", "ſ", "K", "😀", "\ud83d"],
  ];
  let seed = 5;
  const next = (most: number): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % most;
  };
  for (let count = 0; count < 20_000; count += 1) {
    const command = Array.from({ length: 1 + next(12) }, () => parts[next(parts.length)]).join("");
    expect(webFilesNamedIn(command), JSON.stringify(command)).toEqual(whole(command));
  }
});

it.each(["A", "…", "a.", ".html", "a/", "😀"])("reads a very long command at once (%#)", (sign) => {
  const command = `cat > page.html <<E\n<p>${sign.repeat(100_000)}</p>\nE`;
  const from = performance.now();
  expect(webFilesNamedIn(command)[0]).toBe("page.html");
  expect(performance.now() - from).toBeLessThan(500);
});

it("counts what the agents it started made", async () => {
  put("old.html");
  utimesSync(path.join(folder, "old.html"), new Date(0), new Date(0));
  const chat = run();
  put("game/index.html");
  put("node_modules/x/index.html");
  await chat.calls("delegate_to_society", { objective: "x" });
  await chat.answers();
  expect(chat.opened).toEqual([path.join("game", "index.html")]);
});

it.each([
  [
    "a page of a project that is built first",
    "index.html",
    PAGE,
    { "package.json": '{"devDependencies":{"vite":"^7"}}' },
  ],
  [
    "a page that loads TypeScript",
    "index.html",
    '<!doctype html><script type="module" src="/src/main.tsx"></script>',
    {},
  ],
  ["a template of a server", "index.html", "<!doctype html>{% block x %}", {}],
  ["a page of the tests", "test/index.html", PAGE, {}],
  ["a piece of a page", "row.html", "<li>x</li>", {}],
  ["a file outside the folder", "../index.html", PAGE, {}],
] as const)("leaves %s alone", async (_what, page, text, others) => {
  for (const [name, content] of Object.entries(others)) put(name, content);
  if (!page.startsWith("..")) put(page, text);
  const chat = run();
  await chat.calls("file_write", { path: page });
  expect(chat.waits()).toBe(false);
});

it("leaves the work of another agent, a failed write and a page that is gone alone", async () => {
  put("index.html");
  const helper = run({ agent: "researcher" });
  await helper.calls("file_write", { path: "index.html" });
  expect(helper.waits()).toBe(false);
  const chat = run();
  await chat.calls("file_write", { path: "index.html" }, false);
  expect(chat.waits()).toBe(false);
  await chat.calls("file_write", { path: "index.html" });
  rmSync(path.join(folder, "index.html"));
  expect(await chat.answers()).toBeUndefined();
});

it("does not open a page of a folder that is not trusted, and says so", async () => {
  put("index.html");
  const chat = run({ isTrusted: () => false });
  await chat.calls("file_write", { path: "index.html" });
  expect(await chat.answers()).toBeUndefined();
  expect(chat.unseen).toEqual([
    "I did not open index.html to try it, because this folder is not trusted. /trust allows it, then say: try it.",
  ]);
  expect(chat.opened).toEqual([]);
});

it("opens three pages at the most, the first page of a folder before the others, and the rest when asked", async () => {
  let said = "make five pages";
  const chat = run({ wish: () => said });
  for (const name of ["a.html", "b.html", "c.html", "index.html", "z.html"]) {
    put(name);
    await chat.calls("file_write", { path: name });
  }
  expect(await chat.answers()).toBeUndefined();
  expect(chat.opened).toEqual(["index.html", "a.html", "b.html"]);
  expect(chat.unseen).toEqual([
    "I did not open c.html, z.html to try them, because I open three pages at most for one message. Say: try the rest.",
  ]);
  said = "try the rest";
  chat.nextMessage();
  expect(await chat.answers()).toMatch(/c\.html:\n- It opened[^]*z\.html:\n- It opened/u);
  expect(chat.opened).toEqual(["index.html", "a.html", "b.html", "c.html", "z.html"]);
  expect(chat.waits()).toBe(false);
});

it("opens the page that is new in this message before those that only share a style with it", async () => {
  const linked = '<!doctype html><link rel="stylesheet" href="style.css"><h1>x</h1>';
  for (const name of ["index.html", "contact.html", "prices.html"]) put(name, linked);
  for (const [name, args] of [
    ["file_write", { path: "quiz.html" }],
    ["file_write", { path: path.join(folder, "quiz.html") }],
    ["file_move", { from: "draft.txt", to: "quiz.html" }],
    ["shell", { command: "cat > quiz.html <<'X'\n<h1>x</h1>\nX" }],
  ] as const) {
    const chat = run();
    await chat.makes(name, args, { "quiz.html": linked });
    await chat.makes("file_write", { path: "style.css" }, { "style.css": "h1 { color: red }" });
    await chat.answers();
    expect(chat.opened, JSON.stringify(args)).toEqual(["quiz.html", "index.html", "contact.html"]);
    expect(chat.unseen).toEqual([expect.stringMatching(/^I did not open prices\.html to try it/u)]);
    rmSync(path.join(folder, "quiz.html"));
  }
  // One that could not be opened in its message is still the new one in the next.
  let isTrusted = false;
  let said = "make a quiz";
  const later = run({ isTrusted: () => isTrusted, wish: () => said });
  await later.makes("file_write", { path: "quiz.html" }, { "quiz.html": linked });
  await later.makes("file_write", { path: "style.css" }, { "style.css": "h1 { color: green }" });
  await later.answers();
  expect(later.opened).toEqual([]);
  isTrusted = true;
  said = "try it";
  later.nextMessage();
  await later.answers();
  expect(later.opened).toEqual(["quiz.html", "index.html", "contact.html"]);
  rmSync(path.join(folder, "quiz.html"));
  // A page that was there already is no new one.
  put("quiz.html", linked);
  const chat = run();
  await chat.makes("file_write", { path: "quiz.html" }, { "quiz.html": linked });
  await chat.makes("file_write", { path: "style.css" }, { "style.css": "h1 { color: blue }" });
  await chat.answers();
  expect(chat.opened).toEqual(["index.html", "contact.html", "prices.html"]);
});

it("lets the answer appear while it is written, but not when the person says: try it", async () => {
  put("index.html");
  let isTrusted = false;
  let said = "make a page";
  const chat = run({ isTrusted: () => isTrusted, wish: () => said });
  const isHeld = (): boolean =>
    (chat.look() as unknown as Record<symbol, unknown>)[Symbol.for("omega.runtime.holds-answer")] ===
    true;
  await chat.calls("file_write", { path: "index.html" });
  expect(isHeld()).toBe(false);
  await chat.answers();
  isTrusted = true;
  said = "try it";
  chat.nextMessage();
  expect(isHeld()).toBe(true);
  expect(await chat.answers()).toContain("Your answer has not been shown yet");
});

it("tells the model that a shown answer stands on the screen", async () => {
  put("index.html");
  const chat = run({ found: (page) => ({ ...clean(page), faults: ["the window stays empty"] }) });
  for (const [isShown, words] of [
    [true, "has your answer on the screen already"],
    [false, "has not been shown yet"],
  ] as const) {
    await chat.calls("file_write", { path: "index.html" });
    expect(await chat.look()!(undefined, isShown)).toContain(words);
  }
});

it("names below the answer what stands on a new page and in nobody's words", async () => {
  const words = "Sonnenklang\nLindenstrasse 12, 79100 Freiburg\nhallo@sonnenklang-freiburg.de";
  const typed = "a page for my music school Sonnenklang, Lindenstrasse 12, Freiburg";
  const says = (text: string) => ({ role: "user", content: text });
  const makes = (path: string) => ({
    role: "assistant",
    content: "",
    toolCalls: [{ id: "w", name: "file_write", arguments: { path, content: words } }],
  });
  const wrote = { role: "tool", toolCallId: "w", content: words };
  const read = [
    { role: "assistant", content: "", toolCalls: [{ id: "r", name: "file_read", arguments: { path: "info.txt" } }] },
    { role: "tool", toolCallId: "r", content: words },
  ];
  const lines = async (messages: readonly object[], isNew = true): Promise<readonly string[]> => {
    const chat = run({ found: (page) => ({ ...clean(page), words }) });
    if (!isNew) put("index.html");
    chat.sends(messages);
    await chat.makes("file_write", { path: "index.html" }, { "index.html": PAGE });
    await chat.answers();
    // Said once.
    await chat.makes("file_write", { path: "index.html" }, { "index.html": PAGE });
    await chat.answers();
    rmSync(path.join(folder, "index.html"));
    return chat.unseen;
  };
  // Its own page read again is no source, whichever tool shows it.
  const again = [
    { role: "assistant", content: "", toolCalls: [{ id: "a", name: "shell", arguments: { command: "cat index.html" } }] },
    { role: "tool", toolCallId: "a", content: words },
  ];
  expect(await lines([says(typed), makes("index.html"), wrote, ...again])).toEqual([
    "Not in your words, please check before you publish: 79100 Freiburg, hallo@sonnenklang-freiburg.de.",
  ]);
  expect(await lines([says(words), makes("index.html"), wrote])).toEqual([]);
  expect(await lines([says(typed), ...read, makes("index.html"), wrote])).toEqual([]);
  expect(await lines([says(typed)], false)).toEqual([]);
});

it("says for each page why it was not opened, and opens it when the person says so after /trust", async () => {
  let isTrusted = false;
  let said = "make me a game";
  const broken = (page: string): PageLook => ({ ...clean(page), faults: ["the car vanishes"] });
  const chat = run({ isTrusted: () => isTrusted, wish: () => said, found: broken });
  put("game.html");
  await chat.calls("file_write", { path: "game.html" });
  expect(await chat.answers()).toBeUndefined();
  // Not again for the same page, but for the next one.
  chat.nextMessage();
  await chat.calls("edit_file", { path: "game.html" });
  put("help.html");
  await chat.calls("file_write", { path: "help.html" });
  await chat.answers();
  expect(chat.unseen.map((line) => /open (\S+) to try it, because this folder/u.exec(line)?.[1])).toEqual(
    ["game.html", "help.html"],
  );
  // Asked for while it still cannot be: the person hears why once more.
  said = "Known facts about the user: likes to try things.\n\nok, try it";
  chat.nextMessage();
  expect(await chat.answers()).toBeUndefined();
  expect(chat.unseen).toHaveLength(3);
  isTrusted = true;
  // An ordinary message leaves the game alone, also when a file of it is broken.
  said = "what is 17% of 240?";
  chat.nextMessage();
  expect(chat.waits()).toBe(false);
  said = "try it";
  expect(await chat.answers()).toMatch(/game\.html:\n- Wrong: the car vanishes\.[^]*Repair what you made/u);
  expect(chat.opened).toEqual(["game.html", "help.html"]);
});

it("names three of many pages", () => {
  const looks = ["a", "b", "c", "d", "e"].map((page) => ({ ...clean(page), opened: false, judged: false, why: NO_BROWSER }));
  expect(unseenLines(looks)[0]).toContain("I did not open a, b, c and 2 more to try them, because");
});

it("ends the row, and the answer goes on, when the look itself fails", async () => {
  put("index.html");
  const chat = run({
    found: () => {
      throw new Error("no room on the disk\n at x");
    },
  });
  await chat.calls("file_write", { path: "index.html" });
  expect(await chat.answers()).toBeUndefined();
  expect(chat.unseen).toEqual([
    "I did not open index.html to try it: it could not be opened here: Error: no room on the disk.",
  ]);
  expect(chat.rows.at(-1)).toContain("It was not opened");
});

it("says in plain words that the browser does not start, and what helps", async () => {
  put("index.html");
  const why = `${NOT_STARTED}: libnspr4.so is missing`;
  const chat = run({
    found: (page) => ({ ...clean(page), opened: false, judged: false, why }),
  });
  await chat.calls("file_write", { path: "index.html" });
  await chat.answers();
  expect(chat.unseen).toEqual([
    "I did not open index.html to try it, because the browser that I use here does not start on this computer. Install Google Chrome, then say: try it.",
  ]);
  // What is missing stands in the list of steps.
  expect(chat.rows.at(-1)).toContain("libnspr4.so");
});

it("tells the model what to say for each end of a look", () => {
  const broken: PageLook = { ...clean("index.html"), faults: ["the window stays empty"] };
  const answer =
    /give the person your whole answer to their own message, as if for the first time[^\n]*$/u;
  expect(whatWasSeen([broken], false)).toMatch(
    /- Wrong: the window stays empty\.\n\n[^\n]*\n\nRepair what you made or broke in this conversation\. If a fault was there before/u,
  );
  expect(whatWasSeen([broken], false)).toMatch(answer);
  expect(whatWasSeen([broken], true)).toMatch(answer);
  expect(whatWasSeen([broken], true)).toMatch(/say what still does not work\.$/u);
  expect(whatWasSeen([broken], true)).not.toContain("Repair what");
  // Behind an answer that the person has read only the news follow.
  for (const isLast of [false, true]) {
    const said = whatWasSeen([broken], isLast, true);
    expect(said).toContain("The person has your answer on the screen already.");
    expect(said).toContain("Do not write your answer again");
    expect(said).not.toMatch(/not been shown|whole answer/u);
    expect(said.includes("Repair what you made")).toBe(!isLast);
  }
  const none = { ...clean("b.html"), opened: false, judged: false, why: NO_BROWSER };
  expect(whatWasSeen([broken, none], false)).toContain(`- It was not opened: ${NO_BROWSER}.`);
  expect(factsOf({ ...clean("index.html"), judged: false })).toBe(
    "- It opened. Whether it works could not be judged here.",
  );
});

it("says once in a chat that a page needs the internet, so nobody saw whether it works", async () => {
  put("index.html");
  const chat = run({
    found: (page) => ({ ...clean(page), judged: false, seen: ["it loads code from cdn.example"] }),
  });
  await chat.calls("file_write", { path: "index.html" });
  expect(await chat.answers()).toBeUndefined();
  const line = "I opened index.html, but could not try whether it works: it loads code from cdn.example.";
  expect(chat.unseen).toEqual([line]);
  await chat.calls("edit_file", { path: "index.html" });
  expect(await chat.answers()).toBeUndefined();
  expect(chat.rows.at(-1)).toContain("could not be judged here");
  expect(chat.unseen).toEqual([line]);
});

const VITE = '{"scripts":{"build":"vite build"},"devDependencies":{"vite":"^6"}}';
const SOURCES = { "game/package.json": VITE, "game/index.html": PAGE, "game/src/main.js": "1" };
const BUILT = { "game/dist/index.html": PAGE, "game/dist/assets/a.js": "1" };
const MAKE = { command: "mkdir -p game/src && cd game && cat > package.json <<X\n{}\nX\nnpm run build" };
const inFolder = (name: string, files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [file.replace(/^game\//u, `${name}/`), text]),
  );
const later = (seconds: number, ...files: string[]): void => {
  for (const file of files)
    utimesSync(path.join(folder, file), new Date(), new Date(Date.now() + seconds * 1_000));
};

it("opens the built page of a project it made, in the message that made it and in a later one", async () => {
  const chat = run();
  await chat.makes("shell", MAKE, { ...SOURCES, ...BUILT });
  expect(await chat.answers()).toBeUndefined();
  expect(chat.opened).toEqual([path.join("game", "dist", "index.html")]);
  // Each state of it is looked at once.
  expect(chat.waits()).toBe(false);
  // "go on": the project is still the one that Omega made.
  chat.nextMessage();
  expect(chat.waits()).toBe(false);
  await chat.makes("edit_file", { path: "game/src/main.js" }, { "game/src/main.js": "2" });
  await chat.makes("shell", { command: "npm run build", cwd: "game" }, BUILT);
  later(1, "game/src/main.js");
  later(2, "game/dist/index.html");
  await chat.answers();
  expect(chat.opened).toHaveLength(2);
});

it("does not judge a page that was built before the last change, and says so", async () => {
  const chat = run();
  await chat.makes("shell", MAKE, { ...SOURCES, ...BUILT });
  later(5, "game/src/main.js");
  expect(await chat.answers()).toBeUndefined();
  expect(chat.unseen).toEqual([
    `I did not open ${path.join("game", "index.html")} to try it, because it was built before the last change. Say: build it and try it.`,
  ]);
  expect(chat.opened).toEqual([]);
  later(9, "game/src/main.js");
  expect(await chat.answers()).toBeUndefined();
});

it("says that a project it made is not built", async () => {
  const chat = run();
  await chat.makes("file_write", { path: "game/package.json" }, SOURCES);
  expect(await chat.answers()).toBeUndefined();
  expect(chat.unseen).toEqual([
    expect.stringContaining("because it has to be built first. Say: build it and try it."),
  ]);
});

it("knows a project of its own by its package.json, whatever its name or its words say", async () => {
  const chat = run();
  const make = "npm create vite@latest flappy-clone && cd flappy-clone && npm run build";
  await chat.makes("shell", { command: make }, inFolder("flappy-clone", { ...SOURCES, ...BUILT }));
  await chat.answers();
  expect(chat.opened).toEqual([path.join("flappy-clone", "dist", "index.html")]);
  // Moved by itself it stays its own.
  await chat.makes("shell", { command: "mv flappy-clone 'my game'" }, inFolder("my game", { ...SOURCES, ...BUILT }));
  await chat.answers();
  expect(chat.opened).toHaveLength(2);
});

it.each([
  ["was there before", "cd game && npm run build", SOURCES],
  ["gets its first build tool", "cd game && npm i -D vite && npx vite build", { "game/package.json": "{}" }],
  ["is a copy of one that was there", "cp -r old game && cd game && npm run build", inFolder("old", SOURCES)],
  ["was cloned", "git -C . clone https://example.com/game && cd game && npm run build", {}],
  ["was fetched", "npx degit someone/game game && cd game && npm run build", {}],
  ["was unpacked", "unzip -q game.zip && cd game && npm run build", {}],
  ["lies on another branch", "git switch web && npm --prefix game run build", {}],
])("leaves a project that %s alone", async (_what, command, there) => {
  for (const [file, text] of Object.entries(there)) put(file, text);
  const chat = run();
  await chat.makes("shell", { command }, { ...SOURCES, ...BUILT });
  expect(chat.waits()).toBe(false);
});

it("looks at no name on another computer, for nobody has said yes yet", async () => {
  // Two slashes in front: here the same folder, on Windows a share of a computer called so.
  const share = `/${path.join(folder, "game")}`;
  for (const [name, args] of [
    ["shell", { command: "npm run build", cwd: share }],
    ["shell", { command: `cd ${share} && npm run build` }],
    ["shell", { command: `node make.js ${share}` }],
    ["file_write", { path: `${share}/package.json` }],
  ] as const) {
    const chat = run();
    await chat.makes(name, args, { ...SOURCES, ...BUILT });
    expect(chat.waits(), JSON.stringify(args)).toBe(false);
    rmSync(path.join(folder, "game"), { recursive: true });
  }
});

it("reads a command that goes to many folders at once", async () => {
  const chat = run();
  const names = Array.from({ length: 40 }, (_, at) => `app${at}`);
  for (const name of names) put(`${name}/index.html`);
  const command = names.map((name) => `(cd ${name} && npm ci)`).join("; ");
  const start = performance.now();
  await chat.makes("shell", { command }, {});
  expect(performance.now() - start).toBeLessThan(1_000);
});

it("says once in a chat why no page is opened, and opens pages again when it can", async () => {
  put("index.html");
  put("b.html");
  let canOpen = false;
  const chat = run({
    found: (page) =>
      canOpen ? clean(page) : { ...clean(page), opened: false, judged: false, why: NO_BROWSER },
  });
  const makes = async (...names: string[]): Promise<string | undefined> => {
    for (const path of names) await chat.calls("edit_file", { path });
    return await chat.answers();
  };
  // The answer stays as it is: the model is not asked to write it again without what it has checked.
  expect(await makes("index.html", "b.html")).toBeUndefined();
  expect(chat.unseen).toEqual([
    "I did not open index.html, b.html to try them, because there is no browser on this computer that I can use. Install Google Chrome, then say: try it.",
  ]);
  expect(chat.rows).toEqual(["opening index.html", expect.stringContaining("It was not opened")]);
  expect(await makes("index.html")).toBeUndefined();
  expect(chat.rows).toHaveLength(2);
  expect(chat.unseen).toHaveLength(1);
  canOpen = true;
  expect(await makes("index.html")).toBeUndefined();
  expect(chat.rows.slice(2)).toEqual([
    "opening index.html",
    "- It opened, with no error in the console and no file missing.",
  ]);
});

it("tells the check after the answer what was seen, until the page changes again", async () => {
  put("index.html");
  let look: Partial<PageLook> = { seen: ["with W and ↑ held, the picture changes"] };
  const chat = run({ found: (page) => ({ ...clean(page), ...look }) });
  const checked = (): string | undefined =>
    withPagesSeen({ task: "a game", claimedSolution: "Done.", evidence: "STEPS" }, chat.seen)
      .evidence;
  expect(checked()).toBe("STEPS");
  await chat.calls("file_write", { path: "index.html" });
  await chat.answers();
  expect(checked()).toBe(
    "STEPS\n\nOmega itself, not the agent, opened index.html in a browser after the last change: no error in the console, no file missing; with W and ↑ held, the picture changes.",
  );
  await chat.calls("edit_file", { path: "index.html" });
  expect(checked()).toBe("STEPS");
  for (const other of [
    { faults: ["the window stays empty"] },
    { judged: false },
    { opened: false, judged: false },
  ]) {
    look = other;
    await chat.answers();
    expect(checked()).toBe("STEPS");
    await chat.calls("edit_file", { path: "index.html" });
  }
});
