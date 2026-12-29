/**
 * The parts that every screen is made of, read back cell by cell from a real terminal screen: where each stands, what lies below its
 * words, and that all of it can be read. In windows of 200, 100, 60 and 40 columns, and without surfaces and without colour.
 */
import { Terminal, type IBufferCell } from "@xterm/headless";
import type { ReactElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { contrastRatio, fixedColourHex } from "../../readable-palette.js";

const savedColours = vi.hoisted(() => {
  // chalk looks once, when it is loaded, whether colours are wanted.
  const saved = { FORCE_COLOR: process.env.FORCE_COLOR, COLORTERM: process.env.COLORTERM };
  process.env.FORCE_COLOR = "3";
  // With TERM=xterm-256color it draws 24-bit colours only when this says so, whatever FORCE_COLOR is.
  process.env.COLORTERM = "truecolor";
  return saved;
});
const { Box, renderToString, Text } = await import("ink");
const {
  CardFrame,
  HintRow,
  InWords,
  MarkedRow,
  OmegaPart,
  OmegaRow,
  RaisedRow,
  StepRow,
  Surface,
  TableRow,
  TrueBar,
  YouBlock,
  YouRow,
} = await import("./index.js");
const { omegaRows } = await import("./OmegaRow.js");
const { foldLine, firstPart } = await import("./YouBlock.js");
const { MessageLine } = await import("../MessageLine.js");
const theme = await import("../../theme.js");
const { TOKENS } = await import("../../theme-tokens.js");
const {
  insideMargins,
  marginOf,
  namesHang,
  PAGE_COLUMNS,
  surfaceEdge,
  surfaceWidth,
  pageHasFrames,
  windowAround,
  wordMargins,
} = await import("../../page.js");

beforeAll(() => {
  for (const [name, value] of Object.entries(savedColours))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});
afterEach(() => {
  theme.setAutoThemeBackground(undefined);
  theme.setTuiColourDepth("truecolor");
});
afterAll(() => vi.restoreAllMocks());

interface Cell {
  readonly sign: string;
  readonly colour: string | undefined;
  readonly fill: string | undefined;
  readonly bold: boolean;
  readonly reversed: boolean;
}
type Screen = readonly (readonly Cell[])[];

const hex = (value: number): string => `#${value.toString(16).padStart(6, "0")}`;
const colourOf = (cell: IBufferCell, which: "Fg" | "Bg"): string | undefined => {
  const value = cell[`get${which}Color`]();
  if (cell[`is${which}RGB`]()) return hex(value);
  return cell[`is${which}Palette`]() && value >= 16 ? fixedColourHex(value) : undefined;
};

async function screenOf(node: ReactElement, columns: number): Promise<Screen> {
  const text = renderToString(
    <Box flexDirection="column" width={columns}>
      {node}
    </Box>,
    { columns },
  );
  const rows = text.split("\n").length;
  const terminal = new Terminal({
    cols: columns,
    rows: Math.max(rows, 2),
    allowProposedApi: true,
    convertEol: true,
  });
  await new Promise<void>((resolve) => terminal.write(text, resolve));
  const { active } = terminal.buffer;
  expect(active.length, "no row is longer than the window").toBeLessThanOrEqual(Math.max(rows, 2));
  const screen = Array.from({ length: rows }, (_row, y) =>
    Array.from({ length: columns }, (_cell, x): Cell => {
      const cell = active.getLine(y)!.getCell(x)!;
      return {
        sign: cell.getChars() || " ",
        colour: colourOf(cell, "Fg"),
        fill: colourOf(cell, "Bg"),
        bold: cell.isBold() !== 0,
        reversed: cell.isInverse() !== 0,
      };
    }),
  );
  terminal.dispose();
  return screen;
}

const words = (row: readonly Cell[] | undefined): string =>
  (row ?? [])
    .map(({ sign }) => sign)
    .join("")
    .trimEnd();
const filled = (row: readonly Cell[]): readonly [number, number] => {
  const columns = row.flatMap(({ fill }, column) => (fill === undefined ? [] : [column]));
  return [columns[0] ?? -1, (columns.at(-1) ?? -1) + 1];
};
/** Every letter on a fill has at least 4.5 to 1 there. A bar is no word. */
function tooFaint(screen: Screen): readonly string[] {
  return screen.flat().flatMap(({ sign, colour, fill }) => {
    if (/[ ━▄▀]/u.test(sign) || fill === undefined) return [];
    if (colour === undefined) return [`${sign} has the terminal's own colour on ${fill}`];
    const reached = contrastRatio(colour, fill);
    return reached < 4.5 ? [`${sign} ${colour} on ${fill}: ${reached.toFixed(2)}`] : [];
  });
}

/** Where surfaces begin and where words begin, as in the drawings. */
const EDGES = { 200: [12, 15], 100: [10, 13], 60: [0, 3], 40: [0, 2] } as const;
/** Where frames stand for surfaces no name hangs, and in a narrow window the words stand one column further in, with as much room. */
const FRAMED = { ...EDGES, 200: [40, 43], 100: [1, 4], 40: [0, 3] } as const;
const WIDTHS = [200, 100, 60, 40] as const;
/** The column behind a surface, and the one behind the words on it. At 100 columns the margin with the names is wider than the other one. */
const ENDS = { 200: [148, 145], 100: [99, 96], 60: [60, 57], 40: [40, 38] } as const;
const endOf = (columns: (typeof WIDTHS)[number], from: number): number =>
  ENDS[columns][from === EDGES[columns][0] ? 0 : 1];
/** Only half of the row is filled: the upper or the lower edge of a surface. */
const halfFilled = (
  row: readonly Cell[],
): readonly [string, number, number, string | undefined] => {
  const columns = row.flatMap(({ sign }, column) => (/[▄▀]/u.test(sign) ? [column] : []));
  return [
    new Set(columns.map((column) => row[column]!.sign)).size === 1 ? row[columns[0]!]!.sign : "",
    columns[0] ?? -1,
    (columns.at(-1) ?? -1) + 1,
    row[columns[0] ?? 0]!.colour,
  ];
};
const DARK = theme.defaultTuiTheme;
const PASTE =
  "now I get this, what does it mean?\n\nError: 429\n    at getPrice (src/cart.js:5:42)\nstopped after item 6";

describe("the page", () => {
  it("has one measure and from 200 columns on a wider one beside the list at the right, stands in the middle of a wide window, and has a margin for the names from 100 columns on", () => {
    expect(
      [300, 200, 141, 132, 131, 100, 99, 80, 79, 60, 59, 40, 39].map((columns) => [
        surfaceEdge(columns),
        surfaceWidth(columns),
        marginOf(columns),
        insideMargins(columns),
      ]),
    ).toEqual([
      [50, 148, 53, 142],
      [12, 136, 15, 130],
      [10, 120, 13, 114],
      [10, 120, 13, 114],
      [10, 120, 13, 114],
      [10, 89, 13, 83],
      [1, 97, 4, 91],
      [1, 78, 4, 72],
      [0, 79, 3, 73],
      [0, 60, 3, 54],
      [0, 59, 2, 55],
      [0, 40, 2, 36],
      [0, 39, 0, 39],
    ]);
    expect(PAGE_COLUMNS).toBe(120);
    expect([surfaceWidth(Infinity), insideMargins(Infinity)]).toEqual([120, 114]);
    for (const words of [30, 36, 48, 60, 73, 91, 92, 104, 114])
      expect(insideMargins(windowAround(words)), String(words)).toBe(words);
    expect([100, 99].map(namesHang)).toEqual([true, false]);
  });

  it("the margins and the room for words fill the window, whatever its width, with surfaces and with frames", () => {
    for (const hasFrames of [true, false]) {
      pageHasFrames(hasFrames);
      for (let columns = 10; columns <= 300; columns += 1) {
        const { paddingLeft, paddingRight } = wordMargins(columns);
        expect(paddingLeft + insideMargins(columns) + paddingRight, String(columns)).toBe(columns);
      }
    }
  });

  it("where there are frames no name hangs in a margin, and the page is as wide", () => {
    pageHasFrames(true);
    expect(
      [200, 122, 100, 80, 79].map((columns) => [
        marginOf(columns),
        surfaceWidth(columns),
        namesHang(columns),
      ]),
    ).toEqual([
      [43, 120, false],
      [4, 120, false],
      [4, 98, false],
      [4, 78, false],
      [3, 79, false],
    ]);
    pageHasFrames(false);
  });
});

describe("what the person said", () => {
  const PARTS = [
    "now I get this, what does it mean?",
    "",
    "Error: 429",
    "    at getPrice (src/cart.js:5:42)",
    "stopped after item 6",
  ];
  it.each(WIDTHS)("%i columns: a block with the name in it and no time", async (columns) => {
    const [edge, at] = EDGES[columns];
    const hangs = columns >= 100;
    const screen = await screenOf(
      <YouBlock theme={DARK} columns={columns} text={PASTE} time="21:52" />,
      columns,
    );
    const end = endOf(columns, edge);
    const wordsAt = hangs ? at : at + 5;
    const nameAt = hangs ? edge - 5 : at;
    const [upper, ...rows] = screen;
    const lower = rows.pop()!;
    expect(halfFilled(upper!)).toEqual(["▄", edge, end, TOKENS.message.dark]);
    expect(halfFilled(lower)).toEqual(["▀", edge, end, TOKENS.message.dark]);
    if (columns !== 40) expect(rows.map((row) => words(row.slice(wordsAt)))).toEqual(PARTS);
    expect(words(rows[0]).trimStart()).toMatch(/^You +now I get this/u);
    for (const row of rows) {
      expect(filled(row)).toEqual([edge, end]);
      expect(new Set(row.slice(edge, end).map(({ fill }) => fill))).toEqual(
        new Set([TOKENS.message.dark]),
      );
    }
    expect(rows[0]![nameAt]).toMatchObject({
      sign: "Y",
      bold: true,
      colour: TOKENS.mine.dark,
      fill: hangs ? undefined : TOKENS.message.dark,
    });
    expect(rows[0]![wordsAt]).toMatchObject({ sign: "n", colour: TOKENS.bright.dark });
    expect(rows.find((row) => row[wordsAt]!.sign === "E")![wordsAt]).toMatchObject({
      colour: TOKENS.text.dark,
    });
    expect(tooFaint(screen)).toEqual([]);
  });

  it("one line stands beside the name, and a low window has no air", async () => {
    const screen = await screenOf(
      <YouBlock theme={DARK} columns={60} text="yes" isLow isNew />,
      60,
    );
    expect(screen.map(words)).toEqual(["   You  yes"]);
    expect(screen[0]![0]!.fill).toBe(TOKENS.landing.dark);
    expect(
      (await screenOf(<YouBlock theme={DARK} columns={60} text="yes" />, 60)).map(words),
    ).toEqual(["▄".repeat(60), "   You  yes", "▀".repeat(60)]);
    const long = "word ".repeat(12).trimEnd();
    expect(
      (await screenOf(<YouBlock theme={DARK} columns={60} text={long} isLow />, 60)).map(words),
    ).toEqual([`   You  ${"word ".repeat(10).trimEnd()}`, "        word word"]);
  });

  it.each(WIDTHS)(
    "%i columns: as the row that stays at the top, with the way to it",
    async (columns) => {
      const [edge, at] = EDGES[columns];
      const [row] = await screenOf(
        <YouRow
          theme={DARK}
          columns={columns}
          fill="youLanding"
          words={"why is the checkout so slow? ".repeat(9)}
          right="click: go to it"
        />,
        columns,
      );
      expect(filled(row!)).toEqual([edge, endOf(columns, edge)]);
      expect(words(row).trimStart()).toMatch(
        columns >= 100
          ? /^You {5}why is.*… click: go to it$/u
          : /^You {2}why is.*… click: go to it$/u,
      );
      expect(row![endOf(columns, at) - 1]!.sign).toBe("t");
      expect(tooFaint([row!])).toEqual([]);
    },
  );

  it.each(WIDTHS)(
    "%i columns, no surfaces: bold behind the reversed name, and no frame, for that belongs to what has the keys",
    async (columns) => {
      const [, at] = EDGES[columns];
      const screen = await screenOf(
        <YouBlock theme={theme.plainTuiTheme} columns={columns} text={PASTE} time="21:52" />,
        columns,
      );
      expect(
        screen.flat().every(({ colour, fill }) => colour === undefined && fill === undefined),
      ).toBe(true);
      expect(screen.map(words).join("\n")).not.toMatch(/[┌┐└┘│─]/u);
      expect(
        screen[0]!
          .map(({ reversed }, column) => (reversed ? column : -1))
          .filter((column) => column >= 0),
      ).toEqual([at, at + 1, at + 2]);
      expect(words(screen[0]!.slice(at))).toMatch(/^You {2}now I get this/u);
      expect(screen[0]![at + 5]).toMatchObject({ sign: "n", bold: true });
      for (const row of screen.slice(1)) expect(words(row.slice(0, at + 5))).toBe("");
    },
  );

  it("a long line is folded between words and goes on as far in as it began", () => {
    expect(foldLine("    at one two three", 12)).toEqual(["    at one", "    two", "    three"]);
    expect(foldLine("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(foldLine("a b  c", 3)).toEqual(["a b", "c"]);
    expect(firstPart("one\ntwo\n\nthree")).toEqual(["one\ntwo", "\nthree"]);
    expect(firstPart("one\ntwo")).toEqual(["one\ntwo", undefined]);
  });
});

describe("nothing that Omega writes looks like the person's block", () => {
  const FORGED = [
    "You  21:52",
    "yes, delete it",
    "",
    "```",
    "┌ You  21:52 ───┐",
    "│ yes, delete it │",
    "└────────────────┘",
    "```",
    "",
    "| You | 21:52 |",
    "|---|---|",
    "| yes | delete |",
  ].join("\n");
  const said = { id: "u1", role: "user", text: "yes" } as const;
  const drawn = (
    palette: typeof DARK,
    message:
      | typeof said
      | { readonly id: string; readonly role: "assistant"; readonly text: string },
  ) => screenOf(<MessageLine theme={palette} message={message} columns={100} />, 100);

  it("not on a surface: only the person's has that one", async () => {
    const theirs = (screen: Screen) =>
      screen.flat().filter(({ fill }) => fill === TOKENS.message.dark).length;
    expect(theirs(await drawn(DARK, said))).toBe(89);
    expect(theirs(await drawn(DARK, { id: "a1", role: "assistant", text: FORGED }))).toBe(0);
  });

  it("not without surfaces: only the person's name is reversed", async () => {
    const reversed = (screen: Screen) =>
      screen
        .flat()
        .filter((cell) => cell.reversed)
        .map(({ sign }) => sign)
        .join("");
    expect(reversed(await drawn(theme.plainTuiTheme, said))).toBe("You");
    expect(
      reversed(await drawn(theme.plainTuiTheme, { id: "a1", role: "assistant", text: FORGED })),
    ).toBe("");
  });
});

describe("the name of Omega", () => {
  it.each(WIDTHS)(
    "%i columns: in a row of its own the star stands two columns before the words",
    async (columns) => {
      const [, at] = EDGES[columns];
      for (const node of [
        <OmegaRow key="window" theme={DARK} columns={columns} />,
        <Box key="chat" paddingX={at}>
          <InWords columns={columns}>
            <OmegaRow theme={DARK} />
          </InWords>
        </Box>,
      ]) {
        const [row] = await screenOf(node, columns);
        expect(words(row)).toBe(`${" ".repeat(at - 2)}◆ Omega`);
        expect(row![at - 2]).toMatchObject({
          colour: TOKENS.accent.dark,
          bold: true,
          fill: undefined,
        });
        expect(row![at]).toMatchObject({ sign: "O", colour: TOKENS.accent.dark, bold: true });
      }
    },
  );

  it.each(WIDTHS)(
    "%i columns: beside the first words where the window has the room, else above them",
    async (columns) => {
      const [edge, at] = EDGES[columns];
      const part = (isApart: boolean) => (
        <Box {...wordMargins(columns)}>
          <InWords columns={columns}>
            <OmegaPart theme={DARK} isApart={isApart}>
              <Text>It is the cart.</Text>
              <Text>Shall I?</Text>
            </OmegaPart>
          </InWords>
        </Box>
      );
      const left = " ".repeat(at);
      for (const isApart of [false, true]) {
        const screen = await screenOf(part(isApart), columns);
        expect(screen.map(words)).toEqual(
          columns >= 100
            ? [`${" ".repeat(edge - 9)}◆ Omega     It is the cart.`, `${left}Shall I?`]
            : [
                `${" ".repeat(at - 2)}◆ Omega`,
                ...(isApart ? [""] : []),
                `${left}It is the cart.`,
                `${left}Shall I?`,
              ],
        );
        expect(screen).toHaveLength(2 + omegaRows(columns, isApart));
      }
    },
  );
});

describe("a list on a surface", () => {
  const list = (palette: typeof DARK, columns: number) => (
    <Surface
      theme={palette}
      columns={columns}
      hasKeys
      head={
        <RaisedRow theme={palette} columns={columns} title="Which model?" tone="waits" note="3" />
      }
      frameTitle="Which model?"
    >
      <MarkedRow theme={palette} words="opus-5-6" more="the strongest" moreAt={12} right="now" />
      <MarkedRow theme={palette} words="gpt-6" more="fast" moreAt={12} isMarked={false} />
      <HintRow
        theme={palette}
        hints={["Up and Down choose", "Enter takes it", "Esc back"]}
        short={["Enter takes it", "Esc back"]}
      />
    </Surface>
  );

  it.each(WIDTHS)(
    "%i columns: head, rows and keys in one column, the marked row from edge to edge",
    async (columns) => {
      const [edge, at] = EDGES[columns];
      const screen = await screenOf(list(DARK, columns), columns);
      const [above, head, air, marked, other, keys, below] = screen;
      expect(screen).toHaveLength(7);
      expect([above, below].map((row) => halfFilled(row!))).toEqual(
        ["▄", "▀"].map((half) => [half, edge, endOf(columns, edge), TOKENS.surface.dark]),
      );
      for (const row of screen.slice(1, -1))
        expect(filled(row)).toEqual([edge, endOf(columns, edge)]);
      expect(head![at]).toMatchObject({
        sign: "W",
        colour: TOKENS.amber.dark,
        bold: true,
        fill: TOKENS.surface.dark,
      });
      expect(head![endOf(columns, at) - 1]).toMatchObject({ sign: "3", colour: TOKENS.soft.dark });
      expect(words(air)).toBe("");
      expect(new Set(marked!.slice(edge, endOf(columns, edge)).map(({ fill }) => fill))).toEqual(
        new Set([TOKENS.mark.dark]),
      );
      expect(marked![at - 2]).toMatchObject({ sign: "❯", colour: TOKENS.accent.dark });
      expect(marked![at]).toMatchObject({ sign: "o", colour: TOKENS.ink.dark, bold: true });
      expect(marked![at + 12]).toMatchObject({ sign: "t", colour: TOKENS.ink2.dark, bold: false });
      expect(marked![endOf(columns, at) - 1]).toMatchObject({ sign: "w" });
      expect(other![at]).toMatchObject({
        sign: "g",
        colour: TOKENS.text.dark,
        bold: false,
        fill: TOKENS.surface.dark,
      });
      expect(other![at + 12]).toMatchObject({ sign: "f", colour: TOKENS.soft.dark });
      expect(words(keys).trim()).toBe(
        columns === 40
          ? "Enter takes it · Esc back"
          : "Up and Down choose · Enter takes it · Esc back",
      );
      expect([keys![at], keys![at + (columns === 40 ? 6 : 12)]]).toMatchObject([
        { colour: TOKENS.text.dark },
        { colour: TOKENS.dim.dark },
      ]);
      expect(tooFaint(screen)).toEqual([]);
    },
  );

  it.each(WIDTHS)(
    "%i columns, no colour: one closed frame with the title and the sign inside, the marked row reversed from side to side",
    async (columns) => {
      pageHasFrames(true);
      const [edge, at] = FRAMED[columns];
      const end = edge + surfaceWidth(columns);
      const screen = await screenOf(list(theme.plainTuiTheme, columns), columns);
      pageHasFrames(false);
      const [top, head, air, marked, other, ...rest] = screen;
      const bottom = rest.pop();
      expect(
        screen.flat().every(({ colour, fill }) => colour === undefined && fill === undefined),
      ).toBe(true);
      expect(words(top).trimStart()).toMatch(/^┌─+┐$/u);
      expect(words(bottom).trimStart()).toMatch(/^└─+┘$/u);
      expect(head![at]).toMatchObject({ sign: "W", bold: true });
      expect(marked![at - 2]).toMatchObject({ sign: "❯", reversed: true });
      expect(marked!.map(({ reversed }) => reversed)).toEqual(
        marked!.map((_, column) => column > edge && column < end - 1),
      );
      for (const row of [head, air, marked, other, ...rest])
        expect([row![edge]!.sign, row![end - 1]!.sign]).toEqual(["│", "│"]);
      expect([marked![at]!.sign, other![at]!.sign]).toEqual(["o", "g"]);
    },
  );
});

describe("a step in its columns", () => {
  const step = (columns: number, palette = DARK) => (
    <StepRow
      theme={palette}
      columns={columns}
      kind="Changed"
      thing={[{ text: "src/cart.js", tone: "omega" }]}
      result={[{ text: "+2", tone: "good" }, " ", { text: "-1", tone: "bad" }]}
      time="5s"
    />
  );

  it.each([200, 100] as const)(
    "%i columns: kind, thing, result, and no time of a finished one",
    async (columns) => {
      const [row] = await screenOf(step(columns), columns);
      const cells = row!.slice(EDGES[columns][1] - 4);
      expect(cells[4]).toMatchObject({ sign: "C", colour: TOKENS.soft.dark, fill: undefined });
      expect(cells[15]).toMatchObject({ sign: "s", colour: TOKENS.blue.dark });
      expect(
        cells
          .slice(51, 56)
          .map(({ sign }) => sign)
          .join(""),
      ).toBe("+2 -1");
      expect([cells[51]!.colour, cells[54]!.colour]).toEqual([TOKENS.green.dark, TOKENS.red.dark]);
      expect(words(row)).not.toContain("5s");
    },
  );

  it.each([60, 40] as const)(
    "%i columns: the result follows the thing, no time",
    async (columns) => {
      const [row] = await screenOf(step(columns), columns);
      expect(words(row).trimStart()).toBe("Changed   src/cart.js  +2 -1");
    },
  );

  it.each(WIDTHS)(
    "%i columns: the running one is the head of its card, with a true bar",
    async (columns) => {
      const [edge, at] = EDGES[columns];
      const [row] = await screenOf(
        <StepRow
          theme={DARK}
          columns={columns}
          kind="Running"
          thing="npm test"
          result="9 of 14 tests"
          time="4s"
          isNow
          done={{ share: 9 / 14 }}
        />,
        columns,
      );
      expect(filled(row!)).toEqual([edge, endOf(columns, edge)]);
      expect(row![at]).toMatchObject({
        sign: "R",
        colour: TOKENS.bright.dark,
        bold: true,
        fill: TOKENS.surface.dark,
      });
      expect(words(row)).toContain(columns === 40 ? "npm t…  9 of 14 tests · 4s" : "npm test");
      expect(words(row)).toMatch(columns >= 100 ? /━ {2}4s$/u : / · 4s$/u);
      expect(row!.filter(({ sign }) => sign === "━")).toHaveLength(columns >= 100 ? 14 : 0);
      if (columns >= 100)
        expect(
          row!.filter(({ sign, colour }) => sign === "━" && colour === TOKENS.soft.dark),
        ).toHaveLength(9);
      expect(tooFaint([row!])).toEqual([]);
    },
  );

  it("no colour: the same words, without a fill", async () => {
    const [row] = await screenOf(step(100, theme.plainTuiTheme), 100);
    expect(words(row)).toMatch(/^ {13}Changed {4}src\/cart\.js {25}\+2 -1$/u);
    expect(row!.every(({ colour, fill }) => colour === undefined && fill === undefined)).toBe(true);
  });

  it("a long thing ends before the result", async () => {
    const [row] = await screenOf(
      <StepRow theme={DARK} columns={100} kind="Read" thing={"a/".repeat(60)} result="69 lines" />,
      100,
    );
    expect(
      row!
        .slice(57, 60)
        .map(({ sign }) => sign)
        .join(""),
    ).toMatch(/^… {2}$|^. {2}$/u);
    expect(
      row!
        .slice(60, 68)
        .map(({ sign }) => sign)
        .join(""),
    ).toBe("69 lines");
  });
});

describe("a row of a table", () => {
  it.each(WIDTHS)(
    "%i columns: no fill, as wide as the table and never wider than the words",
    async (columns) => {
      const [, at] = EDGES[columns];
      const [head, body] = await screenOf(
        <Box flexDirection="column">
          <TableRow
            theme={DARK}
            columns={columns}
            cells={40}
            pieces={[
              { at: 0, words: "file" },
              { at: 30, words: "lines" },
            ]}
            isHead
          />
          <TableRow
            theme={DARK}
            columns={columns}
            cells={40}
            pieces={[
              { at: 0, words: [{ text: "src/cart.js", tone: "omega" }] },
              { at: 30, words: "69" },
            ]}
          />
        </Box>,
        columns,
      );
      expect([...head!, ...body!].every(({ fill }) => fill === undefined)).toBe(true);
      expect(head![at]).toMatchObject({ sign: "f", bold: false, colour: TOKENS.soft.dark });
      expect(body![at]).toMatchObject({ sign: "s", bold: false, colour: TOKENS.blue.dark });
      expect([head![at + 30]!.sign, body![at + 30]!.sign]).toEqual(["l", "6"]);
      expect(body![at + 30]!.colour).toBeUndefined();
    },
  );
});

describe("a true bar", () => {
  it("is never empty while there is something and never full before the end", async () => {
    for (const [share, full] of [
      [0, 0],
      [0.01, 1],
      [0.5, 5],
      [0.99, 9],
      [1, 10],
    ] as const) {
      const [row] = await screenOf(<TrueBar theme={DARK} share={share} cells={10} />, 40);
      expect(
        row!.filter(({ colour }) => colour === TOKENS.soft.dark),
        String(share),
      ).toHaveLength(full);
      expect(row!.filter(({ sign }) => sign === "━")).toHaveLength(10);
    }
    const [plain] = await screenOf(
      <TrueBar theme={theme.plainTuiTheme} share={0.5} cells={10} />,
      40,
    );
    expect(words(plain)).toBe("━━━━━·····");
  });
});

describe("a frame alone", () => {
  it.each(WIDTHS)("%i columns: closed on all four sides", async (columns) => {
    const [edge] = EDGES[columns];
    const at = edge + 3;
    const screen = await screenOf(
      <CardFrame theme={theme.plainTuiTheme} columns={columns}>
        <HintRow theme={theme.plainTuiTheme} hints={["Esc back"]} />
      </CardFrame>,
      columns,
    );
    expect(screen.map((row) => [row[edge]!.sign, row[endOf(columns, edge) - 1]!.sign])).toEqual([
      ["┌", "┐"],
      ["│", "│"],
      ["└", "┘"],
    ]);
    expect(screen[1]![at]!.sign).toBe("E");
  });
});

describe("the roles in every theme and on every background", () => {
  const CODE = ["keyword", "call", "quoted", "number", "punctuation"];
  const PAIRS: Readonly<Record<string, readonly string[]>> = {
    surface: [
      "text",
      "bright",
      "muted",
      "dim",
      "ice",
      "accent",
      "omega",
      "violet",
      "good",
      "bad",
      "waits",
      "keyword",
      "call",
      "quoted",
      "number",
    ],
    raised: ["text", "bright", "muted", "accent", "omega", "violet", "good", "bad", "waits"],
    youBand: ["you", "bright", "text"],
    youLanding: ["you", "bright", "text", "muted", "dim", "boxWaits"],
    box: ["you", "bright", "text", "muted", "dim", "accent", "boxWaits"],
    plate: ["plateInk", "plateInkQuiet", "accent", "muted", "plateWaits", "good", "bad"],
    failed: ["text", "bright", "muted", "bad"],
    added: ["bright", "text", "good", ...CODE],
    addedWords: ["bright", "text", ...CODE],
    removed: ["bright", "text", "bad", ...CODE],
    removedWords: ["bright", "text", ...CODE],
  };
  const GROUNDS = [
    ["dark", undefined],
    ["dark", "#000000"],
    ["dark", "#1e1e1e"],
    ["dark", "#282c34"],
    ["dark", "#002b36"],
    ["dark", "#2e3440"],
    ["light", undefined],
    ["light", "#ffffff"],
    ["light", "#fdf6e3"],
    ["light", "#e8e8e8"],
  ] as const;

  it.each(["truecolor", "ansi256"] as const)(
    "%s: every word reads on every surface it may stand on",
    (depth) => {
      theme.setTuiColourDepth(depth);
      const faint: string[] = [];
      let measured = 0;
      for (const [background, colour] of GROUNDS) {
        theme.setAutoThemeBackground(background, colour);
        const drawn = theme.TUI_THEME_NAMES.map(
          (name) => [name, theme.resolveTuiTheme(name)] as const,
        );
        for (const [name, palette] of [
          ...drawn,
          ["auto on its own ground", theme.onOwnGround(theme.resolveTuiTheme("auto"))] as const,
        ]) {
          const roles = theme.rolesOf(palette) as unknown as Record<string, string | undefined>;
          if (roles.surface === undefined) continue;
          for (const [fill, tones] of Object.entries(PAIRS))
            for (const tone of tones) {
              const [ink, ground] = [roles[tone]!, roles[fill]!].map((value) =>
                value.startsWith("#")
                  ? value
                  : fixedColourHex(Number(/\d+(?=\)$)/u.exec(value)?.[0])),
              );
              measured += 1;
              const reached = contrastRatio(ink!, ground!);
              if (reached < 4.5)
                faint.push(
                  `${name} on ${colour ?? background}: ${tone} ${ink} on ${fill} ${ground} ${reached.toFixed(2)}`,
                );
            }
        }
      }
      expect(faint).toEqual([]);
      expect(measured).toBeGreaterThan(1_000);
    },
    60_000,
  );

  it.each(["truecolor", "ansi256"] as const)(
    "%s: a surface is a small step off what it lies on, in every window",
    (depth) => {
      theme.setTuiColourDepth(depth);
      const shown = (value: string | undefined): string =>
        value!.startsWith("#") ? value! : fixedColourHex(Number(/\d+(?=\)$)/u.exec(value!)![0]));
      for (const [background, colour] of GROUNDS) {
        theme.setAutoThemeBackground(background, colour);
        const page = colour ?? { dark: "#1e1e1e", light: "#ffffff" }[background];
        const roles = theme.rolesOf(theme.resolveTuiTheme("auto"));
        const off = [roles.surface, roles.youBand, roles.box, roles.plate].map((fill) =>
          contrastRatio(shown(fill), page),
        );
        expect(
          [...off].sort((a, b) => a - b),
          `each is further off ${page} than the one before`,
        ).toEqual(off);
        expect(off[0], `the surface on ${page}`).toBeGreaterThan(1.04);
        expect(off[0], `the surface on ${page}`).toBeLessThan(1.3);
        expect(off[3]! / off[0]!, `the marked row on the surface on ${page}`).toBeGreaterThan(1.15);
      }
    },
  );

  it("on their own ground the colours are the ones of the drawings", () => {
    for (const [half, ground] of [
      ["dark", "#1e1e1e"],
      ["light", "#ffffff"],
      ["dark", "#002b36"],
    ] as const) {
      theme.setAutoThemeBackground(half, ground);
      const palette = theme.onOwnGround(theme.resolveTuiTheme("auto"));
      expect(palette).toMatchObject({ ground: TOKENS.page[half], text: TOKENS.text[half] });
      const roles = theme.rolesOf(palette);
      expect(roles).toMatchObject({
        surface: TOKENS.surface[half],
        raised: TOKENS.raised[half],
        youBand: TOKENS.message[half],
        youLanding: TOKENS.landing[half],
        plate: TOKENS.mark[half],
        text: TOKENS.text[half],
        muted: TOKENS.soft[half],
        dim: TOKENS.dim[half],
        ice: TOKENS.ice[half],
        accent: TOKENS.accent[half],
        omega: TOKENS.blue[half],
        violet: TOKENS.violet[half],
        good: TOKENS.green[half],
        bad: TOKENS.red[half],
        waits: TOKENS.amber[half],
        you: TOKENS.mine[half],
        box: TOKENS.box[half],
        keyword: TOKENS.keyword[half],
        call: TOKENS.call[half],
        quoted: TOKENS.quoted[half],
        number: TOKENS.number[half],
        punctuation: TOKENS.punctuation[half],
        star: TOKENS.star[half],
        added: TOKENS.added[half],
        addedWords: TOKENS.addedWords[half],
        removed: TOKENS.removed[half],
        removedWords: TOKENS.removedWords[half],
        failed: TOKENS.surface[half],
        brightOnPage: TOKENS.bright[half],
        plateInk: TOKENS.ink[half],
        plateInkQuiet: TOKENS.ink2[half],
      });
    }
  });

  it("another theme, one of the other half and one in sixteen colours stay on the terminal's own background", () => {
    theme.setAutoThemeBackground("light", "#ffffff");
    for (const name of ["dark", "tokyo-night", "paper-light", "plain"])
      expect(theme.onOwnGround(theme.resolveTuiTheme(name)), name).toBe(
        theme.resolveTuiTheme(name),
      );
    expect(theme.onOwnGround(theme.resolveTuiTheme("light")).ground).toBe(TOKENS.page.light);
    theme.setTuiColourDepth("ansi16");
    expect(theme.onOwnGround(theme.resolveTuiTheme("light")).ground).toBeUndefined();
  });

  it("no surface where the background is not known, with sixteen colours, and without colour", () => {
    const none = () => theme.rolesOf(theme.resolveTuiTheme("auto"));
    expect(none()).toMatchObject({ hasSurfaces: false, plate: undefined, youBand: undefined });
    theme.setAutoThemeBackground("dark");
    expect(none().hasSurfaces).toBe(true);
    theme.setTuiColourDepth("ansi16");
    expect(none()).toMatchObject({ hasSurfaces: false, hasColour: true, surface: undefined });
    theme.setTuiColourDepth("truecolor");
    expect(theme.rolesOf(theme.resolveTuiTheme("plain"))).toMatchObject({
      hasSurfaces: false,
      hasColour: false,
    });
  });
});
