/** What stands under the button: the name that opens, in the cells where it is drawn; and that marking stays what it was. */
import { Box, type DOMElement, Text, Transform } from "ink";
import { cleanup, render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatSelection, type MarkedChat } from "./chat-selection.js";
import { type DrawnRows, linkAt, linksIn } from "./drawn-text.js";
import { osc8Link } from "./markdown-format.js";
import { withoutLooseSpace } from "./page.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const CART = "omega-file:4:/shop/src/cart.js&";
const WEB = "https://example.com/a";

describe("the links of a drawn row", () => {
  it("are counted in cells, whatever colours stand around them", () => {
    const row = `see \u001B[34m\u001B[4m${osc8Link("src/cart.js", CART)}\u001B[24m\u001B[39m, 中文 ${osc8Link("日本", WEB)}!`;
    expect(linksIn(row)).toEqual([
      { address: CART, from: 4, to: 14 },
      { address: WEB, from: 22, to: 25 },
    ]);
    expect(linksIn("no link \u001B[1mhere\u001B[22m")).toEqual([]);
  });

  it("two names side by side are two", () => {
    expect(linksIn(osc8Link("a.js", CART) + osc8Link("b.js", WEB))).toEqual([
      { address: CART, from: 0, to: 3 },
      { address: WEB, from: 4, to: 7 },
    ]);
  });
});

