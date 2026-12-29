/**
 * The one form of every list, read back cell by cell: where its words stand, how many rows it takes, which row is marked, that every word
 * can be read, and what is left of it without colours.
 */
import { Terminal } from "@xterm/headless";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { contrastRatio } from "../../readable-palette.js";
import type { DrawnListProps } from "./ListCard.js";

const savedForceColor = vi.hoisted(() => {
  // chalk looks once, when it is loaded, whether colours are wanted.
  const saved = process.env.FORCE_COLOR;
  process.env.FORCE_COLOR = "3";
  return saved;
});
const { Box, renderToString } = await import("ink");
const { ListCard, listCardRows } = await import("./ListCard.js");
const { MarkedRow } = await import("./MarkedRow.js");
const { ChoiceHint, keysOfList } = await import("../choice-hint.js");
const { insideMargins, surfaceEdge, surfacePad, surfaceWidth } = await import("../../page.js");
const theme = await import("../../theme.js");

beforeAll(() => {
  if (savedForceColor === undefined) delete process.env.FORCE_COLOR;
  else process.env.FORCE_COLOR = savedForceColor;
});
afterEach(() => theme.setAutoThemeBackground(undefined));

interface Cell {
  readonly sign: string;
  readonly colour: string | undefined;
  readonly fill: string | undefined;
  readonly bold: boolean;
  readonly underlined: boolean;
  readonly reversed: boolean;
}
const hex = (value: number): string => `#${value.toString(16).padStart(6, "0")}`;

async function screenOf(
  node: ReactElement,
  columns: number,
): Promise<readonly (readonly Cell[])[]> {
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
        colour: cell.isFgRGB() ? hex(cell.getFgColor()) : undefined,
        fill: cell.isBgRGB() ? hex(cell.getBgColor()) : undefined,
        bold: cell.isBold() !== 0,
        underlined: cell.isUnderline() !== 0,
        reversed: cell.isInverse() !== 0,
      };
    }),
  );
  terminal.dispose();
  return screen;
}
const words = (row: readonly Cell[]): string =>
  row
    .map(({ sign }) => sign)
    .join("")
    .trimEnd();

const DARK = theme.defaultTuiTheme;
const LIGHT = theme.lightTuiTheme;
const PLAIN = theme.plainTuiTheme;
const TABS = ["All", "Chat", "Code"].map((label) => ({ label, isChosen: label === "Chat" }));

const card = (
  palette: typeof DARK,
  columns: number,
  rows: number,
  more: Partial<DrawnListProps> = {},
) => (
  <ListCard
    theme={palette}
    columns={columns}
    rows={rows}
    title="Which one?"
    note="1 to 2 of 9"
    foot={<ChoiceHint theme={palette} isSearched />}
    {...more}
  >
    <MarkedRow theme={palette} words="opus" more="the strongest" moreAt={8} right="now" />
    <MarkedRow theme={palette} words="haiku" more="the fastest" moreAt={8} isMarked={false} />
  </ListCard>
);

