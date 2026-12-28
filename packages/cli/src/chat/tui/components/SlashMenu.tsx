import { useOverTheChat } from "../use-over-the-chat.js";
import { Box, useStdout } from "ink";
import {
  slashDiscoveryHasCommandCenter,
  slashDiscoveryRank,
  slashDiscoverySearchText,
  slashDiscoverySuggestions,
  slashDiscoveryVisibility,
} from "../slash-discovery.js";
import { slashMenuOffers, slashMenuOrder, slashMenuText } from "../slash-menu-words.js";
import { slashAsks } from "../slash-asks.js";
import { fuzzyMatch, prefixPositions, recencyOf } from "../slash-fuzzy.js";
import { SLASH_LISTED_AFTER_1_9_0, SLASH_NAMES_THAT_RAN_ANOTHER } from "../slash-newer-commands.js";
import { SLASH_ENTER_GUARDED } from "../slash-menu-enter.js";
import { foundRuns, hitsIn } from "./found-words.js";
import { MenuFrame, type MenuTab } from "./menu-frame.js";
import { listCardRows } from "./surface/ListCard.js";
import { MarkedRow } from "./surface/MarkedRow.js";
import { cellWidth, cutToCells, headOf, tailOf } from "../../cell-width.js";
import { insideMargins } from "../page.js";
import { RowsForStar } from "../start-picture.js";
import type { TuiTheme } from "../theme.js";
import type { WithTheme } from "../types.js";
import { resolveOmegaLocale } from "../../locale.js";
import { useContext, useLayoutEffect } from "react";
import { terminalQuietBefore } from "../terminal-input-guard.js";

/** A slash command as shown in the menu. */
export interface SlashMenuEntry {
  readonly name: string;
  readonly summary: string;
  /** The one plain sentence the menu says about a built-in, in place of the longer `summary`. */
  readonly menuText?: string;
  readonly source?: "builtin" | "project" | "own";
  /** The row `/omega:pr` is found by `/pr` too. */
  readonly builtinName?: string;
  readonly aliases?: readonly string[];
  readonly usage?: string;
  readonly acceptsArgs?: boolean;
  readonly category?: string;
  readonly categoryLabel?: string;
  readonly turnEffect?: string;
  readonly effectLabel?: string;
  readonly safetyLabel?: string;
  readonly examples?: readonly string[];
  readonly safeNext?: readonly string[];
  /** Alias stub — matchable when typed, never listed in the menu. */
  readonly isAlias?: boolean;
  /** Indices into `name` of the characters the query matched — highlighted in the row. */
  readonly matchPositions?: readonly number[];
  /** How the query matched this row; decides what Enter may do with it (see `slash-menu-enter.ts`). */
  readonly matchKind?: SlashMatchKind;
  /** Listed first on bare "/" because the user ran it recently. */
  readonly recent?: boolean;
  /** A value row whose list contains digits (`gpt-5`): digits are typed, so the 1-9 quick-pick is off. */
  readonly digitsOff?: boolean;
  /** At the right of the row: the value that holds at the moment says `now`. */
  readonly right?: string;
}

/**
 * How a typed query matched a command:
 * - `exact` — the name itself; `prefix` — the name starts with it; `alias` — an alias starts with it;
 * - `fuzzy` — its letters appear in order from a word start (`/mdl` → `/model`, `/cr` → `/code-review`);
 * - `semantic` — only the command's description, keywords or examples mention it (`/server` → `/mcp`): Enter runs
 *   what was typed.
 * Bare "/" rows are `browse`.
 */
export type SlashMatchKind = "exact" | "prefix" | "alias" | "fuzzy" | "semantic" | "browse";

/** Options for {@link filterSlashEntries}. */
export interface SlashFilterOptions {
  /** Recent use per command token (`slashRecency` over the composer history). Empty ⇒ the catalog order. */
  readonly recency?: ReadonlyMap<string, number>;
  /** Optional locale override for deterministic hosts and tests; otherwise the process locale is used. */
  readonly locale?: string;
}

/** Max rows shown at once; extra matches collapse into a "… N more" hint. */
export const SLASH_MENU_MAX = 8;

/** The most rows a list above the message box takes, however tall the window is. */
export const MENU_ROWS = 10;

