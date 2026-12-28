import { Text } from "ink";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { surfaceEdge, surfacePad, surfaceWidth } from "../page.js";
import { defaultTuiTheme } from "../theme.js";
import { ChoiceScreen, linesInView, type ChoiceScreenProps } from "./ChoiceScreen.js";
import { rowsInFrame } from "./list-frame.test-helper.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

const [UP, DOWN, ENTER, ESC] = ["\u001b[A", "\u001b[B", "\r", "\u001b"];
const rowsOf = (frame: string | undefined): readonly string[] =>
  rowsInFrame((frame ?? "").replace(/\u001b\[[0-9;]*m/gu, ""));

function open(more: Partial<ChoiceScreenProps<string>> = {}) {
  const [onChoose, onBack] = [vi.fn(), vi.fn()];
  const view = render(
    <ChoiceScreen
      theme={defaultTuiTheme}
      title="Which colour?"
      lines={[
        { value: "r", words: "Red", more: "warm" },
        { value: "g", words: "Green", more: "calm", isNow: true },
        { value: "o", words: "Another one" },
      ]}
      marked="g"
      onChoose={onChoose}
      onBack={onBack}
      {...more}
    />,
  );
  return { ...view, rows: () => rowsOf(view.lastFrame()), onChoose, onBack };
}

describe("a screen that is chosen from", () => {
  it("is a title, dim lines where there are any, the lines and one hint", () => {
    expect(open().rows()).toEqual([
      "",
      "Which colour?",
      "Red    warm",
      expect.stringMatching(/^❯ Green {2}calm {3,}now$/u),
      "Another one",
      "Up and Down choose · Enter chooses · Esc back",
    ]);
    expect(
      open({ notes: ["It can be changed later."] })
        .rows()
        .slice(1, 4),
    ).toEqual(["Which colour?", "It can be changed later.", "Red    warm"]);
  });

  it("a marked line goes from edge to edge, and keeps the word now where it is cut", () => {
    const lines = [{ value: "g", words: "Green", more: "calm ".repeat(30), isNow: true }];
    for (const columns of [100, 40]) {
      const line = (open({ lines, columns }).lastFrame() ?? "").split("\n").find((row) => row.includes("❯"))!;
      expect(line).toMatch(/^ *❯ Green {2}calm.*… +now *$/u);
      expect(line.trimEnd().length).toBe(surfaceEdge(columns) + surfaceWidth(columns) - surfacePad(columns));
    }
  });

  it("Up and Down move within the list, Enter takes the marked line once, Esc goes back", async () => {
    const view = open();
    view.stdin.write(`${UP}${UP}${UP}`);
    await vi.waitFor(() => expect(view.rows()).toContain("❯ Red    warm"));
    view.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}`);
    await vi.waitFor(() => expect(view.rows()).toContain("❯ Another one"));
    view.stdin.write(`${ENTER}${ENTER}`);
    await vi.waitFor(() => expect(view.onChoose.mock.calls).toEqual([["o"]]));
    const other = open();
    other.stdin.write(ESC);
    await vi.waitFor(() => expect(other.onBack).toHaveBeenCalledTimes(1));
    expect(other.onChoose).not.toHaveBeenCalled();
  });

  it("a digit takes its line at once, unless the question may not be answered by one; typed text takes nothing", async () => {
    const view = open();
    view.stdin.write("1");
    await vi.waitFor(() => expect(view.onChoose).toHaveBeenCalledWith("r"));
    const asks = open({ digits: false });
    asks.stdin.write("1");
    asks.stdin.write(`hello${ENTER}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(asks.onChoose).not.toHaveBeenCalled();
    asks.stdin.write(ENTER);
    await vi.waitFor(() => expect(asks.onChoose).toHaveBeenCalledWith("g"));
  });

  it("a long list moves with its mark and says where it is", async () => {
    const lines = Array.from({ length: 30 }, (_, at) => ({ value: `${at}`, words: `Line ${at}` }));
    const view = open({ lines, marked: "14", room: 5 });
    expect(view.rows().slice(1)).toEqual([
      expect.stringMatching(/^Which colour\? {3,}13 to 17 of 30$/u),
      "Line 12",
      "Line 13",
      "❯ Line 14",
      "Line 15",
      "Line 16",
      "Up and Down choose · Enter chooses · Esc back",
    ]);
    for (const [total, marked, room] of [
      [30, 0, 5],
      [30, 29, 5],
      [30, 3, 1],
      [3, 2, 10],
      [1, 0, 0],
    ] as const) {
      const { start, end } = linesInView(total, marked, room);
      expect(
        marked >= start && marked < end && start >= 0 && end <= total,
        `${total} ${marked} ${room}`,
      ).toBe(true);
    }
  });

  it("an old letter takes its line, a choice may keep the screen open, and what the screen shows stands above its lines", async () => {
    const onChoose = vi.fn((value: string) => (value === "r" ? ("stays" as const) : undefined));
    const view = open({
      letters: { x: "r" },
      onChoose,
      children: <Text>nine colours are left</Text>,
      columns: 40,
    });
    expect(view.rows().slice(1, 5)).toEqual([
      "Which colour?",
      "nine colours are left",
      "Red    warm",
      expect.stringMatching(/^❯ Green {2}calm {3,}now$/u),
    ]);
    view.stdin.write("x");
    await vi.waitFor(() => expect(onChoose.mock.calls).toEqual([["r"]]));
    view.stdin.write("X");
    await vi.waitFor(() => expect(onChoose).toHaveBeenCalledTimes(2));
    view.stdin.write(`${DOWN}${ENTER}${ENTER}`);
    await vi.waitFor(() => expect(onChoose.mock.calls.at(-1)).toEqual(["o"]));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(onChoose).toHaveBeenCalledTimes(3);
  });

  it("a key that came too early chooses nothing and says so in the place of the hint, until the mark moves", async () => {
    const tooEarly = vi.fn((value: string, key: string) =>
      value === "g" ? `${key} came too early` : undefined,
    );
    const view = open({ tooEarly });
    view.stdin.write(ENTER);
    await vi.waitFor(() => expect(view.rows().at(-1)).toBe("Enter came too early"));
    expect(view.onChoose).not.toHaveBeenCalled();
    const onMark = vi.fn();
    view.rerender(
      <ChoiceScreen
        theme={defaultTuiTheme}
        title="Which colour?"
        lines={[
          { value: "r", words: "Red" },
          { value: "g", words: "Green" },
        ]}
        marked="g"
        tooEarly={tooEarly}
        onMark={onMark}
        onChoose={view.onChoose}
        onBack={view.onBack}
      />,
    );
    view.stdin.write(UP);
    await vi.waitFor(() => expect(view.rows().at(-1)).toBe("Up and Down choose · Enter chooses · Esc back"));
    expect(onMark.mock.calls).toEqual([["r"]]);
    view.stdin.write(ENTER);
    await vi.waitFor(() => expect(view.onChoose.mock.calls).toEqual([["r"]]));
  });
});
