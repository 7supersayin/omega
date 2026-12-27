/** Marking and searching ask for the rows of a message again and again: they are laid out once, and are still those that stand on the screen. */
import { Box, type DOMElement, Text } from "ink";
import { cleanup, render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import wrapAnsi from "wrap-ansi";
import { countWideSigns } from "../cell-width.js";
import { ChatSelection, type MarkedChat } from "./chat-selection.js";
import { drawnRows, type DrawnRows } from "./drawn-text.js";

// Ink has a copy of its own: only what the chat lays out itself is counted.
vi.mock("wrap-ansi", async (original) => ({
  default: vi.fn((await original<{ default: typeof wrapAnsi }>()).default),
}));
const laidOut = vi.mocked(wrapAnsi);

afterEach(() => {
  cleanup();
  countWideSigns(undefined);
  vi.useRealTimers();
});

const PARTS = [
  "a family 👩‍👩‍👧 and a coder 👩🏾‍💻 with ❤️",
  "flags 🇩🇪 🇯🇵 and 🏳️‍🌈",
  "हिन्दी में नमस्ते दुनिया, यह एक लंबी पंक्ति है",
  "مرحبا بالعالم هذا نص عربي طويل",
  "漢字かな交じり文と中文宽字符还有한국어 글자",
  "plain words → and “more” of them …",
];
const answer = (from: number, paragraphs: number): string[] =>
  Array.from({ length: paragraphs }, (_, at) =>
    [0, 1, 2].map((more) => PARTS[(from + at + more) % PARTS.length]!).join(" "),
  );

function drawn(paragraphs: readonly string[], columns = 60) {
  let box: DOMElement | null = null;
  const picture = (texts: readonly string[], width: number) => (
    <Box width={width} flexDirection="column" ref={(one) => void (box = one ?? box)}>
      {texts.map((text, at) => (
        <Text key={at}>{text}</Text>
      ))}
    </Box>
  );
  const view = render(picture(paragraphs, columns));
  return {
    rows: () => drawnRows(box!),
    change: (texts: readonly string[], width = columns) => view.rerender(picture(texts, width)),
  };
}

describe("the rows of a message that stands on the screen", () => {
  it("are not laid out again for each step of a mark over emoji, Hindi, Arabic and Chinese", () => {
    vi.useFakeTimers();
    const { rows } = drawn(answer(0, 40));
    const copied: string[] = [];
    const chat: MarkedChat = {
      pointAt: (row) => ({ id: "a", row }),
      window: () => ({ top: 0, rows: 40 }),
      drawn: () => ["a"],
      textOf: rows,
      order: () => 0,
      between: () => ["a"],
      scrollBy: () => false,
      hold: () => {},
      repaint: () => {},
      copy: (text) => {
        copied.push(text);
        return ["Copied"];
      },
      columns: () => 60,
    };
    const selection = new ChatSelection(chat);
    selection.mouse({ kind: "press", button: "left", row: 1, col: 1 } as never);
    laidOut.mockClear();
    for (let row = 2; row <= 13; row += 1) {
      selection.mouse({ kind: "drag", button: "left", row, col: 60 } as never);
      selection.stay();
    }
    expect(laidOut).toHaveBeenCalledTimes(0);
    selection.mouse({ kind: "release", button: "left", row: 13, col: 60 } as never);
    selection.end();
    expect(copied).toHaveLength(1);
    expect(answer(0, 40).join("\n").startsWith(copied[0]!)).toBe(true);
    expect(copied[0]!.split("\n").length).toBeGreaterThan(3);
  });

  it("are laid out by signs that were measured before, also in another message", () => {
    drawn(answer(0, 6)).rows();
    laidOut.mockClear();
    drawn(answer(1, 30)).rows();
    expect(laidOut).toHaveBeenCalledTimes(0);
  });

  it("are the new ones as soon as the text, the width or the count of the signs is another", () => {
    const view = drawn(answer(0, 4));
    const same = (texts: readonly string[], columns: number, before: DrawnRows): DrawnRows => {
      view.change(texts, columns);
      const now = view.rows();
      expect(now).toEqual(drawn(texts, columns).rows());
      expect(now).not.toEqual(before);
      return now;
    };
    let rows = same([...answer(0, 4), "next 👩‍👩‍👧"], 60, view.rows());
    rows = same([...answer(0, 4), "next 👩‍👩‍👧 नमस्ते\nand a line below"], 60, rows);
    rows = same([...answer(0, 4), "next 👩‍👩‍👧 नमस्ते and\nand a line below"], 60, rows);
    rows = same(answer(2, 4), 60, rows);
    rows = same(answer(2, 4), 23, rows);
    countWideSigns({ isWide: () => true, isTold: true });
    same(answer(2, 4), 24, rows);
    view.change(answer(5, 4), 24);
    const wide = view.rows();
    countWideSigns(undefined);
    view.change(answer(5, 4), 24);
    expect(view.rows()).not.toEqual(wide);
  });
});
