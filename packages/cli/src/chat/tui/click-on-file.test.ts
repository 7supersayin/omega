/** A click on a blue name: what opens, with what, what is said, and what never opens whatever the model writes. */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addressesOfFile,
  fileFinder,
  fileOfOwnAddress,
  type FilePlaces,
  forTerminal,
  howClicksOpen,
  isGone,
  linkNow,
  lookForFilesIn,
  withFiles,
} from "./answer-files.js";
import { answerLinks, openAnswerLink } from "./answer-links.js";
import { clickWords, editorWords, whyNoEditor } from "./run-words.js";
import { chosenNote, ClickOnFile, type ClickSeams, mouseComesHere } from "./click-on-file.js";
import { EDITORS, NO_EDITOR, WINDOW_EDITORS } from "./editor-links.js";
import { osc8Link } from "./markdown-format.js";
import { openAsked, openInEditor } from "./open-file.js";

const MAC = { TERM_PROGRAM: "iTerm.app" };
const APPLE = { TERM_PROGRAM: "Apple_Terminal" };
const vsCode = EDITORS[0]!;
/** No name of an answer is looked up there. */
const onWindows = process.platform === "win32";
const vim = WINDOW_EDITORS.find(({ id }) => id === "vim")!;

let root = "";
let home = "";
let shop = "";
const put = (name: string, mode = 0o644, inside = shop): string => {
  const file = path.join(inside, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "one\n");
  chmodSync(file, mode);
  return file;
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-click-")));
  home = path.join(root, "home");
  shop = path.join(home, "shop");
  mkdirSync(path.join(shop, "src"), { recursive: true });
});
afterEach(() => {
  lookForFilesIn(undefined);
  rmSync(root, { recursive: true, force: true });
});

function chat(more: Partial<ClickSeams> & { readonly env?: NodeJS.ProcessEnv } = {}) {
  const env: NodeJS.ProcessEnv = more.env ?? MAC;
  const seen = {
    started: [] as string[],
    said: [] as string[],
    /** Every form of the last sentence, the longest first. */
    note: [] as readonly string[],
    copied: [] as string[],
    asked: 0,
    chosen: more.editor,
  };
  const places: FilePlaces = {
    folders: () => [shop],
    home,
    env,
    platform: "darwin",
    editor: () => seen.chosen,
    hasMouse: () => true,
  };
  const seamsNow = (): ClickSeams => ({
    platform: "darwin",
    copy: (text) => {
      seen.copied.push(text);
      return "clipboard";
    },
    say: (note) => {
      seen.note = note;
      seen.said.push(note[0]!);
    },
    start: async (command, args) => {
      seen.started.push([command, ...args].join(" "));
      return { opened: true };
    },
    askEditor: () => void (seen.asked += 1),
    programOf: () => undefined,
    editorsHere: () => [vsCode, vim],
    places,
    ...more,
    env,
    editor: seen.chosen,
  });
  const clicks = new ClickOnFile(seamsNow);
  const linkOf = (name: string): string | undefined => fileFinder(places)!(name)?.href;
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
  return {
    seen,
    places,
    clicks,
    seams: seamsNow,
    linkOf,
    /** Clicks on the name as it stands in an answer. */
    click: async (name: string): Promise<void> => {
      const address = linkOf(name);
      expect(address, `${name} is no link`).toBeDefined();
      expect(clicks.open(address!)).toBe(true);
      await settled();
    },
    settled,
  };
}

