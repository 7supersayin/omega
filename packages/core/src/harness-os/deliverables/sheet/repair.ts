/**
 * @module harness-os/deliverables/sheet/repair
 *
 * `repairSheetFormulas` — the validation + repair pass that guarantees a generated {@link SheetTab} NEVER renders
 * an Excel-style error token (`#VALUE!`, `#DIV/0!`, `#NUM!`, `#CYCLE!`). The model is fluent but not bound to this
 * engine's grammar, so it emits formulas the pure evaluator cannot compute:
 *   - absolute refs (`=$B$2`, `=SUM($B$2:$B$13)`), European arg separators (`=ROUND(A2;2)`) and a space or a line break
 *     before the "=": written the plain way,
 *   - a bare range used where a scalar is expected (`=B2:B13` in a total cell) — a `#VALUE!` the model meant as a SUM,
 *   - a formula that divides by an empty cell, reads itself, or names a column the grid does not have.
 *
 * Strategy (deterministic + pure — the same tab always repairs to the same tab): a bare range is wrapped in `SUM(...)`
 * (stays live); every other broken formula becomes an empty cell — never an error token, and never a number that nobody
 * computed. A formula that needs such a cell becomes empty too, also at the end of a long chain; a plain sum over it
 * stays. The tab's `note` names the cells, the reasons and the sums.
 *
 * Formulas that DO compute are never touched. Neither is a formula that only a spreadsheet program can compute
 * (`=SUMIF(...)`, another tab's cell): it stays in the file for that program, without a value.
 */

import { columnLetter, evaluateSheet, parseA1, parseFormula, sanitizeFormula } from "./formula.js";
import type { CellValue, SheetTab } from "./types.js";

export { sanitizeFormula } from "./formula.js";

type Tokens = NonNullable<ReturnType<typeof parseFormula>>;
type CellRange = Extract<Tokens[number], { readonly kind: "ref" }>["range"];

/** A formula that is EXACTLY a range of cells ("B2:B13") — a scalar-context `#VALUE!` the model meant as a SUM. */
const BARE_RANGE = /^([A-Z]+\d+):(?!\1$)[A-Z]+\d+$/;
/** So many cells are named in the note. */
const MAX_NAMED = 12;
/** So often the tab is computed again because a sum lost a cell. After that a sum over an empty cell becomes empty too. */
const MAX_ROUNDS = 10;
const NO_SUCH_COLUMN = "it points outside the sheet";
/** What an error token means, for a person. */
const REASONS: Readonly<Record<string, string>> = {
  "#DIV/0!": "it divides by zero",
  "#CYCLE!": "it needs its own result",
  "#NUM!": "its result is too large",
  "#VALUE!": "it needs one number and gets several"
};

/**
 * Return a copy of `tab` whose every formula is guaranteed to evaluate without an error token. Pure: no
 * randomness, no wall-clock — a given tab always yields the same repaired tab (preserves content-addressing).
 */
export function repairSheetFormulas(tab: SheetTab): SheetTab {
  const width = tab.columns.length;
  const grid: CellValue[][] = tab.rows.map((row) => {
    const cells = row.slice(0, width) as CellValue[];
    while (cells.length < width) cells.push(null);
    return cells;
  });
  const overrides = new Map<string, string>();
  const emptied = new Map<number, string>(); // the cell, as row * width + column → why it is empty
  const waiting: number[] = []; // the emptied cells whose readers have not been looked at
  const nameOf = (key: number): string => `${columnLetter(key % width)}${Math.floor(key / width) + 2}`;
  const clear = (key: number, why: string): void => {
    overrides.delete(nameOf(key));
    grid[Math.floor(key / width)]![key % width] = null;
    emptied.set(key, why);
    waiting.push(key);
  };

  for (const [name, value] of Object.entries(tab.formulas ?? {})) {
    const at = parseA1(name);
    const key = at !== undefined && at.row < grid.length && at.col < width ? at.row * width + at.col : undefined;
    const formula = repairFormula(value, width);
    if (formula !== null) overrides.set(key !== undefined ? nameOf(key) : name.toUpperCase(), formula);
    else if (key !== undefined) clear(key, NO_SUCH_COLUMN);
  }
  for (const [r, row] of grid.entries()) {
    for (const [c, cell] of row.entries()) {
      if (typeof cell !== "string" || !cell.trimStart().startsWith("=") || parseFormula(cell) === undefined) continue;
      const key = r * width + c;
      const formula = repairFormula(cell, width);
      if (formula === null && !overrides.has(nameOf(key))) clear(key, NO_SUCH_COLUMN);
      else row[c] = formula;
    }
  }

  // Each formula is computed after the ones it reads, and those that are broken are empty by then. A sum that lost a
  // cell can break the formula around it, so it is computed again until nothing is broken. In the end no formula reads an
  // empty cell of the last round, so nothing new can break.
  let readersOf: ((key: number) => Iterable<number>) | undefined;
  for (let round = 1; ; round += 1) {
    const evaluated = evaluateSheet({ name: tab.name, columns: tab.columns, rows: grid, formulas: Object.fromEntries(overrides) }, true);
    for (const [r, row] of evaluated.rows.entries()) {
      for (const [c, cell] of row.entries()) {
        if (cell.error !== undefined) clear(r * width + c, REASONS[cell.error] ?? "it cannot be calculated");
      }
    }
    if (waiting.length === 0) break;
    if (readersOf === undefined || round === MAX_ROUNDS) readersOf = findReaders(liveFormulas(grid, overrides, nameOf), width, round === MAX_ROUNDS);
    // The list grows while it is read.
    for (const key of waiting) {
      for (const reader of readersOf(key)) if (!emptied.has(reader)) clear(reader, `it needs ${nameOf(key)}`);
    }
    waiting.length = 0;
  }

  const formulas = Object.fromEntries(overrides);
  const note = [tab.note, emptyCellsNote(liveFormulas(grid, overrides, nameOf), emptied, grid.length, width, nameOf)]
    .filter((part) => part !== undefined)
    .join(" ");
  return {
    name: tab.name,
    columns: tab.columns,
    rows: grid.map((row) => row.slice()),
    ...(Object.keys(formulas).length > 0 ? { formulas } : {}),
    ...(note !== "" ? { note } : {})
  };
}