/**
 * X01 (ROB-04) — rows a menu above the composer must leave free: the composer box (3 rows for the one-line
 * draft a menu opens on), its key-hint line, the status bar, and the one row Ink needs below every frame (a
 * frame as tall as the terminal makes Ink clear the screen AND the scrollback). Measured at 100x18: the
 * bare-`/` menu was 13 rows, and 13 + 3 + 1 + 1 = 18 wiped the user's earlier shell output.
 */
export const SLASH_MENU_RESERVED_ROWS = 6;

/**
 * Rows a menu card may take at this terminal height (`rows - {@link SLASH_MENU_RESERVED_ROWS}`), or
 * `Infinity` when the height is unknown (a test stdout without `rows`): then nothing is capped.
 */
export function slashMenuRowBudget(rows: number | undefined): number {
  return rows !== undefined && Number.isFinite(rows) && rows > 0
    ? Math.max(1, Math.floor(rows) - SLASH_MENU_RESERVED_ROWS)
    : Number.POSITIVE_INFINITY;
}

/**
 * The commands matching the current input, or `[]` when the menu should be closed. Open only while the
 * user is typing the FIRST token of a slash command (`/mo`, not `/model foo` — once there's a space the
 * command is chosen).
 *
 * - Bare "/" lists every command a person can use now: the ones they ran last, then the everyday ones, then the rest
 *   by name ({@link slashMenuOrder}).
 * - Alias stubs are never listed (typing an alias still surfaces its canonical command).
 * - A typed word searches every command. Where a NAME or another name begins with it, those are the list; else those
 *   whose letters fit, and those whose sentence has a word that starts with it. Advanced commands stand last.
 *
 * Matching, strongest first: the exact name; names that start with the query; aliases that start with it;
 * then — only when none of those match — names whose letters it hits in order from a word start (`/mdl` →
 * `/model`, `/cr` → `/code-review`), followed by commands whose description or keywords mention it. Within
 * a tier, recent use breaks ties before the catalog's own rank, so an empty history keeps today's order.
 * Every row carries the positions the query matched in its name, for highlighting.
 */