describe.skipIf(onWindows)("the address of a name, in a chat that has the mouse", () => {
  it("stands for the file and its line in every terminal, and the terminal gets only what it opens itself", () => {
    const file = put("src/cart.ts");
    for (const [env, terminals] of [
      [MAC, `file://${file}#4`],
      [APPLE, ""],
      [{ ...MAC, TMUX: "/tmp/tmux" }, ""],
      [{ ...MAC, SSH_TTY: "/dev/ttys1" }, ""],
    ] as const) {
      const address = chat({ env }).linkOf("src/cart.ts:4")!;
      expect(fileOfOwnAddress(address)).toEqual({ path: file, line: 4 });
      const drawn = `see ${osc8Link("src/cart.ts:4", address)} there`;
      expect(forTerminal(drawn)).toBe(
        `see \u001B]8;;${terminals}\u0007src/cart.ts:4\u001B]8;;\u0007 there`,
      );
    }
  });

  it("is the terminal's own address where the chat does not have the mouse", () => {
    const file = put("src/cart.ts");
    const { places } = chat();
    for (const without of [
      { ...places, hasMouse: () => false },
      { ...places, hasMouse: undefined! },
    ])
      expect(fileFinder(without)!("src/cart.ts")?.href).toBe(`file://${file}`);
  });

  it("holds every sign of a name, and no sign that a measure of the row would count", () => {
    const names = ["a b.md", "(plan) 50% #1 & more!.md", "ä$'+,;=@[x].md", "日本.md"];
    for (const name of names) {
      const file = put(name);
      const address = chat().linkOf(name)!;
      expect(address, name).toMatch(/^omega-file:[-\w/#&.:=?%@~]*$/u);
      expect(fileOfOwnAddress(address)).toEqual({ path: file });
    }
    for (const strange of [
      "https://example.com",
      "file:///x",
      "omega-file:4:src/x&",
      "omega-file:x:/a&",
      "omega-file:1:/%zz&",
    ])
      expect(fileOfOwnAddress(strange)).toBeUndefined();
  });

  it("stands behind the names in a line, in a list, and in the row of /links", () => {
    put("src/cart.js");
    const { places } = chat();
    const parts = withFiles("- the cart: src/cart.js:4, more", fileFinder(places)).filter(
      ({ href }) => href,
    );
    expect(parts.map(({ text }) => text)).toEqual(["src/cart.js:4"]);
    expect(addressesOfFile("src/cart.js", places).own).toMatch(/^omega-file:/u);
  });

  it("changes with the mouse in the rows of /links, which stay in the chat: the message keeps what holds for both", () => {
    put("src/cart.js");
    const places = { ...chat().places, env: { ...MAC, DISPLAY: ":0" } };
    for (const hadMouse of [true, false]) {
      lookForFilesIn({ ...places, hasMouse: () => hadMouse });
      const [link] = answerLinks("src/cart.js:4", shop, [], home, MAC);
      expect(link!.href).toBe(`file://${shop}/src`);
      lookForFilesIn({ ...places, hasMouse: () => false });
      expect(linkNow(link!)).toEqual({ text: "Open", href: `file://${shop}/src` });
      lookForFilesIn(places);
      const now = linkNow(link!);
      expect(now.text).toBe("Open");
      expect(fileOfOwnAddress(now.href!)).toEqual({ path: `${shop}/src/cart.js`, line: 4 });
      expect(forTerminal(osc8Link("Open", now.href!))).toBe(osc8Link("Open", `file://${shop}/src`));
    }
    // A terminal that opens nothing shows the path, as ever, and so does a click that only copies it.
    const [plain] = answerLinks("src/cart.js:4", shop, [], home, APPLE);
    lookForFilesIn({ ...places, hasMouse: () => false });
    expect(linkNow(plain!)).toEqual({ text: `${shop}/src/cart.js` });
    lookForFilesIn({ ...places, env: { ...APPLE, SSH_TTY: "x" } });
    expect(linkNow(plain!)).toEqual({ text: `${shop}/src/cart.js`, href: plain!.own });
    expect(linkNow({ href: "https://example.com/" })).toEqual({
      text: "Open",
      href: "https://example.com/",
    });
  });
});

it.skipIf(onWindows)(
  "every name of a long list is blue, and stays so when it is drawn again at once",
  () => {
    for (let at = 0; at < 260; at += 1) put(`lib/part${at}.js`);
    const places = { ...chat().places, clock: () => 5_000 };
    const linked = (): number => {
      const find = fileFinder()!;
      return Array.from({ length: 260 }, (_, at) => find(`lib/part${at}.js:${at + 1}`)).filter(
        (link) => link?.href,
      ).length;
    };
    lookForFilesIn(places);
    expect([linked(), linked(), linked(), linked()]).toEqual([260, 260, 260, 260]);
    // Where the terminal opens a link nobody looks again before, so nothing is kept.
    lookForFilesIn({ ...places, hasMouse: () => false });
    expect(linked()).toBe(50);
  },
);

it.skipIf(onWindows)(
  "a slow disk does not hold the picture for the many names of a list: as many as ever, and the others with the next ones",
  () => {
    for (let at = 0; at < 260; at += 1) put(`lib/part${at}.js`);
    const linkedWith = (msForALook: number): number[] => {
      let now = 0;
      // Asked before and after each look, and once for a name that is known.
      const clock = () => (now += msForALook);
      lookForFilesIn({ ...chat().places, clock });
      const linked = () => {
        const find = fileFinder()!;
        return Array.from({ length: 260 }, (_, at) => find(`lib/part${at}.js`)).filter(Boolean)
          .length;
      };
      return [linked(), linked()];
    };
    expect(linkedWith(0)).toEqual([260, 260]);
    expect(linkedWith(0.5)).toEqual([260, 260]);
    expect(linkedWith(2)).toEqual([50, 100]);
    // Those of an ordinary answer are looked up, however long it takes, as before.
    expect(linkedWith(20)[0]).toBe(50);
  },
);

it.skipIf(onWindows)(
  "says of a picture that it is not there only when it looked, and may look",
  () => {
    put("out/my plot.png");
    const { places } = chat();
    const find = fileFinder(places)!;
    const none = ["gone.png", "./out/gone.png", 'gone.png "last week"', `${shop}/gone.png`];
    expect(none.filter((name) => !isGone(name, find))).toEqual([]);
    const others = [
      "out/my%20plot.png",
      "out/my plot.png?raw=1",
      "https://example.com/gone.png",
      "/etc/gone.png",
    ];
    expect(others.filter((name) => isGone(name, find))).toEqual([]);
    expect(isGone("gone.png", undefined)).toBe(false);
    expect(isGone("gone.png", fileFinder({ ...places, platform: "win32" }))).toBe(false);
  },
);

describe.skipIf(onWindows)("a click", () => {
  it("opens code at its line in the editor that is known: by its program when that is here, else by its address", async () => {
    const file = put("src/cart.js");
    const one = chat({ editor: "vscode", programOf: () => "/Applications/Code/bin/code" });
    await one.click("src/cart.js:4");
    expect(one.seen.started).toEqual([`/Applications/Code/bin/code -g ${file}:4`]);
    expect(one.seen.said).toEqual(["Opened src/cart.js, line 4, in VS Code. /editor changes it"]);
    const other = chat({ editor: "cursor" });
    await other.click("src/cart.js:4");
    expect(other.seen.started).toEqual([`open cursor://file${file}:4`]);
    expect([one.seen.asked, other.seen.asked]).toEqual([0, 0]);
  });

  it("asks once where code opens, and then opens the file that was clicked", async () => {
    const file = put("src/cart.js");
    const first = chat();
    await first.click("src/cart.js:4");
    expect(first.seen).toMatchObject({ asked: 1, started: [], said: [] });
    first.seen.chosen = "zed";
    expect(first.clicks.answered()).toBe(true);
    await first.settled();
    expect(first.seen.started).toEqual([`open zed://file${file}:4`]);
    expect(first.seen.said).toEqual(["Opened src/cart.js, line 4, in Zed. /editor changes it"]);
    // Nothing waits any more, and nobody is asked again.
    expect(first.clicks.answered()).toBe(false);
    await first.click("src/cart.js:4");
    expect(first.seen.asked).toBe(1);
  });

  it("opens nothing later when the question was left", async () => {
    put("src/cart.js");
    const left = chat();
    await left.click("src/cart.js");
    left.clicks.forget();
    expect(left.clicks.answered()).toBe(false);
    expect(left.seen.started).toEqual([]);
  });

  it("does not ask where there is no editor to choose, nor who wants none: the script is shown in its folder", async () => {
    const file = put("tools/run.sh", 0o755);
    for (const more of [{ editorsHere: () => [] }, { editor: NO_EDITOR }]) {
      const none = chat(more);
      await none.click("tools/run.sh");
      expect(none.seen).toMatchObject({ asked: 0, started: [`open -R ${file}`] });
      expect(none.seen.said[0]).toMatch(/^Showing tools\/run\.sh in Finder\. \/editor /u);
    }
  });

  it("opens a page, a picture, a table and a document with the program of the computer", async () => {
    for (const name of ["report.html", "out/sales.png", "out/sales.csv", "plan.pdf"]) {
      const file = put(name);
      const seen = chat({ editor: "vscode" });
      await seen.click(name);
      expect(seen.seen.started).toEqual([`open ${file}`]);
      expect(seen.seen.said).toEqual([`Opened ${name}`]);
    }
  });

  it("opens the text of a page when the answer names a line of it", async () => {
    const file = put("report.html");
    const seen = chat({ editor: "cursor" });
    await seen.click("report.html:3");
    expect(seen.seen.started).toEqual([`open cursor://file${file}:3`]);
  });

  it("shows a folder, and never hands one to an editor", async () => {
    const seen = chat({ editor: "vscode" });
    await seen.click("src/");
    expect(seen.seen.started).toEqual([`open ${shop}/src`]);
    expect(seen.seen.said).toEqual(["Opened the folder src"]);
  });

  it("opens a web address in the browser, and nothing else that looks like one", async () => {
    const web = chat();
    expect(web.clicks.open("https://example.com/docs/cart")).toBe(true);
    await web.settled();
    expect(web.seen.started).toEqual(["open https://example.com/docs/cart"]);
    expect(web.seen.said).toEqual(["Opened example.com in your browser"]);
    for (const address of [
      "javascript:alert(1)",
      "file:///etc/hosts",
      "vscode://file/etc/hosts",
      "data:text/html,x",
      "smb://server/share",
      "ssh://host",
      "",
    ])
      expect(web.clicks.open(address), address).toBe(false);
    // What stands before the "@" is no site, and looks like one.
    expect(web.clicks.open("https://github.com@evil.example/x")).toBe(true);
    await web.settled();
    expect(web.seen.started).toHaveLength(1);
    expect(web.seen.said.at(-1)).toBe(
      "Not opened: this address hides that it leads to evil.example. The address is copied",
    );
  });

  it("over SSH it copies the path, and starts nothing here that nobody would see", async () => {
    const file = put("src/cart.js");
    const far = chat({ env: { ...MAC, SSH_CONNECTION: "1 2 3 4" }, editor: "vscode" });
    await far.click("src/cart.js:4");
    expect(far.clicks.open("https://example.com/a")).toBe(true);
    expect(far.seen.started).toEqual([]);
    expect(far.seen.copied).toEqual([file, "https://example.com/a"]);
    expect(far.seen.said[0]).toBe(`Copied: ${file}. This is another computer`);
    expect(far.seen.asked).toBe(0);
    // Over SSH the terminal is asked to copy, and nobody hears whether it did.
    const asked = chat({ env: { ...MAC, SSH_TTY: "x" }, copy: () => "osc52" });
    await asked.click("src/cart.js:4");
    expect(asked.seen.note).toEqual([
      `Copied, if your terminal allows it: ${file}. This is another computer`,
      "Copied, if your terminal allows it: src/cart.js. This is another computer",
      "Copied, if your terminal allows it: cart.js. This is another computer",
      "Copied, if your terminal allows it. This is another computer",
      "Copied, if your terminal allows it: cart.js",
      "Copied? cart.js",
      "Copied, if your terminal allows it",
      "Copied?",
    ]);
  });

  it("shows a file inside Omega where that is possible and nothing here can open it", async () => {
    put("src/cart.js");
    const looked: unknown[] = [];
    const lookInside = (file: string, line: number | undefined) =>
      looked.push([path.basename(file), line]) > 0;
    await chat({ env: { ...MAC, SSH_TTY: "x" }, lookInside }).click("src/cart.js:4");
    await chat({ editor: NO_EDITOR, lookInside }).click("src/cart.js:7");
    expect(looked).toEqual([
      ["cart.js", 4],
      ["cart.js", 7],
    ]);
  });

  it("gives this window to vim and its like, with the line, and says why when it cannot", async () => {
    put("src/cart.js");
    const runs: string[] = [];
    const env = { ...MAC, VISUAL: "vim" };
    const idle = chat({
      env,
      programOf: () => "/no/such/vim",
      inThisWindow: (run) => {
        runs.push("window");
        return run();
      },
    });
    await idle.click("src/cart.js:4");
    expect(runs).toEqual(["window"]);
    expect(idle.seen.said).toEqual(["Not opened: vim ended with an error. The path is copied"]);
    const busy = chat({ env, programOf: () => "/usr/bin/vim", inThisWindow: () => undefined });
    await busy.click("src/cart.js:4");
    expect(busy.seen.said).toEqual([
      "Not opened: vim needs this window, and Omega still works. The path is copied",
    ]);
    expect([idle.seen.asked, busy.seen.asked]).toEqual([0, 0]);
  });

  it("says in one sentence that it did not open, and copies the path", async () => {
    const file = put("src/cart.js");
    const start = async () => ({ opened: false, errorCode: "ENOENT" });
    const dead = chat({ editor: "vscode", start });
    await dead.click("src/cart.js:4");
    expect(dead.seen.said).toEqual(["Not opened: VS Code did not start. The path is copied"]);
    expect(dead.seen.copied).toEqual([file]);
    put("out/sales.png");
    const none = chat({ start, copy: () => "none" });
    await none.click("out/sales.png");
    expect(none.seen.said).toEqual(["Not opened: no program here opens sales.png"]);
  });

  it("has a word for every window, however low: that it opened, or that it did not and what was copied", async () => {
    put("src/cart.js");
    const start = async () => ({ opened: false });
    const good = chat({ editor: "vscode" });
    await good.click("src/cart.js:4");
    expect(good.seen.note.at(-1)).toBe("Opened");
    const bad = chat({ editor: "vscode", start });
    await bad.click("src/cart.js:4");
    expect(bad.seen.note.slice(-4)).toEqual([
      "Not opened: VS Code did not start, path copied",
      "Not opened: VS Code did not start",
      "Not opened, path copied",
      "Not opened",
    ]);
    const asked = chat({ editor: "vscode", start, copy: () => "osc52" });
    await asked.click("src/cart.js:4");
    expect(asked.seen.said).toEqual([
      "Not opened: VS Code did not start. The path is copied, if your terminal allows it",
    ]);
    expect(asked.seen.note).toContain("Not opened, path copied?");
  });

  it("says why it only shows a file: what can start something, a kind that nobody knows, a page from elsewhere", async () => {
    put("bin/tool", 0o755);
    put("data.xyz");
    put("page.html", 0o644, path.join(home, "Downloads"));
    for (const [name, why] of [
      ["bin/tool", "It can start something, so a click does not open it"],
      ["data.xyz", "Omega does not know this kind, so it only shows it"],
      [
        "~/Downloads/page.html",
        "A click opens only pages that were made in the folder of the chat",
      ],
    ] as const) {
      const seen = chat({ editor: "vscode" });
      await seen.click(name);
      expect(seen.seen.said).toEqual([`Showing ${name} in Finder. ${why}`]);
    }
  });

  it("tries the editor's address when its program does not start", async () => {
    const file = put("src/cart.js");
    const tried: string[] = [];
    const start = async (command: string) => ({ opened: tried.push(command) > 1 });
    const second = chat({ editor: "vscode", start, programOf: () => "/x/code" });
    await second.click("src/cart.js");
    expect(tried).toEqual(["/x/code", "open"]);
    expect(second.seen.said).toEqual(["Opened src/cart.js in VS Code. /editor changes it"]);
    expect(file).toContain("cart.js");
  });
});

describe.skipIf(onWindows)("/links open", () => {
  const KINDS = ["src/cart.js:4", "main.zig:3", "schema.prisma:2", "go.mod:1", "settings.ps1:5"];
  const NAMES = [...KINDS, ".config/tool/tool.toml:2", "data.csv:2", "page.html", "Notes.tex:7:3"];
  /** Opens every file of an answer by its number. */
  const openAll = async (one: ReturnType<typeof chat>, inside = shop): Promise<void> => {
    for (const name of NAMES) put(name.replace(/:.*$/u, ""), 0o644, inside);
    const links = answerLinks(`See ${NAMES.join(", ")}.`, inside, [], home, MAC);
    expect(links.map(({ label }) => label)).toEqual(NAMES);
    for (const link of links) expect(one.clicks.openListed(link)).toBe(true);
    await one.settled();
  };
  const onlyCode = (editor: { readonly id: string }) =>
    editor.id === "vscode" ? "/usr/bin/code" : undefined;

  it("hands every kind of file to VS Code, at the line and the column, and asks nothing: as this command always did", async () => {
    for (const env of [MAC, APPLE, { ...MAC, SSH_CONNECTION: "1 2 3 4", TERM_PROGRAM: "vscode" }]) {
      const one = chat({ env, programOf: onlyCode });
      await openAll(one);
      expect(one.seen.started).toEqual(NAMES.map((name) => `/usr/bin/code -g ${shop}/${name}`));
      expect(one.seen).toMatchObject({ asked: 0, copied: [] });
      expect(one.seen.said[3]).toBe("Opened go.mod, line 1, in VS Code. /editor changes it");
    }
  });

  it("opens a file below a hidden folder of the home too, when the chat is open there", async () => {
    const one = chat({ programOf: onlyCode, places: { folders: () => [home], home } });
    await openAll(one, home);
    expect(one.seen.started).toHaveLength(NAMES.length);
  });

  it("goes to the editor that was chosen, whatever the kind, and leaves the one of the environment as it was", async () => {
    const cursor = chat({ editor: "cursor", programOf: () => "/x/cursor" });
    await openAll(cursor);
    expect(cursor.seen.started).toEqual(NAMES.map((name) => `/x/cursor -g ${shop}/${name}`));
    const zed = chat({ editor: "zed", env: { ...MAC, EDITOR: "vim" }, programOf: () => "/x/zed" });
    await openAll(zed);
    expect(zed.seen.started[1]).toBe(`/x/zed ${shop}/main.zig:3`);
    const own = chat({ env: { ...MAC, EDITOR: "idea" }, programOf: onlyCode });
    const link = { label: "main.zig", filePath: `${shop}/main.zig` };
    expect(own.clicks.openListed(link)).toBe(false);
    expect(chat({ platform: "win32" }).clicks.openListed(link)).toBe(false);
    expect(chat().clicks.openListed({ label: "x", href: "https://example.com/" })).toBe(false);
    // A choice of none is one for the clicks: who types this command gets VS Code when it is here.
    const none = chat({ editor: NO_EDITOR, programOf: onlyCode });
    put("main.zig");
    none.clicks.openListed(link);
    expect(none.seen.started).toEqual([`/usr/bin/code -g ${shop}/main.zig`]);
  });

  it("asks only where it could open nothing before, and then opens that file, whatever its kind", async () => {
    const file = put("data.csv");
    const link = { label: "data.csv:2", filePath: file, line: 2 };
    const one = chat();
    one.clicks.openListed(link);
    expect(one.seen).toMatchObject({ asked: 1, started: [] });
    one.seen.chosen = "zed";
    expect(one.clicks.answered()).toBe(true);
    await one.settled();
    expect(one.seen.started).toEqual([`open zed://file${file}:2`]);
    const nobody = chat({ editorsHere: () => [] });
    nobody.clicks.openListed(link);
    await nobody.settled();
    expect(nobody.seen).toMatchObject({ asked: 0, started: [`open ${file}`] });
    // Over SSH, where no editor is found, the path is copied. No address goes to a program there that nobody would see.
    const far = chat({ env: { ...MAC, SSH_TTY: "x" } });
    far.clicks.openListed(link);
    expect(far.seen).toMatchObject({ asked: 0, started: [], copied: [file] });
    const chosen = chat({ env: { ...MAC, SSH_TTY: "x" }, editor: "cursor" });
    chosen.clicks.openListed(link);
    expect(chosen.seen).toMatchObject({ started: [], copied: [file] });
    expect(chosen.seen.said).toEqual([
      "Not opened: Cursor is not on this computer. The path is copied",
    ]);
  });
});

it.skipIf(onWindows)(
  "starts an editor with the person's own programs, by a click and by /links open",
  async () => {
    const [theirs, ours] = [path.join(shop, "node_modules/.bin"), path.join(root, "bin")];
    const log = path.join(root, "log");
    mkdirSync(path.join(shop, ".git"));
    for (const [folder, name, text] of [
      ...["helper-of-editor", "code", "nano"].map((one) => [theirs, one, `echo project >> ${log}`]),
      [ours, "helper-of-editor", `echo person >> ${log}`],
      ...["code", "nano"].map((one) => [ours, one, "helper-of-editor"]),
    ] as [string, string, string][]) {
      const file = put(name, 0o755, folder);
      writeFileSync(file, `#!/bin/sh\n${text}\n`);
    }
    const file = put("src/cart.js");
    const [before, PATH] = [process.cwd(), process.env.PATH];
    try {
      process.chdir(shop);
      process.env.PATH = `${theirs}:${ours}:${PATH}`;
      const programOf = ({ commands }: { readonly commands: readonly string[] }) =>
        path.join(ours, commands[0]!);
      const one = chat({ editor: "vscode", programOf });
      const { start: _none, ...real } = one.seams();
      openInEditor(vsCode, { path: file, name: "cart.js" }, real);
      await vi.waitFor(() => expect(one.seen.said).toHaveLength(1), { timeout: 5_000 });
      expect(readFileSync(log, "utf8")).toBe("person\n");
      const link = { label: "cart.js", filePath: file };
      const inThisWindow = <T>(run: () => T): T => run();
      openAsked({ path: file, name: "cart.js" }, { ...real, editor: "nano", inThisWindow });
      for (const EDITOR of ["code", "nano"])
        await openAnswerLink(link, {
          env: { ...process.env, EDITOR },
          suspendTerminal: inThisWindow,
        });
      await vi.waitFor(() => expect(readFileSync(log, "utf8")).toBe("person\n".repeat(4)), {
        timeout: 5_000,
      });
    } finally {
      process.chdir(before);
      process.env.PATH = PATH;
    }
  },
);

describe.skipIf(onWindows)("a name that the model wrote", () => {
  const HIDDEN_NAMES = ["src/tur\u202Egnp.md", "src/zero\u200Bwidth.md", "src/bell\u0007.md"];

  it("is no link when it hides a sign, leads out of the folder, or is a place of the person's own", () => {
    put("id.md", 0o644, path.join(home, ".ssh"));
    symlinkSync(path.join(home, ".ssh/id.md"), path.join(shop, "link.md"));
    symlinkSync("/etc", path.join(shop, "out-of-here"));
    for (const name of HIDDEN_NAMES) put(name);
    const { linkOf } = chat();
    for (const name of [
      ...HIDDEN_NAMES,
      "link.md",
      "out-of-here/hosts",
      "../.ssh/id.md",
      "~/.ssh/id.md",
      ["~", "root/x.md"].join(""),
      "/etc/hosts",
      "//server/share/a.md",
      "src/gone.js",
    ])
      expect([name, linkOf(name)]).toEqual([name, undefined]);
  });

  it("never starts a program: what could start something is only shown where it lies", async () => {
    put("prog.md", 0o755);
    put("Notes.app/x.scpt");
    const starters = [
      "go.command",
      "tool.desktop",
      "k.key",
      "x.jar",
      "a.workflow",
      "run.scpt",
      "a.webloc",
      "shop.code-workspace",
      "setup.pkg",
      "bin/tool",
    ];
    for (const name of starters) put(name, 0o755);
    for (const name of [...starters, "Notes.app/x.scpt"])
      for (const editor of [undefined, "vscode", "cursor", "vim", NO_EDITOR]) {
        const seen = chat({ editor, programOf: () => "/x/editor" });
        await seen.click(name);
        const [started, ...more] = seen.seen.started;
        expect(more).toEqual([]);
        expect([name, started]).toEqual([
          name,
          name.startsWith("Notes.app") ? `open ${shop}` : `open -R ${path.join(shop, name)}`,
        ]);
        expect(seen.seen.said[0]).toMatch(/^Showing .* in Finder/u);
        expect(seen.seen.asked).toBe(0);
      }
    // Text that is marked as a program goes to an editor, and without one to its folder. Never to the computer.
    const text = chat({ editor: "vscode", programOf: () => "/x/code" });
    await text.click("prog.md");
    expect(text.seen.started).toEqual([`/x/code -g ${shop}/prog.md`]);
    const none = chat({ editor: NO_EDITOR });
    await none.click("prog.md");
    expect(none.seen.started).toEqual([`open -R ${shop}/prog.md`]);
  });

  it("does not reach an editor when that would read another file and line in it", async () => {
    for (const name of ["a:7.js", "a%2e.js", "a\\b.js"]) {
      put(name);
      const seen = chat({ editor: "vscode", programOf: () => "/x/code" });
      await seen.click(name);
      expect(seen.seen.started).toEqual([]);
      expect(seen.seen.said).toEqual([
        "Not opened: VS Code reads this name differently. The path is copied",
      ]);
    }
  });

  it("is looked up once more when the button is up: a file that went away or became another one does not open", async () => {
    const file = put("sheet.csv");
    const starter = put("start.command", 0o755);
    const seen = chat();
    const address = seen.linkOf("sheet.csv")!;
    unlinkSync(file);
    seen.clicks.open(address);
    expect(seen.seen.said).toEqual(["sheet.csv is not there any more"]);
    // It is there, and leads to a place of the person's own: that is another thing than not being there.
    symlinkSync(put("id.md", 0o644, path.join(home, ".ssh")), file);
    seen.clicks.open(address);
    expect(seen.seen.said.at(-1)).toBe(
      "sheet.csv lies where Omega opens nothing, so it did not open it",
    );
    unlinkSync(file);
    symlinkSync(starter, file);
    seen.clicks.open(address);
    expect(seen.seen.said.at(-1)).toBe("sheet.csv is another file now, so Omega did not open it");
    unlinkSync(file);
    renameSync(starter, file);
    // The same name and a plain one, marked as a program now: only its folder.
    seen.clicks.open(address);
    await seen.settled();
    expect(seen.seen.started).toEqual([`open -R ${file}`]);
  });

  it("opens nothing for an address that was made up, however it came onto the screen", async () => {
    put("id.md", 0o644, path.join(home, ".ssh"));
    const seen = chat({ editor: "vscode" });
    for (const file of [
      "/etc/hosts",
      `${home}/.ssh/id.md`,
      `${shop}/src/../../.ssh/id.md`,
      `${root}/x`,
    ])
      seen.clicks.open(`omega-file:1:${file}&`);
    await seen.settled();
    expect(seen.seen.started).toEqual([]);
    expect(seen.seen.asked).toBe(0);
    const closed = "lies where Omega opens nothing, so it did not open it";
    expect(seen.seen.said).toEqual([
      `hosts ${closed}`,
      `id.md ${closed}`,
      `id.md ${closed}`,
      // In the folder for temporary files, where Omega may look.
      "x is not there any more",
    ]);
  });

  it("is said without the signs that a terminal would obey", async () => {
    const seen = chat();
    seen.clicks.open(`omega-file::/x/${encodeURIComponent("\u001B]0;evil\u0007a.md")}&`);
    expect(seen.seen.said.join("")).not.toMatch(/[\u0000-\u001F\u007F]/u);
  });
});

describe("whether a click comes here", () => {
  it("is known in every terminal and in tmux, and in GNU screen from the first report on", () => {
    let wasSeen = false;
    const comes = (env: Record<string, string>) => mouseComesHere(env, () => wasSeen);
    for (const env of [{}, { TMUX: "/tmp/x", TERM: "screen-256color" }, { TERM: "tmux-256color" }])
      expect(comes(env)()).toBe(true);
    const screens = [{ STY: "1.pts" }, { TERM: "screen" }].map(comes);
    expect(screens.map((one) => one())).toEqual([false, false]);
    wasSeen = true;
    expect(screens.map((one) => one())).toEqual([true, true]);
  });
});

it("says in /help and below /links how a click opens a name here, in every terminal", () => {
  const env = { ...APPLE, DISPLAY: ":0", HOME: home, OMEGA_HOME: path.join(home, ".omega") };
  expect(clickWords(env)).toBeUndefined();
  lookForFilesIn(chat().places);
  expect(clickWords(env)).toBe(
    "A click on a blue name opens it. /editor says where your code opens.",
  );
  expect(clickWords({ ...env, VISUAL: "vim" })).toBe(
    "A click on a blue name opens it, code in vim. /editor changes it.",
  );
  expect(clickWords({ ...env, SSH_TTY: "x", VISUAL: "code" })).toBe(
    "A click on a blue name copies its path.",
  );
  expect(clickWords({ ...env, SSH_TTY: "x", VISUAL: "vim" })).toContain("code in vim");
  expect(editorWords(env, "vim")).toBe("Files open in vim. /editor changes it.");
  expect(editorWords(env, undefined)).toBe("A click opens it. /editor says where your code opens.");
  expect(editorWords(env, NO_EDITOR)).toMatch(/^A script opens only its folder\. /u);
  expect(editorWords({ ...env, SSH_TTY: "x" }, undefined)).toBe("A click copies the path.");
  // Nobody has chosen, and the terminal opens the links: there a script does open only its folder.
  lookForFilesIn(undefined);
  expect(editorWords(env, undefined)).toMatch(/^A script opens only its folder\. /u);
});

it("promises nothing on Windows that does not happen there: no name of a file is blue", () => {
  lookForFilesIn({ ...chat().places, platform: "win32" });
  expect(fileFinder()!("src/cart.js")).toBeUndefined();
  expect(howClicksOpen(MAC, () => undefined, "win32")).toBe(
    "A click on a web address opens it in your browser.",
  );
  expect(whyNoEditor(false, "win32")).toMatch(/^On Windows a click does not open files yet/u);
  expect(whyNoEditor(false, "darwin")).toBeUndefined();
  expect(whyNoEditor(true, "darwin")).toMatch(/on another computer/u);
  expect(editorWords(MAC, undefined, "win32")).not.toMatch(/click|\/editor/u);
});

it("says after the choice where code opens", () => {
  expect(chosenNote("vim")[0]).toBe("Your code opens in vim now. /editor changes it");
  expect(chosenNote(NO_EDITOR)[0]).toBe("A script shows only its folder now. /editor changes it");
});