describe("the link in a cell of a message", () => {
  /** Draws it and gives the address under each letter of the screen. */
  function drawn(node: React.ReactNode, columns: number) {
    let box: DOMElement | null = null;
    const view = render(
      <Box
        width={columns}
        ref={(one) => {
          box = one;
        }}
        flexDirection="column"
      >
        {node}
      </Box>,
    );
    // eslint-disable-next-line no-control-regex
    const rows = view
      .lastFrame()!
      .replace(/\u001B\]8;;[^\u0007]*\u0007|\u001B\[[0-9;]*m/gu, "")
      .split("\n");
    /** The letters that open `address`, as they stand on the screen. */
    const opens = (address: string): string =>
      rows
        .map((row, y) =>
          [...row].filter((_, x) => linkAt(box!, y, x)?.address === address).join(""),
        )
        .filter((row) => row !== "")
        .join("|");
    return { rows, opens, box: () => box! };
  }

  it("is exactly under the letters of the name, also in a list, a margin and a coloured line", () => {
    const { opens } = drawn(
      <Box paddingLeft={2} flexDirection="column">
        <Text>first row</Text>
        <Box>
          <Text>• </Text>
          <Text color="blue">
            the cart: <Text underline>{osc8Link("src/cart.js:4", CART)}</Text>, and{" "}
            {osc8Link("the docs", WEB)}
          </Text>
        </Box>
      </Box>,
      60,
    );
    expect(opens(CART)).toBe("src/cart.js:4");
    expect(opens(WEB)).toBe("the docs");
  });

  it("stays under a name that the window breaks, and under the second one of a row", () => {
    const text = `Two names in one line: ${osc8Link("src/a.js", WEB)} and then ${osc8Link("docs/a long name of a file.md", CART)} is the end.`;
    for (const columns of [13, 21, 30, 38, 47, 60]) {
      const { rows, opens } = drawn(
        <Transform transform={withoutLooseSpace}>
          <Text>{text}</Text>
        </Transform>,
        columns,
      );
      expect(opens(WEB).replaceAll("|", ""), rows.join("\n")).toBe("src/a.js");
      expect(opens(CART).replaceAll("|", " ").replace(/\s+/gu, " "), rows.join("\n")).toMatch(
        /^docs\/a ?long ?name ?of ?a ?file\.md$/u,
      );
    }
  });

  it("ends where a row is cut at the edge of the window", () => {
    const { rows, opens } = drawn(
      <Text wrap="truncate-end">{`Changed ${osc8Link("src/a-very-long-name.js", CART)} in 2s`}</Text>,
      20,
    );
    expect(rows[0]).toBe("Changed src/a-very-…");
    expect(opens(CART)).toBe("src/a-very-…");
  });

  it("is looked for in the text of that row alone: a click into a long pasted text is free", () => {
    const { box } = drawn(
      <Box flexDirection="column">
        <Text>{"a long line of a paste that names src/cart.js\n".repeat(4_000)}</Text>
      </Box>,
      40,
    );
    const start = performance.now();
    for (let at = 0; at < 200; at += 1) expect(linkAt(box(), 4_000, 10)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(400);
  });
});

describe("the button of the mouse", () => {
  const ROWS: DrawnRows = [
    [{ x: 0, text: "open src/cart.js now", goesOn: false }],
    [{ x: 0, text: "second row", goesOn: false }],
  ];
  function chat(more: Partial<MarkedChat> = {}) {
    let time = 1_000;
    const opened: string[] = [];
    const copied: string[] = [];
    let isHeld = false;
    const view: MarkedChat = {
      pointAt: (row) => (row === 0 || row === 1 ? { id: "a", row } : undefined),
      window: () => ({ top: 0, rows: 2 }),
      drawn: () => ["a"],
      textOf: () => ROWS,
      order: () => 0,
      between: () => ["a"],
      scrollBy: () => false,
      hold: (held) => void (isHeld = held),
      repaint: () => {},
      copy: (text) => (copied.push(text), ["Copied"]),
      columns: () => 40,
      linkAt: (_id, row, col) =>
        row === 0 && col >= 5 && col <= 15 ? { address: CART, from: 5, to: 15 } : undefined,
      open: (address) => opened.push(address) > 0,
      ...more,
    };
    const selection = new ChatSelection(view, () => time);
    const at = (kind: "press" | "drag" | "release", col: number, row = 0) =>
      selection.mouse({ kind, button: "left", col: col + 1, row: row + 1 });
    return {
      selection,
      at,
      opened,
      copied,
      isHeld: () => isHeld,
      wait: (ms: number) => void (time += ms),
    };
  }
  const SCREEN = "open src/cart.js now\nsecond row\n\n  bottom row";
  const lit = (painted: string): string => /\u001B\[7m(.*?)\u001B\[27m/u.exec(painted)?.[1] ?? "";

  it("opens the name when it comes up where it went down, and lights it up at once", () => {
    const { selection, at, opened, copied, isHeld } = chat();
    expect(at("press", 8)).toBe("marking");
    expect(lit(selection.paint(SCREEN))).toBe("src/cart.js");
    expect(opened).toEqual([]);
    expect(at("release", 8)).toBe("opened");
    expect([opened, copied, isHeld()]).toEqual([[CART], [], false]);
    selection.end();
  });

  it("puts the light out by itself", () => {
    vi.useFakeTimers();
    const { selection, at } = chat();
    at("press", 8);
    at("release", 8);
    vi.advanceTimersByTime(300);
    expect(selection.paint(SCREEN)).toBe(SCREEN);
    selection.end();
  });

  it("is an ordinary click beside a name, and where nothing opens now", () => {
    const beside = chat();
    beside.at("press", 2);
    expect(beside.at("release", 2)).toBe("click");
    const asks = chat({ open: () => false });
    asks.at("press", 8);
    expect(asks.at("release", 8)).toBe("click");
    asks.selection.end();
  });

  it("opens nothing when it was dragged, marks what it went over, and copies that", () => {
    const { selection, at, opened, copied } = chat();
    at("press", 5);
    at("drag", 15);
    expect(lit(selection.paint(SCREEN))).toBe("src/cart.js");
    expect(at("release", 15)).toBe("marking");
    expect([opened, copied]).toEqual([[], ["src/cart.js"]]);
    selection.end();
  });

  it("opens nothing when a terminal says no moves and the button comes up elsewhere", () => {
    const { selection, at, opened, copied } = chat();
    at("press", 8);
    expect(at("release", 8, 1)).toBe("marking");
    expect([opened, copied]).toEqual([[], []]);
    selection.end();
  });

  it("opens with the first click of two, and marks the word with the second one", () => {
    const { selection, at, opened, copied, wait } = chat();
    for (let click = 0; click < 2; click += 1) {
      at("press", 8);
      at("release", 8);
      wait(100);
    }
    expect([opened, copied]).toEqual([[CART], ["src/cart.js"]]);
    selection.end();
  });

  it("says a sentence for as long as it is told to, in the last row", () => {
    vi.useFakeTimers();
    const { selection } = chat();
    selection.say(
      ["Opened a very long name of a file that has no room", "Opened src/cart.js"],
      4_000,
    );
    vi.advanceTimersByTime(3_900);
    expect(selection.paint(SCREEN)).toContain("Opened src/cart.js");
    vi.advanceTimersByTime(200);
    expect(selection.paint(SCREEN)).toBe(SCREEN);
    selection.end();
  });

  it("gives the terminal no address that only Omega reads", () => {
    const { selection } = chat();
    const drawn = `x ${osc8Link("src/cart.js", `${CART}file:///shop/src`)} y ${osc8Link("b.js", "omega-file::/shop/b.js&")}`;
    expect(selection.paint(drawn)).toBe(
      `x ${osc8Link("src/cart.js", "file:///shop/src")} y ${osc8Link("b.js", "")}`,
    );
    selection.end();
  });
});