export function filterSlashEntries(
  value: string,
  entries: readonly SlashMenuEntry[],
  options: SlashFilterOptions = {},
): readonly SlashMenuEntry[] {
  if (!value.startsWith("/") || /\s/.test(value)) {
    return [];
  }
  const token = value.toLowerCase();
  if (token === "/") {
    return bareSlashEntries(entries, options.recency);
  }
  const query = token.slice(1);
  interface Scored {
    readonly entry: SlashMenuEntry;
    /** 0 exact · 1 prefix · 2 alias · 3 fuzzy · 4 semantic */
    readonly tier: number;
    readonly fuzzy: number;
    readonly recency: number;
    readonly index: number;
  }
  const scored: Scored[] = [];
  entries.forEach((entry, index) => {
    if (entry.isAlias === true) {
      return; // canonical entries match through their aliases list instead
    }
    const name = (token.startsWith("/omega") ? entry.name : entry.builtinName ?? entry.name).toLowerCase();
    const shift = entry.name.length - name.length;
    const recency = recencyOf(options.recency, entry);
    const push = (tier: number, matchKind: SlashMatchKind, matchPositions: readonly number[], fuzzy = 0): void => {
      scored.push({ entry: { ...entry, matchKind, matchPositions }, tier, fuzzy, recency, index });
    };
    if (name.startsWith(token)) {
      push(name === token ? 0 : 1, name === token ? "exact" : "prefix", prefixPositions(query.length, 1 + shift));
      return;
    }
    if ((entry.aliases ?? []).some((alias) => alias.toLowerCase().startsWith(token))) {
      push(2, "alias", []);
      return;
    }
    const byName = name.startsWith("/") ? fuzzyMatch(query, name.slice(1)) : undefined;
    if (byName !== undefined) {
      push(3, "fuzzy", byName.positions.map((position) => position + 1 + shift), byName.score);
      return;
    }
    const byAlias = (entry.aliases ?? [])
      .map((alias) => (alias.startsWith("/") ? fuzzyMatch(query, alias.slice(1).toLowerCase()) : undefined))
      .filter((match): match is NonNullable<typeof match> => match !== undefined)
      .sort((a, b) => b.score - a.score)[0];
    if (byAlias !== undefined) {
      // A match through an alias ranks a little below the same match on the name.
      push(3, "fuzzy", [], byAlias.score - 8);
      return;
    }
    if (query.length >= 3 && slashDiscoverySearchText(entry).includes(query)) {
      push(4, "semantic", []);
    }
  });
  // A name/alias match NARROWS the list to those commands (their sentences aside). Fuzzy letters and broad intent search
  // (helper metadata, keywords, examples) are only a fallback when nothing matches by name — otherwise
  // typing "/help" would re-open the whole catalog because nearly every command's guidance text mentions
  // "/help". An EXACT name match is stricter still: `/continue` must not also surface `/resume` (alias) or
  // `/handoff` ("continuation" / "someone else can continue it") — the salvage hint is a first-class verb.
  const hasExactNameMatch = scored.some((item) => item.tier === 0);
  const hasNameMatch = scored.some((item) => item.tier <= 2);
  const own = scored.some((item) => item.tier === 0 && item.entry.source === "own");
  const ranBefore = own ? undefined : SLASH_NAMES_THAT_RAN_ANOTHER.get(token);
  // Letters that fit an older command keep running it: a newer one stands behind, however well it fits.
  const age = (item: Scored): number =>
    item.tier === 0
      ? own && item.entry.source !== "own" ? 1 : 0
      : (item.tier === 4 ? 3 : 1) + (SLASH_LISTED_AFTER_1_9_0.has(item.entry.builtinName ?? item.entry.name) ? 1 : 0);
  const matches = (hasExactNameMatch
    ? scored.filter((item) => item.tier === 0 || item.entry.name === ranBefore)
    : hasNameMatch
      ? scored.filter((item) => item.tier <= 2)
      : scored)
    .sort((a, b) =>
      age(a) - age(b)
      || a.tier - b.tier
      || b.fuzzy - a.fuzzy
      || b.recency - a.recency
      || slashDiscoveryRank(a.entry) - slashDiscoveryRank(b.entry)
      || a.index - b.index)
    .map((item) => item.entry);
  const locale = options.locale ?? resolveOmegaLocale();
  const byName = new Set(matches.map((entry) => entry.name));
  // A name that fits is what was meant: with the sentences beside it the list grew with the third letter.
  const bySentence = (hasNameMatch ? [] : entries)
    .filter((entry) => entry.isAlias !== true && !byName.has(entry.name) && saysWord(slashMenuText(entry, locale), query))
    .sort((a, b) => slashDiscoveryRank(a) - slashDiscoveryRank(b))
    .map((entry): SlashMenuEntry => ({ ...entry, matchKind: "semantic", matchPositions: [] }));
  const listed = (entry: SlashMenuEntry): boolean =>
    slashDiscoveryVisibility(entry) !== "advanced" || (entry.builtinName ?? entry.name).toLowerCase() === token;
  const named = matches.filter(listed);
  const found = [...(named.length > 0 ? named : matches), ...bySentence.filter(listed)];
  return [...found, ...[...matches, ...bySentence].filter((entry) => !found.includes(entry))];
}

/** Whether a word of the sentence starts with what was typed. Fewer than three letters start too many words. */
function saysWord(sentence: string, query: string): boolean {
  return query.length >= 3 && sentence.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(query));
}

/** How many recently used commands bare "/" lists first. One that ends, deletes or starts something again is never among them. */
export const SLASH_MENU_RECENT_MAX = 3;

/**
 * What a bare "/" lists: every command a person can use now, the up to {@link SLASH_MENU_RECENT_MAX} they ran last
 * first. Every row is a browse row, so Enter fills it in until the arrows choose it.
 */
function bareSlashEntries(entries: readonly SlashMenuEntry[], recency?: ReadonlyMap<string, number>): readonly SlashMenuEntry[] {
  const canonical = entries.filter((entry) => entry.isAlias !== true);
  if (!slashDiscoveryHasCommandCenter(entries)) {
    return canonical; // a small local picker, not the real catalog
  }
  const rows = slashMenuOrder(canonical.filter(slashMenuOffers))
    .map((entry): SlashMenuEntry => ({ ...entry, matchKind: "browse", matchPositions: [] }));
  const recent = rows
    .map((entry) => ({ entry, weight: recencyOf(recency, entry) }))
    .filter((item) => item.weight > 0 && !SLASH_ENTER_GUARDED.has((item.entry.builtinName ?? item.entry.name).toLowerCase()))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, SLASH_MENU_RECENT_MAX)
    .map((item) => item.entry);
  return [...recent.map((entry) => ({ ...entry, recent: true })), ...rows.filter((entry) => !recent.includes(entry))];
}