describe("a list", () => {
  it.each([
    [200, 50],
    [100, 30],
    [60, 20],
    [40, 12],
  ])(
    "%i columns, %i rows: title and number, the lines, the keys; one marked row from edge to edge",
    async (columns, rows) => {
      const [edge, at] = [surfaceEdge(columns), surfaceEdge(columns) + surfacePad(columns)];
      for (const palette of [DARK, LIGHT]) {
        const screen = await screenOf(card(palette, columns, rows), columns);
        const texts = screen.map(words).filter((line) => !/^[ ▄▀]*$/u.test(line));
        expect(texts).toHaveLength(4);
        expect(texts[0]).toMatch(/^ *Which one\? +1 to 2 of 9$/u);
        expect(texts[1]).toMatch(/^ *❯ *opus +the strongest +now$/u);
        expect(texts[2]!.indexOf("haiku")).toBe(at);
        expect(texts[3]!.trim()).toBe(
          columns === 40
            ? "Enter chooses · Esc back"
            : columns === 60
              ? "Enter chooses · Type to search · Esc back"
              : "Up and Down choose · Enter chooses · Type to search · Esc back",
        );
        expect(screen, "who counts its rows counts right").toHaveLength(
          2 + listCardRows(palette, rows),
        );
        const { plate } = theme.rolesOf(palette);
        const marked = screen.filter((row) => row.some(({ fill }) => fill === plate));
        expect(marked.map((row) => row.filter(({ fill }) => fill === plate).length)).toEqual([
          surfaceWidth(columns),
        ]);
        expect(marked[0]!.findIndex(({ fill }) => fill === plate)).toBe(edge);
        for (const { sign, colour, fill } of screen.flat())
          if (sign !== " " && fill !== undefined)
            expect(
              contrastRatio(colour ?? "#000000", fill),
              `${sign} ${colour} on ${fill}`,
            ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it("without colours it is one thin frame, closed all round, with the title inside, and the marked row is reversed", async () => {
    const screen = await screenOf(card(PLAIN, 60, 20), 60);
    expect(
      screen.flat().every(({ colour, fill }) => colour === undefined && fill === undefined),
    ).toBe(true);
    expect(words(screen[0]!)).toMatch(/^ *┌─+┐$/u);
    expect(words(screen[1]!)).toMatch(/^ *│ {2}Which one\? +1 to 2 of 9 {2}│$/u);
    expect(words(screen.at(-1)!)).toMatch(/^ *└─+┘$/u);
    expect(screen).toHaveLength(2 + listCardRows(PLAIN, 20));
    expect(screen.map((row) => row.some(({ reversed }) => reversed))).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
  });

  it("the open group is the one bold name, also without colours, where it is underlined; a very narrow window says only that one", async () => {
    const drawn = await screenOf(card(DARK, 100, 40, { tabs: TABS }), 100);
    const head = drawn.find((row) => words(row).includes("Chat"))!;
    expect(words(head)).toMatch(/^ *All {4}Chat {4}Code +1 to 2 of 9$/u);
    expect(
      head
        .filter(({ bold }) => bold)
        .map(({ sign }) => sign)
        .join("")
        .trim(),
    ).toBe("Chat");
    const plain = (await screenOf(card(PLAIN, 100, 40, { tabs: TABS }), 100))[1]!;
    expect(
      plain
        .filter(({ underlined }) => underlined)
        .map(({ sign }) => sign)
        .join(""),
    ).toBe("Chat");
    const narrow = await screenOf(card(DARK, 14, 12, { tabs: TABS, title: "All" }), 14);
    expect(words(narrow[0]!)).toBe("All: Chat");
  });

  it("the names of the groups move together before the number of the things goes", async () => {
    const tabs = ["All", "Chat", "Code", "Agents", "Settings"].map((label) => ({
      label,
      isChosen: label === "All",
    }));
    const head = async (columns: number, palette = DARK) =>
      (await screenOf(card(palette, columns, 20, { tabs, note: "1 to 10 of 179" }), columns))
        .map(words)
        .find((row) => row.includes("Chat"))!
        .replace(/[│ ]*$/u, "")
        .trimStart();
    expect(await head(100)).toMatch(
      /All {4}Chat {4}Code {4}Agents {4}Settings {2,}1 to 10 of 179$/u,
    );
    expect(await head(60)).toMatch(
      /All {2,3}Chat {2,3}Code {2,3}Agents {2,3}Settings {2,}1 to 10 of 179$/u,
    );
    expect(await head(60, PLAIN)).toMatch(/1 to 10 of 179$/u);
  });

  it("what is typed stands in the title's row, and a title that is too long is told whole", async () => {
    const typed = (await screenOf(card(DARK, 60, 20, { typed: "op" }), 60)).map(words);
    expect(typed[0]).toMatch(/^ *Which one\? {3}Search: op▏ +1 to 2 of 9$/u);
    const title =
      "This service does not have the model claude-opus-5-6 for you. Choose another one";
    for (const palette of [DARK, PLAIN]) {
      const long = (await screenOf(card(palette, 40, 20, { title }), 40))
        .map(words)
        .join(" ")
        .replace(/[│┌┐└┘─\s]+/gu, " ");
      expect(long).toContain(title);
      expect(insideMargins(40)).toBeLessThan(title.length);
    }
  });
});

describe("the keys of a list", () => {
  it("stand in one order, and a narrow window leaves out what one knows first", () => {
    const all = "Left and Right: groups · Enter chooses · Type to search · Esc back";
    expect(keysOfList(all, 200).join(" · ")).toBe(`Up and Down choose · ${all}`);
    expect(keysOfList(all, 70).join(" · ")).toBe(all);
    expect(keysOfList(all, 60).join(" · ")).toBe(
      "Left and Right: groups · Enter chooses · Esc back",
    );
    expect(keysOfList(all, 30).join(" · ")).toBe("Enter chooses · Esc back");
    expect(keysOfList("Enter chooses · Esc back", 100, true).join(" · ")).toBe(
      "Up and Down choose · Enter chooses · Type to search · Esc back",
    );
    expect(keysOfList("Esc back", 100)).toEqual(["Esc back"]);
    expect(keysOfList("Enter sends · Esc back", 100)).toEqual(["Enter sends", "Esc back"]);
  });

  it("stand there once, also where a screen names them itself", () => {
    expect(keysOfList("Up and Down choose · Enter chooses · Esc back", 100).join(" · ")).toBe(
      "Up and Down choose · Enter chooses · Esc back",
    );
    expect(keysOfList("Enter chooses · Type to search · Esc back", 100, true).join(" · ")).toBe(
      "Up and Down choose · Enter chooses · Type to search · Esc back",
    );
  });
});
