import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileOfOwnAddress, lookForFilesIn } from "./answer-files.js";
import { ChatPictures, pictureLooks } from "./components/Picture.js";
import { MessageLine } from "./components/MessageLine.js";
import { extractToolImagePaths, extractUserImagePaths, isImageFilePath, themeGroundRgb } from "./inline-media.js";
import { formatPictureSize, pictureMeta, pictureRow } from "./picture-row.js";
import {
  askForPictures,
  createPictures,
  expandIterm2Pictures,
  iterm2InlineSequence,
  NAME_QUESTION,
  placeRow,
  SIGNS_QUESTION,
  supportsIterm2Inline,
  type NoPicturesHere,
  type PicturesHere,
} from "./pictures-here.js";
import { LAST_ANSWER, withoutAnswers } from "./terminal-input.js";
import { defaultTuiTheme, plainTuiTheme } from "./theme.js";

/** Valid minimal 320x200 PNG header + padding bytes. */
const PNG_320x200 = Buffer.concat([
  Buffer.from("89504e470d0a1a0a0000000d4948445200000140000000c80802000000", "hex"),
  Buffer.alloc(2_400),
]);
const ESC = "\u001b";
const END = `${ESC}\\`;

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-inline-media-")));
  mkdirSync(path.join(dir, "out"));
  writeFileSync(path.join(dir, "out", "sales.png"), PNG_320x200);
  writeFileSync(path.join(dir, "shot.png"), PNG_320x200);
  lookForFilesIn({
    folders: () => [dir],
    home: "/home/nobody",
    env: { TERM: "xterm-kitty" },
    hasMouse: () => true,
  });
});
afterEach(() => {
  lookForFilesIn(undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe("inline terminal image protocols & media previews", () => {
  it("formats dimensions and file size cleanly in kB/MB (never raw B or KiB)", () => {
    expect(formatPictureSize(512)).toBe("0.5 kB");
    expect(formatPictureSize(47_200)).toBe("47 kB");
    expect(formatPictureSize(1_740_000)).toBe("1.7 MB");
    expect(pictureMeta({ width: 1280, height: 800, size: 47_200 })).toBe("1280×800 · 47 kB");
    expect(pictureRow("Sales", "out/sales.png", 80, undefined, "1280×800 · 47 kB")).toBe(
      "Picture: Sales · out/sales.png · 1280×800 · 47 kB",
    );
  });

  it("detects iTerm2 3.5+ OSC 1337 inline images when Kitty U=1 placeholders are unavailable", () => {
    expect(supportsIterm2Inline("iTerm2 3.5.11")).toBe(true);
    expect(supportsIterm2Inline("iTerm2 3.6.12")).toBe(true);
    expect(supportsIterm2Inline("iTerm2 3.4.23")).toBe(false);
    expect(supportsIterm2Inline("WezTerm 20240203-110809-5046fc22")).toBe(false);

    const seq = iterm2InlineSequence(Buffer.from("pngdata"), { columns: 40, rows: 10 }, { name: "out/sales.png" });
    expect(seq).toContain(`${ESC}]1337;File=`);
    expect(seq).toContain("inline=1;size=7;width=40;height=10;preserveAspectRatio=1;doNotMoveCursor=1:");
    expect(seq).toContain(Buffer.from("pngdata").toString("base64"));
    expect(seq.endsWith("\u0007")).toBe(true);

    const wrapped = iterm2InlineSequence(Buffer.from("pngdata"), { columns: 20, rows: 6 }, { isInTmux: true });
    expect(wrapped.startsWith(`${ESC}Ptmux;`)).toBe(true);
    expect(wrapped.endsWith(END)).toBe(true);
  });

  it("selects iTerm2 OSC 1337 in askForPictures for iTerm2 3.6.x when Kitty U=1 is not confirmed", () => {
    const written: string[] = [];
    const told: (PicturesHere | NoPicturesHere)[] = [];
    askForPictures(
      {
        env: { TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app" },
        depth: "truecolor",
        isTTY: true,
        platform: "darwin",
        write: (q) => written.push(q),
        askTmux: async () => undefined,
      },
      (result) => told.push(result),
    );
    expect(written).toEqual([NAME_QUESTION]);
    withoutAnswers(`${ESC}P>|iTerm2 3.6.12${END}${ESC}[6;20;8t${LAST_ANSWER}`, () => {});
    expect(written).toEqual([NAME_QUESTION, SIGNS_QUESTION]);
    withoutAnswers(`${LAST_ANSWER}`, () => {});
    expect(told).toEqual([
      { cell: { width: 8, height: 20 }, isInTmux: false, terminal: "iTerm2 3.6.12", protocol: "iterm2" },
    ]);
  });

  it("renders real inline iTerm2 OSC 1337 image in assistant answers with exact bounded row height", async () => {
    const pictures = createPictures({
      here: { cell: { width: 8, height: 20 }, isInTmux: false, terminal: "iTerm2 3.6.12", protocol: "iterm2" },
      ground: () => [17, 18, 23],
      output: { write: (_t, done) => done(), finish: () => {}, keep: () => {} },
      make: async () => ({ png: Buffer.from("tiny-png"), width: 320, height: 200 }),
    });
    let revision = 0;
    let rerenderSelf: () => void = () => {};
    const looks = pictureLooks(pictures, () => {
      revision += 1;
      rerenderSelf();
    });
    const renderMsg = () => (
      <ChatPictures.Provider value={{ pictures, looks, window: { columns: 100, rows: 50 }, revision }}>
        <MessageLine
          theme={defaultTuiTheme}
          columns={80}
          message={{ id: "a1", role: "assistant", text: "Here is the chart:\n\n![Sales](out/sales.png)" }}
        />
      </ChatPictures.Provider>
    );
    const screen = render(renderMsg());
    rerenderSelf = () => screen.rerender(renderMsg());
    await vi.waitFor(() => {
      const expanded = expandIterm2Pictures(screen.lastFrame() ?? "");
      expect(expanded).toContain(`${ESC}]1337;File=`);
      expect(expanded).toContain("inline=1;");
      expect(expanded).toContain("doNotMoveCursor=1:");
    });
    const frame = expandIterm2Pictures(screen.lastFrame() ?? "");
    expect(frame).toContain("Sales");
    expect(frame).toContain("out/sales.png");
    expect(frame).not.toContain("[image:");
    // Header link is clickable OSC-8 pointing to the validated real file.
    const href = /\u001b\]8;;([^\u0007]+)\u0007/u.exec(frame)?.[1];
    expect(fileOfOwnAddress(href ?? "")?.path).toBe(path.join(dir, "out", "sales.png"));
    // Height stays cleanly bounded (never explodes scroll math).
    expect(frame.split("\n").length).toBeLessThanOrEqual(20);
    pictures.end();
    screen.unmount();
  });

  it("renders real inline Kitty placeholders in assistant answers when Kitty graphics are active", async () => {
    const orders: string[] = [];
    const pictures = createPictures({
      here: { cell: { width: 8, height: 20 }, isInTmux: false, terminal: "kitty(0.46.2)" },
      ground: () => [17, 18, 23],
      output: {
        write: (text, done) => {
          orders.push(text);
          done();
        },
        finish: () => {},
        keep: () => {},
      },
      make: async () => ({ png: Buffer.from("tiny-png"), width: 320, height: 200 }),
    });
    let revision = 0;
    let rerenderSelf: () => void = () => {};
    const looks = pictureLooks(pictures, () => {
      revision += 1;
      rerenderSelf();
    });
    const renderMsg = () => (
      <ChatPictures.Provider value={{ pictures, looks, window: { columns: 100, rows: 50 }, revision }}>
        <MessageLine
          theme={defaultTuiTheme}
          columns={80}
          message={{ id: "a2", role: "assistant", text: "![Sales](out/sales.png)" }}
        />
      </ChatPictures.Provider>
    );
    const screen = render(renderMsg());
    rerenderSelf = () => screen.rerender(renderMsg());
    await vi.waitFor(() => expect(screen.lastFrame() ?? "").toContain(placeRow(0, 40)));
    expect(orders.some((o) => o.includes("_Ga=T,f=100,"))).toBe(true);
    pictures.end();
    screen.unmount();
  });

  it("renders a crisp clickable OSC-8 fallback with dimensions & file size in non-graphics terminals", async () => {
    let revision = 0;
    let rerenderSelf: () => void = () => {};
    const looks = pictureLooks(undefined, () => {
      revision += 1;
      rerenderSelf();
    });
    const renderMsg = () => (
      <ChatPictures.Provider value={{ pictures: undefined, looks, window: { columns: 100, rows: 50 }, revision }}>
        <MessageLine
          theme={plainTuiTheme}
          columns={80}
          message={{ id: "a3", role: "assistant", text: "![Sales](out/sales.png)" }}
        />
      </ChatPictures.Provider>
    );
    const screen = render(renderMsg());
    rerenderSelf = () => screen.rerender(renderMsg());
    await vi.waitFor(() => expect(screen.lastFrame() ?? "").toContain("320×200 · 2.4 kB"));
    const frame = screen.lastFrame() ?? "";
    expect(frame).toContain("Picture: Sales · out/sales.png · 320×200 · 2.4 kB");
    expect(frame).not.toContain("[image:");
    const href = /\u001b\]8;;([^\u0007]+)\u0007/u.exec(frame)?.[1];
    expect(fileOfOwnAddress(href ?? "")?.path).toBe(path.join(dir, "out", "sales.png"));
    screen.unmount();
  });

  it("renders bounded inline previews for user-attached and tool-produced images", async () => {
    expect(isImageFilePath("out/sales.png")).toBe(true);
    expect(isImageFilePath("https://example.com/a.png")).toBe(false);
    expect(extractUserImagePaths("check shot.png please").map((r) => r.display)).toEqual(["shot.png"]);
    expect(
      extractToolImagePaths({
        name: "browser_screenshot",
        state: "ok",
        detail: "out/sales.png",
      }).map((r) => r.display),
    ).toEqual(["out/sales.png"]);
    expect(themeGroundRgb(defaultTuiTheme)).toHaveLength(3);

    let revision = 0;
    let rerenderSelf: () => void = () => {};
    const looks = pictureLooks(undefined, () => {
      revision += 1;
      rerenderSelf();
    });
    const renderUser = () => (
      <ChatPictures.Provider value={{ pictures: undefined, looks, window: { columns: 100, rows: 50 }, revision }}>
        <MessageLine
          theme={plainTuiTheme}
          columns={80}
          message={{ id: "u1", role: "user", text: "why is shot.png broken?" }}
        />
      </ChatPictures.Provider>
    );
    const screen = render(renderUser());
    rerenderSelf = () => screen.rerender(renderUser());
    await vi.waitFor(() => expect(screen.lastFrame() ?? "").toContain("Picture: shot.png · shot.png · 320×200"));
    screen.unmount();
  });
});