/**
 * The selected slash command after the first whitespace, used for passive argument help. This is deliberately
 * separate from `filterSlashEntries`: command-name search should close after the space, but the chosen command
 * still needs usage/examples guidance while the user types arguments.
 */
export function activeSlashCommandHint(value: string, entries: readonly SlashMenuEntry[]): SlashMenuEntry | undefined {
  const match = /^(\/[a-z][a-z_-]*)(?:\s+.*)$/i.exec(value);
  if (match === null) {
    return undefined;
  }
  const token = match[1]!.toLowerCase();
  return withTypedHint(value.slice(token.length), entries.find((entry) => entry.name.toLowerCase() === token)
    ?? entries.find((entry) => (entry.aliases ?? []).some((alias) => alias.toLowerCase() === token)));
}

export interface SlashMenuKey {
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly return?: boolean;
  readonly tab?: boolean;
  readonly shift?: boolean; readonly meta?: boolean;
  readonly escape?: boolean;
}

export type SlashMenuAction =
  | { readonly kind: "move"; readonly index: number }
  | { readonly kind: "apply"; readonly index: number }
  | { readonly kind: "dismiss" }
  | { readonly kind: "none" };

/** Keys that come closer together than this come from one that is held down. */
const HELD_WITHIN_MS = 150;

/**
 * Pure key dispatch for the open slash menu — exported for deterministic tests. `↑/↓` move and go round at both ends, only
 * a key that is held down stops there;
 * `1`–`9` pick the n-th visible row, `Tab`/`Enter` apply the highlighted row, `Esc` dismisses. Anything
 * else is `none` so the composer falls through to normal text editing. Caller only consults this when
 * the menu is open (`count > 0`).
 */
export function slashMenuAction(
  ch: string,
  key: SlashMenuKey,
  sel: number,
  count: number,
  options: { readonly digits?: boolean; readonly isHeld?: boolean } = {},
): SlashMenuAction {
  const isHeld = options.isHeld ?? terminalQuietBefore() < HELD_WITHIN_MS;
  if (count <= 0) {
    return { kind: "none" };
  }
  if (key.escape) {
    return { kind: "dismiss" };
  }
  // Digit quick-pick (1-9 → nth row) is only unambiguous when the WHOLE list is visible. Once it scrolls
  // (count > SLASH_MENU_MAX) the visible rows no longer start at index 0, so an absolute 1-9 would pick an
  // off-screen item — fall through to ↑/↓ navigation instead. `digits: false` turns it off where a digit
  // is part of what is being typed (model ids such as `gpt-5`).
  const digit = /^\d$/.test(ch) ? Number.parseInt(ch, 10) : Number.NaN;
  if (options.digits !== false && count <= SLASH_MENU_MAX && Number.isInteger(digit) && digit >= 1 && digit <= Math.min(count, 9)) {
    return { kind: "apply", index: digit - 1 };
  }
  if ((key.return && !key.shift && !key.meta) || (key.tab && !key.shift)) { // Shift/Alt+Enter inserts newline; Shift+Tab cycles permission mode (W)
    return { kind: "apply", index: Math.min(Math.max(sel, 0), count - 1) };
  }
  if (key.upArrow) {
    return { kind: "move", index: sel === 0 && !isHeld ? count - 1 : Math.max(0, sel - 1) };
  }
  if (key.downArrow) {
    return { kind: "move", index: sel === count - 1 && !isHeld ? 0 : Math.min(count - 1, sel + 1) };
  }
  return { kind: "none" };
}

/** How many of `lines` a menu shows in `room` rows, ten at most. Its head takes one; the row of its keys is counted with the box. */
export const menuRows = (lines: number, room: number): number => Math.max(1, Math.min(MENU_ROWS, room - 1, lines));

/** How high the menu on this terminal is at most since it opened. */
interface MenuHeight {
  rows: number;
  shown: number;
}
const heights = new WeakMap<object, MenuHeight>();

/**
 * A menu keeps the height that it had since it opened, whatever its letters leave of the list: the chat above it stands still from the
 * first key to Esc. The command list, the values of a command and what is said of an unknown one follow each other and share the height.
 */
