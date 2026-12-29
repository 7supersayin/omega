/** Reads a drawn part back cell by cell from a real terminal screen: which sign, which colour, on which fill. */
import { Terminal, type IBufferCell } from "@xterm/headless";
import { contrastRatio, fixedColourHex } from "../readable-palette.js";

export interface Cell {
  readonly sign: string;
  readonly colour: string | undefined;
  readonly fill: string | undefined;
  readonly bold: boolean;
}
export type Screen = readonly (readonly Cell[])[];

const colourOf = (cell: IBufferCell, which: "Fg" | "Bg"): string | undefined => {
  const value = cell[`get${which}Color`]();
  if (cell[`is${which}RGB`]()) return `#${value.toString(16).padStart(6, "0")}`;
  return cell[`is${which}Palette`]() && value >= 16 ? fixedColourHex(value) : undefined;
};

/** What `text` shows in a window of so many columns. */
export async function cellsOf(text: string, columns: number): Promise<Screen> {
  const rows = text.split("\n").length;
  const terminal = new Terminal({
    cols: columns,
    rows: Math.max(rows, 2),
    allowProposedApi: true,
    convertEol: true,
  });
  await new Promise<void>((resolve) => terminal.write(text, resolve));
  const { active } = terminal.buffer;
  if (active.length > Math.max(rows, 2)) throw new Error("a row is longer than the window");
  const screen = Array.from({ length: rows }, (_row, y) =>
    Array.from({ length: columns }, (_cell, x): Cell => {
      const cell = active.getLine(y)!.getCell(x)!;
      return {
        sign: cell.getChars() || " ",
        colour: colourOf(cell, "Fg"),
        fill: colourOf(cell, "Bg"),
        bold: cell.isBold() !== 0,
      };
    }),
  );
  terminal.dispose();
  return screen;
}

/** The half rows above and below a surface hold no words. */
export const isEdge = (row: readonly Cell[] | undefined): boolean =>
  /^\s*(?:▄+|▀+)\s*$/u.test((row ?? []).map(({ sign }) => sign).join(""));

export const wordsIn = (row: readonly Cell[] | undefined): string =>
  isEdge(row)
    ? ""
    : (row ?? [])
        .map(({ sign }) => sign)
        .join("")
        .trimEnd();

/** The fill of a row from edge to edge; undefined where a hole is in it. */
export function fillIn(
  row: readonly Cell[] | undefined,
): { readonly from: number; readonly to: number; readonly fill: string } | undefined {
  const at = (row ?? []).flatMap(({ fill }, column) => (fill === undefined ? [] : [column]));
  const [from, to] = [at[0], at[at.length - 1]];
  if (from === undefined || to === undefined || at.length !== to - from + 1) return undefined;
  const fills = new Set(row!.slice(from, to + 1).map(({ fill }) => fill));
  return fills.size === 1 ? { from, to: to + 1, fill: row![from]!.fill! } : undefined;
}

/** The letters that have less than 4.5 to 1 on what lies below them; on the page that is `page`. */
export const faintIn = (screen: Screen, page: string): readonly string[] =>
  screen
    .flat()
    .flatMap(({ sign, colour, fill }) =>
      sign === " " ||
      sign === "▄" ||
      sign === "▀" ||
      colour === undefined ||
      contrastRatio(colour, fill ?? page) >= 4.5
        ? []
        : [`${sign} ${colour} on ${fill ?? page}`],
    );
