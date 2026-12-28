import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileOfOwnAddress, lookForFilesIn } from "./answer-files.js";
import { ChatPictures, pictureLooks } from "./components/Picture.js";
import { MessageLine } from "./components/MessageLine.js";
import { StreamingAssistant } from "./components/StreamingAssistant.js";
import {
  extractToolImagePaths,
  extractUserImagePaths,
  isImageFilePath,
  themeGroundRgb,
} from "./inline-media.js";
import { formatPictureSize, pictureMeta, pictureRow } from "./picture-row.js";
import {
  askForPictures,
  createPictures,
  NAME_QUESTION,
  placeRow,
  SIGNS_QUESTION,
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

  it("falls back cleanly to clickable rows on iTerm2 versions without Kitty Unicode placeholders", () => {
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
    expect(told).toEqual(["terminal"]);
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
      <ChatPictures.Provider
        value={{ pictures, looks, window: { columns: 100, rows: 50 }, revision }}
      >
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
    const frame = screen.lastFrame() ?? "";
    expect(orders.some((o) => o.includes("_Ga=T,f=100,"))).toBe(true);
    expect(frame).not.toContain(`${ESC}]1337;`);
    expect(frame.split("\n").length).toBeLessThanOrEqual(20);
    pictures.end();
    screen.unmount();
  });

  it("keeps streaming markdown images on the 1-line compact form so live-viewport row accounting never overflows", () => {
    const pictures = createPictures({
      here: { cell: { width: 8, height: 20 }, isInTmux: false, terminal: "kitty(0.46.2)" },
      ground: () => [17, 18, 23],
      output: { write: (_text, done) => done(), finish: () => {}, keep: () => {} },
      make: async () => ({ png: Buffer.from("tiny-png"), width: 320, height: 200 }),
    });
    const looks = pictureLooks(pictures, () => {});
    const screen = render(
      <ChatPictures.Provider
        value={{ pictures, looks, window: { columns: 100, rows: 50 }, revision: 0 }}
      >
        <StreamingAssistant
          theme={defaultTuiTheme}
          streamingText={"Here is the chart:\n\n![Sales](out/sales.png)\n"}
          tools={[]}
          columns={80}
          maxRows={6}
        />
      </ChatPictures.Provider>,
    );
    const frame = screen.lastFrame() ?? "";
    expect(frame).toContain("Sales");
    expect(frame).toContain("out/sales.png");
    expect(frame).not.toContain(placeRow(0, 40));
    expect(frame.split("\n").length).toBeLessThanOrEqual(6);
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
      <ChatPictures.Provider
        value={{ pictures: undefined, looks, window: { columns: 100, rows: 50 }, revision }}
      >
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
    expect(frame).not.toContain(`${ESC}]1337;`);
    const href = /\u001b\]8;;([^\u0007]+)\u0007/u.exec(frame)?.[1];
    expect(fileOfOwnAddress(href ?? "")?.path).toBe(path.join(dir, "out", "sales.png"));
    screen.unmount();
  });

  it("detects and previews user-attached images and JSON/detail tool-produced images cleanly", async () => {
    expect(isImageFilePath("out/sales.png")).toBe(true);
    expect(isImageFilePath("https://example.com/a.png")).toBe(false);
    expect(extractUserImagePaths("check @shot.png please").map((r) => r.display)).toEqual([
      "shot.png",
    ]);
    expect(
      extractToolImagePaths({
        name: "browser_screenshot",
        state: "ok",
        detail: "out/sales.png",
      }).map((r) => r.display),
    ).toEqual(["out/sales.png"]);
    expect(
      extractToolImagePaths({
        name: "render_chart",
        state: "ok",
        output: '{"path":"out/sales.png","bytes":2433}',
      }).map((r) => r.display),
    ).toEqual(["out/sales.png"]);
    expect(
      extractToolImagePaths({
        name: "render_chart",
        state: "ok",
        output: '{"ok":true,"result":{"outputPath":"shot.png"}}',
      }).map((r) => r.display),
    ).toEqual(["shot.png"]);
    expect(themeGroundRgb(defaultTuiTheme)).toHaveLength(3);

    let revision = 0;
    let rerenderSelf: () => void = () => {};
    const looks = pictureLooks(undefined, () => {
      revision += 1;
      rerenderSelf();
    });
    const renderCards = () => (
      <ChatPictures.Provider
        value={{ pictures: undefined, looks, window: { columns: 100, rows: 50 }, revision }}
      >
        <MessageLine
          theme={plainTuiTheme}
          columns={80}
          message={{ id: "u1", role: "user", text: "why is shot.png broken?" }}
        />
        <MessageLine
          theme={plainTuiTheme}
          columns={80}
          message={{
            id: "t-json",
            role: "tool",
            text: "",
            tool: {
              name: "render_chart",
              state: "ok",
              output: '{"path":"out/sales.png"}',
            },
          }}
        />
      </ChatPictures.Provider>
    );
    const screen = render(renderCards());
    rerenderSelf = () => screen.rerender(renderCards());
    await vi.waitFor(() => {
      const frame = screen.lastFrame() ?? "";
      expect(frame).toContain("Picture: shot.png · shot.png · 320×200");
      expect(frame).toContain("Picture: sales.png · out/sales.png · 320×200");
    });
    screen.unmount();
  });
});