function useKeptHeight(rows: number, most: number): number {
  const { stdout } = useStdout();
  const kept = (stdout === undefined ? undefined : heights.get(stdout)) ?? { rows: 0, shown: 0 };
  const height = Math.min(most, Math.max(rows, kept.rows));
  useLayoutEffect(() => {
    if (stdout === undefined) return;
    kept.shown += 1;
    heights.set(stdout, kept);
    return () => {
      kept.shown -= 1;
      if (kept.shown === 0) heights.delete(stdout);
    };
  }, [stdout, kept]);
  useLayoutEffect(() => {
    kept.rows = height;
  });
  return height;
}

const MENU_TITLES: Readonly<Record<SlashMenuSurface, string>> = { command: "Commands", value: "Choose one", file: "Files" };

/** Which list this is: the commands, the values of one (`/effort <value>`), or the files behind `@`. */
export type SlashMenuSurface = "command" | "value" | "file";

export interface SlashMenuProps extends WithTheme {
  readonly entries: readonly SlashMenuEntry[];
  /** The marked line; -1 while Enter sends what is typed. */
  readonly selected: number;
  readonly columns?: number;
  /** Rows the list may take; from the height of the window ({@link slashMenuRowBudget}) without it. */
  readonly maxRows?: number;
  readonly surface?: SlashMenuSurface;
  /** What the list is called; the commands before anything is typed have their groups there. */
  readonly title?: string | readonly MenuTab[];
  /** The keys, said in the last row. */
  readonly hint?: string | undefined;
  /** What was typed behind `@`: its letters are marked in the paths. */
  readonly typed?: string;
}

/**
 * The visible window `[start, start+count)` that keeps the `selected` row on-screen as the list scrolls.
 * Pure + tested. Centers the selection so ↑/↓ scroll the window continuously; clamps at both ends.
 */
export function slashMenuWindow(total: number, selected: number, max: number = SLASH_MENU_MAX): { readonly start: number; readonly count: number } {
  if (total <= max) {
    return { start: 0, count: total };
  }
  const sel = Math.max(0, Math.min(selected, total - 1));
  const start = Math.max(0, Math.min(sel - Math.floor(max / 2), total - max));
  return { start, count: max };
}

/** The width of a line inside the menu: from the column where all words begin to the one where they end. */
export const slashMenuInnerWidth = (columns: number | undefined): number => Math.max(8, insideMargins(columns ?? 80));

/**
 * X30 (PAR-03) — fit a path into `max` cells and keep its last segment, the part that tells the files of one
 * folder apart: `@tests/…/test_case_12.py`, never `@tests/test_cas…` eight times over. The head keeps as
 * much of the start as fits; a name with no room for any folder keeps its end (`…case_12.py`).
 */
export function truncatePathMiddle(path: string, max: number): string {
  if (max <= 0) {
    return "";
  }
  if (cellWidth(path) <= max) {
    return path;
  }
  const cut = (path.endsWith("/") ? path.slice(0, -1) : path).lastIndexOf("/");
  const base = path.slice(cut + 1);
  if (cut < 0 || cellWidth(base) + 2 > max) {
    return `…${tailOf(path, max - 1)}`;
  }
  return `${headOf(path, max - cellWidth(base) - 2)}…/${base}`;
}

/** What stands beside a name begins with a capital letter, as a sentence does. */
const asSentence = (words: string): string => {
  const [first = ""] = words;
  return `${first.toLocaleUpperCase()}${words.slice(first.length)}`;
};

interface MenuLineProps extends WithTheme {
  readonly isMarked: boolean;
  readonly name: string;
  readonly nameWidth: number;
  readonly words: string;
  readonly width: number;
  /** The letters of the name that were typed. */
  readonly hits?: readonly number[];
  /** At the right edge. */
  readonly right?: string | undefined;
}

/** The empty cells between the names and their sentences. */
const NAME_GAP = 3;

/**
 * One line of every list above the message box: a name and what it does. It is never wrapped. A name that is longer than its column is
 * still told whole, and only its own sentence moves for it.
 */
