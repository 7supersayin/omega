/** Which files of the chat have a look, and where its choices and Esc lead. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FileLines, type FileOfChat, lookForFilesIn } from "../answer-files.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import {
  type CardPage,
  hasTextBehindIt,
  LookPage,
  type OpenPage,
  pageFor,
  useLookedPages,
} from "./look-page.js";

const { render, cleanup } = createTrackedInkRenderer();
const pause = (ms = 30): Promise<void> => new Promise((done) => setTimeout(done, ms));
const LIST = { files: [], isCut: false };
let shop: string;
beforeEach(() => {
  shop = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-look-page-")));
  lookForFilesIn({ folders: () => [shop], home: path.join(shop, "home"), env: {} });
});
afterEach(() => {
  cleanup();
  lookForFilesIn(undefined);
  rmSync(shop, { recursive: true, force: true });
});
const file = (name: string, text: string | Buffer, lines?: FileLines): FileOfChat => {
  writeFileSync(path.join(shop, name), text);
  return {
    name,
    path: path.join(shop, name),
    showsItself: false,
    ...(lines === undefined ? {} : { lines: () => lines }),
  };
};
const opened = async (one: FileOfChat, isAsText = false): Promise<OpenPage | CardPage> => {
  const page = pageFor(one, LIST, isAsText);
  return page.kind === "file" ? page : page.opens();
};
const looked = async (one: FileOfChat): Promise<OpenPage> => {
  const page = await opened(one);
  if (page.kind !== "look") throw new Error(`${one.name} has only a card`);
  return page;
};

describe("what Enter on a file opens", () => {
  it.each([
    ["a.ts", "const a = 1;\n", "look"],
    ["run.sh", "ls\n", "look"],
    ["orders.csv", "a,b\n1,2\n", "look"],
    ["index.html", "<p>hello</p>\n", "file"],
    ["logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), "file"],
    [".env", "PASSWORD=x\n", "file"],
  ])("%s", async (name, text, kind) => {
    const page = await opened(file(name, text));
    expect(page.kind).toBe(kind);
    if (page.kind === "look") page.look.close();
  });

  it("shows the text of a page of the web when asked for it", async () => {
    const page = file("index.html", "<p>hello</p>\n");
    expect([hasTextBehindIt(page), hasTextBehindIt(file("a.ts", "x\n"))]).toEqual([true, false]);
    const asText = await opened(page, true);
    expect(asText.kind).toBe("look");
    if (asText.kind === "look") asText.look.close();
  });
});

describe("the page", () => {
  const lines: FileLines = { diff: "", hasNumbers: false, added: 2, removed: 1 };
  const show = (page: OpenPage, text = "Open the file") => {
    const done: unknown[] = [];
    const asked: FileOfChat[] = [];
    const Kept = ({ now }: { readonly now: OpenPage | undefined }) => {
      useLookedPages([now, () => undefined]);
      return now === undefined ? null : (
        <LookPage
          page={now}
          turnTo={(to) =>
            void done.push(to === undefined ? "closed" : [to.kind, "at" in to ? to.at : ""])
          }
          theme={defaultTuiTheme}
          columns={90}
          rows={26}
          motion="full"
          fileChoices={(one) => {
            asked.push(one);
            return [{ text, run: () => void done.push("opened") }];
          }}
          showLines={(_file, _lines, back) => void done.push(["lines", back === page])}
          onText={(text) => void done.push(text)}
        />
      );
    };
    const view = render(<Kept now={page} />);
    const press = async (key: string): Promise<void> => {
      await pause(key === "\r" ? 320 : 20);
      view.stdin.write(key);
      await pause(60);
    };
    return { view, done, asked, press, end: () => view.rerender(<Kept now={undefined} />) };
  };

  it("says why a script does not open, and that its changed lines are not kept", async () => {
    const one = { ...file("run.sh", "ls\n"), isToEdit: true, lines: () => undefined };
    const { view, press } = show(await looked(one), "Show in folder");
    await press("\r");
    expect(view.lastFrame()).toContain("Your computer could run a file of this kind");
    expect(view.lastFrame()?.replace(/\s+/gu, " ")).toContain("Omega changed in it are not kept.");
    cleanup();
    // Nothing on this computer shows such a file as text.
    const odd = show(await looked({ ...file("c.lnk", "x\n"), isToEdit: false }), "Show in folder");
    await odd.press("\r");
    expect(odd.view.lastFrame()).toContain("can run something, so Omega does not open it.");
    cleanup();
    const known = show(await looked(file("b.sh", "ls\n")), "Open in VS Code");
    await known.press("\r");
    expect(known.view.lastFrame()).not.toContain("could run a file");
  });

  it("has a blue name where the terminal opens it, and a plain one where a click does nothing", async () => {
    const one = file("a.ts", "const a = 1;\n");
    const plain = show(await looked(one));
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the address of a link
    const link = /\u001b\]8;;([^\u0007]+)\u0007a\.ts/u;
    expect(plain.view.lastFrame()).not.toMatch(link);
    cleanup();
    lookForFilesIn({
      folders: () => [shop],
      home: path.join(shop, "home"),
      env: { TERM: "xterm-kitty" },
    });
    const blue = show(await looked(one));
    expect(link.exec(blue.view.lastFrame() ?? "")?.[1]).toContain("a.ts");
  });

  it("closes before something opens, and leads back to the same row of the list", async () => {
    const page = await looked(file("a.ts", "const a = 1;\n", lines));
    const { view, done, asked, press, end } = show(page);
    expect((view.lastFrame() ?? "").split("\n")).toHaveLength(25); // one row stands below it
    await press("\r");
    expect(view.lastFrame()).toContain("Show all changed lines, +2 −1");
    await press("\r");
    expect(done.splice(0)).toEqual(["closed", "opened"]);
    await press("\r");
    await press("\u001b[B");
    await press("\u001b[B");
    await press("\r");
    expect(done.splice(0)).toEqual(["closed", ["lines", true]]);
    await press("\u001b");
    expect(done).toEqual([["files", page.file.path]]);
    expect(asked.at(-1)).toMatchObject({ name: "a.ts", line: 1 });
    const close = vi.spyOn(page.look, "close");
    end();
    await pause();
    expect(close).toHaveBeenCalledOnce();
  });
});