/** The formula written the plain way, a bare range as its sum; null when it reads only columns that the grid does not have. */
function repairFormula(source: string, width: number): string | null {
  const plain = sanitizeFormula(source);
  const tokens = parseFormula(plain);
  if (tokens === undefined) return plain;
  if (tokens.some((token) => token.kind === "ref" && token.sheet === undefined && token.range.fromCol >= width)) return null;
  const [only] = tokens;
  return tokens.length === 1 && only!.kind === "ref" && only!.sheet === undefined && BARE_RANGE.test(only!.text) ? `=SUM(${only!.text})` : plain;
}

/** The formulas of the grid, row by row; an override wins over the cell under it. */
function* liveFormulas(
  grid: readonly (readonly CellValue[])[],
  overrides: ReadonlyMap<string, string>,
  nameOf: (key: number) => string
): Generator<readonly [number, Tokens]> {
  for (const [r, row] of grid.entries()) {
    for (const [c, cell] of row.entries()) {
      const key = r * row.length + c;
      const source = (overrides.size > 0 ? overrides.get(nameOf(key)) : undefined) ?? cell;
      const tokens = typeof source === "string" && source.startsWith("=") ? parseFormula(source) : undefined;
      if (tokens !== undefined) yield [key, tokens];
    }
  }
}

/** The cells of this tab that a formula reads: those it needs, and those in a plain sum, which may have a gap. */
function rangesOf(tokens: Tokens): { readonly needed: readonly CellRange[]; readonly summed: readonly CellRange[] } {
  const needed: CellRange[] = [];
  const summed: CellRange[] = [];
  let sumEnds = -1;
  for (const [at, token] of tokens.entries()) {
    if (token.kind === "func" && token.name === "SUM") {
      const next = tokens.findIndex((one, i) => i > at && (one.kind === "func" || one.text === "(" || one.text === ")"));
      if (tokens[next]?.text === ")") sumEnds = next;
    }
    if (token.kind === "ref" && token.sheet === undefined) (at < sumEnds ? summed : needed).push(token.range);
  }
  return { needed, summed };
}

/** Finds the formulas that need a cell, or also sum it up. Those of one range are given once, for its first cell that is asked for. */
function findReaders(formulas: Iterable<readonly [number, Tokens]>, width: number, alsoSums: boolean): (key: number) => Iterable<number> {
  const ofCell = new Map<number, number[]>();
  const ofRange = new Map<string, { readonly range: CellRange; readonly readers: number[] }>();
  for (const [key, tokens] of formulas) {
    const { needed, summed } = rangesOf(tokens);
    for (const range of alsoSums ? [...needed, ...summed] : needed) {
      const { fromCol, toCol, fromRow, toRow } = range;
      if (fromCol === toCol && fromRow === toRow) {
        const cell = (fromRow - 2) * width + fromCol;
        const readers = ofCell.get(cell);
        if (readers === undefined) ofCell.set(cell, [key]);
        else readers.push(key);
      } else {
        const name = `${fromCol}:${toCol}:${fromRow}:${toRow}`;
        const known = ofRange.get(name);
        if (known === undefined) ofRange.set(name, { range, readers: [key] });
        else known.readers.push(key);
      }
    }
  }
  return function* (key) {
    yield* ofCell.get(key) ?? [];
    const col = key % width;
    const row = Math.floor(key / width) + 2;
    for (const [name, { range, readers }] of ofRange) {
      if (col < range.fromCol || col > range.toCol || row < range.fromRow || row > range.toRow) continue;
      ofRange.delete(name);
      yield* readers;
    }
  };
}

/** One line for the person: which cells are empty and why, and which sums leave them out. */
function emptyCellsNote(
  formulas: Iterable<readonly [number, Tokens]>,
  emptied: ReadonlyMap<number, string>,
  height: number,
  width: number,
  nameOf: (key: number) => string
): string | undefined {
  if (emptied.size === 0) return undefined;
  // How many cells of each column are emptied above a row, so that a long sum is not read cell by cell.
  const above = Array.from({ length: width }, (_, c) => {
    const counts = new Uint32Array(height + 1);
    for (let r = 0; r < height; r += 1) counts[r + 1] = counts[r]! + (emptied.has(r * width + c) ? 1 : 0);
    return counts;
  });
  const hasGap = ({ fromCol, toCol, fromRow, toRow }: CellRange): boolean =>
    above.slice(fromCol, toCol + 1).some((counts) => counts[Math.min(Math.max(toRow - 1, 0), height)]! > counts[Math.min(Math.max(fromRow - 2, 0), height)]!);
  const sums: string[] = [];
  for (const [key, tokens] of formulas) if (rangesOf(tokens).summed.some(hasGap)) sums.push(nameOf(key));
  const named = (cells: readonly string[]): string =>
    cells.length > MAX_NAMED ? `${cells.slice(0, MAX_NAMED).join(", ")} and ${cells.length - MAX_NAMED} more` : cells.join(", ");
  const empty = named([...emptied].sort(([a], [b]) => a - b).map(([key, why]) => `${nameOf(key)} (${why})`));
  return `Empty because the formula could not be calculated: ${empty}.${sums.length > 0 ? ` Sums without these cells: ${named(sums)}.` : ""}`;
}