export function MenuLine({ theme, isMarked, name, nameWidth, words, width, hits = [], right }: MenuLineProps) {
  const said = cutToCells(name, width);
  const at = Math.max(nameWidth, cellWidth(said)) + NAME_GAP;
  const room = width - at - (right === undefined ? 0 : cellWidth(right) + 2);
  return (
    <MarkedRow
      theme={theme}
      isMarked={isMarked}
      words={foundRuns(said, hits)}
      {...(words === "" || room < 4 ? {} : { more: cutToCells(asSentence(words), room), moreAt: at })}
      {...(right === undefined ? {} : { right })}
    />
  );
}

/** Below this width a sentence beside the names would be a few words: that of the marked line stands below the list. */
const SENTENCES_FROM = 50;

/** The width of the names' column: the longest name has room, and in a narrow window most of them. */
export function menuNameWidth(names: readonly string[], width: number): number {
  return Math.min(Math.max(1, ...names.map((name) => cellWidth(name))), width < SENTENCES_FROM ? width : width < 70 ? 16 : 28);
}

/** Below this width a path needs the whole line. */
const WHY_FROM = 56;

/** Whether the sentence of the marked line stands below the list instead of one beside each name. */
export const hasSentenceBelow = (width: number): boolean => width < SENTENCES_FROM;

/** That sentence, in a row that is always there. */
export const SentenceBelow = ({ theme, words }: WithTheme & { readonly words: string | undefined }) => (
  <MarkedRow theme={theme} isMarked={false} words={[{ text: words === undefined ? " " : asSentence(words), tone: "muted" }]} />
);

/** `1 to 10 of 178` while one looks through a list, `3 found` while one searches it. */
export const placeInList = (start: number, count: number, total: number, isSearch = false): string | undefined =>
  isSearch ? `${total} found` : total > count ? `${start + 1} to ${start + count} of ${total}` : undefined;

/** Empty rows of a list that has fewer lines than before. */
const Rest = ({ rows }: { readonly rows: number }) => (rows > 0 ? <Box height={rows} flexShrink={0} /> : null);

/**
 * The list that opens above the message box for `/`, for the values of a command and for `@`: ten lines at most, and the marked line is
 * always in it. What the letters leave out leaves empty rows, never a smaller list.
 */
export function SlashMenu({ theme, entries, selected, columns, maxRows, surface = "command", title = MENU_TITLES[surface], hint, typed = "" }: SlashMenuProps) {
  const { stdout } = useStdout();
  useOverTheChat(entries.length > 0);
  const width = slashMenuInnerWidth(columns);
  const high = maxRows === undefined ? stdout?.rows : maxRows + SLASH_MENU_RESERVED_ROWS;
  const budget = maxRows ?? slashMenuRowBudget(high);
  const isFile = surface === "file";
  const isBelow = !isFile && hasSentenceBelow(width);
  // What the form takes besides its head and the row of the keys, which are counted already.
  const around = listCardRows(theme, high) - 2 + (isBelow ? 1 : 0);
  const most = menuRows(MENU_ROWS - useContext(RowsForStar), budget - around);
  const height = useKeptHeight(Math.min(entries.length, most), most);
  if (entries.length === 0) {
    return null;
  }
  const { start, count } = slashMenuWindow(entries.length, selected, height);
  const shown = entries.slice(start, start + count);
  const isSearch = surface === "command" && entries[0]?.matchKind !== undefined && entries[0].matchKind !== "browse";
  // One column for the whole list, so that the sentences keep their place while it moves. A path takes the whole line and keeps its end.
  /** Why a file stands here (`picture, made 3 min ago`): beside the paths, where they keep room enough. */
  const why = Math.max(0, ...(isFile ? shown.map(({ summary }) => cellWidth(summary)) : []));
  const whyWidth = why === 0 || width < WHY_FROM ? 0 : why + NAME_GAP;
  const nameWidth = isFile
    ? Math.min(Math.max(...shown.map(({ name }) => cellWidth(name))), Math.max(8, width - whyWidth))
    : surface === "value"
      ? Math.min(Math.max(...entries.map(({ name }) => cellWidth(name))), isBelow ? width : Math.max(14, Math.floor(width * 0.6)))
      : menuNameWidth(entries.map(({ name }) => name), width);
  const marked = entries[selected];
  return (
    <MenuFrame
      theme={theme}
      columns={columns}
      rows={high}
      title={typeof title === "string" ? title : MENU_TITLES[surface]}
      {...(typeof title === "string" ? {} : { tabs: title })}
      count={placeInList(start, count, entries.length, isSearch)}
      hint={hint}
    >
      {shown.map((entry, offset) => {
        const name = isFile ? truncatePathMiddle(entry.name, nameWidth) : entry.name;
        return (
          <MenuLine
            key={entry.name}
            theme={theme}
            isMarked={start + offset === selected}
            name={name}
            nameWidth={nameWidth}
            words={isFile ? (whyWidth === 0 ? "" : entry.summary) : isBelow ? "" : slashMenuText(entry)}
            width={width}
            hits={isFile ? hitsIn(name, typed) : entry.matchPositions ?? []}
            right={entry.right}
          />
        );
      })}
      <Rest rows={height - count} />
      {isBelow ? <SentenceBelow theme={theme} words={marked === undefined ? undefined : slashMenuText(marked)} /> : null}
    </MenuFrame>
  );
}

