import { Box, useStdout } from "ink";
import type { WithTheme } from "../types.js";
import type { TuiSlashCommandInfo } from "../slash.js";
import { searchCommands } from "../command-search.js";
import { slashDiscoveryHasCommandCenter } from "../slash-discovery.js";
import { slashMenuOffers, slashMenuOrder, slashMenuText } from "../slash-menu-words.js";
import { useLiveState } from "../live-state.js";
import { filterChunkText, usePickerInput } from "../picker-input.js";
import { CHOICE_HINT } from "./choice-hint.js";
import { hitsIn, nothingFound } from "./found-words.js";
import { MenuFrame } from "./menu-frame.js";
import { hasSentenceBelow, MenuLine, menuNameWidth, placeInList, SentenceBelow, slashMenuInnerWidth, slashMenuWindow } from "./SlashMenu.js";
import { MarkedRow } from "./surface/MarkedRow.js";

/** The most lines of the list, however tall the window is. */
const PALETTE_MAX_RESULTS = 10;
/** What stands around the list: a row above, the search, a row, then a row, the hint, the two rows at the bottom and one that Ink keeps free. */
const PALETTE_OTHER_ROWS = 8;

/** How many lines of the list fit into a window of this height. */
export function paletteRowsIn(rows: number | undefined): number {
  return rows === undefined || !Number.isFinite(rows) || rows <= 0 ? PALETTE_MAX_RESULTS : Math.max(1, Math.min(PALETTE_MAX_RESULTS, rows - PALETTE_OTHER_ROWS));
}

export interface CommandPaletteProps extends WithTheme {
  readonly commands: readonly TuiSlashCommandInfo[];
  readonly onSelect: (command: TuiSlashCommandInfo) => void;
  readonly onCancel: () => void;
  /** Terminal width — caps the overlay so it doesn't stretch to a full-width empty band (S7). */
  readonly columns?: number;
  /** Terminal height — caps the overlay ({@link commandPaletteLayout}); defaults to the live stdout rows. */
  readonly rows?: number;
}

/** Every command in one list that is searched by typing: Ctrl-P by default (rebindable via /keymap, see keymap.ts). */
export function CommandPalette({ theme, commands, onSelect, onCancel, columns, rows }: CommandPaletteProps) {
  const { stdout } = useStdout();
  // The key handler works from the live copies: Enter can come before the screen shows what was typed.
  const [query, setQuery, liveQuery] = useLiveState("");
  const [sel, setSel, liveSel] = useLiveState(0);
  const { results, clamped } = paletteRows(commands, query, sel);
  const width = slashMenuInnerWidth(columns);
  const isBelow = hasSentenceBelow(width);
  const most = Math.max(1, Math.min(paletteRowsIn(rows ?? stdout?.rows) - (isBelow ? 1 : 0), commands.length));
  const { start, count } = slashMenuWindow(results.length, clamped, most);

  usePickerInput((input, key, pasted) => {
    const { results, clamped } = paletteRows(commands, liveQuery(), liveSel());
    const search = (next: string): void => {
      setQuery(next);
      setSel(0);
    };
    if (pasted) {
      search(liveQuery() + (filterChunkText(input) ?? ""));
      return;
    }
    // Ctrl-C closes like Esc (Ink reports it as `c` + ctrl; exitOnCtrlC is off app-wide).
    if (key.escape && liveQuery() !== "") { search(""); return; } // as in every list: Esc ends the search first
    if (key.escape || (key.ctrl && input === "c")) { onCancel(); return "closed"; }
    if (key.ctrl && input === "u") { search(""); return; }
    if (key.return) {
      const selected = results[clamped];
      if (selected === undefined) return;
      onSelect(stripCommandPaletteScore(selected));
      return "closed";
    }
    if (key.upArrow) { setSel(Math.max(0, clamped - 1)); return; }
    if (key.downArrow) { setSel(Math.min(Math.max(0, results.length - 1), clamped + 1)); return; }
    if (key.backspace || key.delete) { search(liveQuery().slice(0, -1)); return; }
    const text = !key.ctrl && !key.meta && !key.tab ? filterChunkText(input) : undefined;
    if (text !== undefined) search(liveQuery() + text);
  }, { breaksAreText: () => true }); // lines pasted without paste markers are a search, never a command to run

  const nameWidth = menuNameWidth(results.map(({ name }) => name), width);
  return (
    <Box flexDirection="column" marginTop={1}>
      <MenuFrame
        theme={theme}
        columns={columns}
        rows={rows}
        title="Commands"
        typed={query}
        count={placeInList(start, count, results.length, query !== "")}
        hint={results.length === 0 ? " " : CHOICE_HINT}
        isSearched
      >
        {results.length === 0 ? <MarkedRow theme={theme} isMarked={false} words={nothingFound(query, width)} /> : null}
        {results.slice(start, start + count).map((command, offset) => (
          <MenuLine key={command.name} theme={theme} isMarked={start + offset === clamped} name={command.name} nameWidth={nameWidth} words={isBelow ? "" : slashMenuText(command)} width={width} hits={hitsIn(command.name, query)} />
        ))}
        {/* The list keeps its height while it is searched. */}
        <Box height={Math.max(0, most - Math.max(1, count))} flexShrink={0} />
        {isBelow ? <SentenceBelow theme={theme} words={results[clamped] === undefined ? undefined : slashMenuText(results[clamped])} /> : null}
      </MenuFrame>
    </Box>
  );
}

/** Every command that a search finds, best first; before anything is typed the list that a bare "/" shows, in its order. */
function paletteRows(commands: readonly TuiSlashCommandInfo[], query: string, sel: number) {
  const found = searchCommands(query, commands, commands.length);
  const results = query.trim().length === 0 && slashDiscoveryHasCommandCenter(commands) ? slashMenuOrder(found.filter(slashMenuOffers)) : found;
  return { results, clamped: Math.min(sel, Math.max(0, results.length - 1)) };
}

function stripCommandPaletteScore(
  command: TuiSlashCommandInfo & { readonly score?: number },
): TuiSlashCommandInfo {
  const copy: Record<string, unknown> = { ...command };
  delete copy.score;
  return copy as unknown as TuiSlashCommandInfo;
}