export interface SlashCommandHintProps extends WithTheme {
  readonly entry: SlashMenuEntry;
  readonly hint?: string | undefined;
  readonly columns?: number;
}

/** How many lines a menu of two or three lines has at most: it keeps the height of the list that stood there before. */
function useHeightOf(theme: TuiTheme, lines: number): number {
  const { stdout } = useStdout();
  const most = Math.max(lines, Math.min(MENU_ROWS, slashMenuRowBudget(stdout?.rows) - 1 - listCardRows(theme, stdout?.rows) + 2));
  return useKeptHeight(lines, most);
}

/** Behind a command that takes free words: what it does, and dim what to type. */
export function SlashCommandHint({ theme, entry, columns, hint }: SlashCommandHintProps) {
  useOverTheChat(true);
  const asks = slashAsks(entry);
  const lines = asks === undefined ? 1 : 2;
  const height = useHeightOf(theme, lines);
  const words = entry.enter ?? slashMenuText(entry);
  return (
    <MenuFrame theme={theme} columns={columns} title={entry.name} hint={hint}>
      <MarkedRow theme={theme} isMarked={false} words={asSentence(words)} />
      {asks === undefined ? null : <MarkedRow theme={theme} isMarked={false} words={[{ text: asks, tone: "muted" }]} />}
      <Rest rows={height - lines} />
    </MenuFrame>
  );
}

export interface SlashNoMatchesHintProps extends WithTheme {
  readonly token: string;
  readonly suggestions?: readonly SlashMenuEntry[];
  readonly selected?: number;
  readonly hint?: string | undefined;
  readonly columns?: number;
}

/** For a command that does not exist: that it does not, and up to three that sound like it. None is marked before an arrow key. */
export function SlashNoMatchesHint({ theme, token, suggestions = [], selected = 0, columns, hint }: SlashNoMatchesHintProps) {
  useOverTheChat(true);
  const lines = 1 + suggestions.length;
  const height = useHeightOf(theme, lines);
  const width = slashMenuInnerWidth(columns);
  const nameWidth = menuNameWidth(suggestions.map(({ name }) => name), width);
  return (
    <MenuFrame theme={theme} columns={columns} title="Commands" hint={hint}>
      <MarkedRow theme={theme} isMarked={false} words={`There is no ${token}.${suggestions.length > 0 ? " Did you mean:" : ""}`} />
      {suggestions.map((entry, index) => (
        <MenuLine key={entry.name} theme={theme} isMarked={index === selected} name={entry.name} nameWidth={nameWidth} words={hasSentenceBelow(width) ? "" : slashMenuText(entry)} width={width} />
      ))}
      <Rest rows={height - lines} />
    </MenuFrame>
  );
}

export function slashMenuNoMatchSuggestions(
  token: string,
  entries: readonly SlashMenuEntry[],
): readonly SlashMenuEntry[] {
  return slashDiscoverySuggestions(token, entries.filter((entry) => entry.isAlias !== true), 3);
}

/** Merged into the `SlashMenuEntry` declared above (declared here so the lines above do not move). */
export interface SlashMenuEntry {
  /** What Enter does with the values typed so far, when that depends on them. */
  readonly enter?: string;
}

/** What stands behind `/team` decides what Enter does. A person's own /team is theirs. */
function withTypedHint(typed: string, entry: SlashMenuEntry | undefined): SlashMenuEntry | undefined {
  return entry?.name === "/team" && (entry.source ?? "builtin") === "builtin" ? teamHint(entry, typed) : entry;
}
// Imported last so the lines above do not move.
import { teamHint } from "../team-command.js";
