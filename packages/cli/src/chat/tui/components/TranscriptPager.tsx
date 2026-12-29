import { Box, Text } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import { frameSigns } from "../../cell-width.js";
import type { WithTheme } from "../types.js";
import { useLiveState } from "../live-state.js";
import { parseMouseEvent, WHEEL_LINE_STEP } from "../mouse.js";
import { filterChunkText, usePickerInput } from "../picker-input.js";
import { Found, nothingFound } from "./found-words.js";
import { FIND_LABEL } from "./FindBar.js";
import { insideMargins, surfacePad } from "../page.js";
import { rolesOf } from "../theme.js";
import { Surface } from "./surface/Surface.js";
import {
  centerOn,
  clampTop,
  firstMatchAtOrAfter,
  isDiffHunk,
  pagerFooterHint,
  pagerHeaderLine,
  pagerLineCellWidth,
  pagerLineSlice,
  pagerLines,
  pagerPositionLine,
  searchMatches,
  sideBySideRows,
  splitPagerRows,
  stepMatch,
  wrapPagerLines,
  type PagerLine,
  type PagerRow,
  type SideBySideRow,
  type TranscriptEntry,
  type TranscriptSource,
} from "../transcript-source.js";

export interface TranscriptPagerProps extends WithTheme {
  /** Entries built from the durable session record + live-only cards (transcript-source.ts). */
  readonly source: TranscriptSource;
  /** Raw mode (`/raw` or `r` here): exact unstyled source instead of tone-classified lines. */
  readonly raw: boolean;
  /** Viewport height in body lines. */
  readonly rows: number;
  /** Terminal width: wrapped rows are part of the scroll model, and a wide terminal starts in the split view. */
  readonly columns?: number;
  /** Open at the last line, where the person was reading, and not at the first one. */
  readonly startsAtEnd?: boolean;
  /** Open at the newest place of these words. */
  readonly word?: string | undefined;
  readonly onClose: () => void;
  readonly onToggleRaw: () => void;
  /** It was opened to find words (Ctrl+F): the search is open, and Esc leads back to the chat. Gives what was typed on the way. */
  readonly finds?: (() => string) | undefined;
  /** Edit the user entry containing the current line, forking before rewinding it. */
  readonly onEdit?: (entry: TranscriptEntry) => void;
  /** Copy an answer as a quote. Gives what to say about it: the chat behind the reader cannot be seen. */
  readonly onCopyQuote?: (entry: TranscriptEntry) => string;
}

/**
 * W2-03 — the Ctrl-T transcript pager (fullscreen-grammar overlay, same mount as the session
 * picker). A thin shell: entries/lines/search/scroll math live in `transcript-source.ts`; this
 * component holds only the view state (top, wrap mode, horizontal offset, search draft, current match) and
 * the key handling — `j/k/↑/↓` line-scroll, `g/G` ends, PgUp/PgDn/space/b pages, `/` search,
 * `n/N` next/prev match, `r` raw toggle, `w` wrap toggle, `←/→` horizontal scroll, `s` split view and `[`/`]` hunks (diffs), `e` edit,
 * Tab/Shift-Tab next/previous answer, `c` copies it as a quote, `q`/Esc/Ctrl-T close.
 * Tool cards render their FULL output here (retro-expand).
 */
export function TranscriptPager({
  theme,
  source,
  raw,
  rows,
  columns = 80,
  startsAtEnd = false,
  word = "",
  onClose,
  onToggleRaw,
  onEdit,
  onCopyQuote,
  finds,
}: TranscriptPagerProps) {
  /** The first row that is shown; undefined: the last page. */
  const [topState, setTop, liveTop] = useLiveState<number | undefined>(startsAtEnd ? undefined : 0);
  /** The entry that Tab or a search chose. As an answer it counts while it is on the screen. */
  const [, setPicked, picked] = useLiveState<number | undefined>(undefined);
  /** What the last `c` did, until the next key. */
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [wrapMode, setWrapMode] = useState(true);
  const [horizontalOffset, setHorizontalOffset] = useState(0);
  /** undefined = not typing a search; a string = the `/…` draft being typed. */
  const [searchDraft, setSearchDraft, liveSearchDraft] = useLiveState<string | undefined>(finds === undefined ? undefined : "");
  const [query, setQuery] = useState(word);
  const [matchIdx, setMatchIdx, liveMatchIdx] = useLiveState<number | undefined>(undefined);
  /** The search was begun with Ctrl+F: Enter goes further up, as with the message box at the bottom. */
  const isFind = useRef(finds !== undefined);
  /** The last way that led nowhere: there is no further place up, or down. */
  const [endOfPlaces, setEndOfPlaces] = useState<"up" | "down" | undefined>(undefined);
  useEffect(() => {
    const typed = finds?.() ?? "";
    if (typed !== "") look(typed);
  }, []);
  const [sideBySide, setSideBySide] = useState(columns >= 100);

  const page = Math.max(1, Math.floor(columns));
  // In the narrowest window the words of a surface begin at its edge; the frame that stands for one keeps its two sides.
  const sides = surfacePad(page) === 0 && !rolesOf(theme).hasSurfaces ? 2 : 0;
  const contentWidth = Math.max(1, insideMargins(page) - sides);
  const lines = useMemo(() => pagerLines(source.entries, raw), [source, raw]);
  const splitRows = useMemo(() => splitPagerRows(lines, contentWidth, raw), [contentWidth, lines, raw]);
  const splitAvailable = splitRows.length > 0;
  const split = sideBySide && splitAvailable;
  // Every row shown is one terminal row: a split cell is cut to its width, any other long line wraps
  // (or scrolls sideways when wrapping is off, which the split view does not have).
  const wrapping = split || wrapMode;
  const displayLines: readonly PagerRow[] = useMemo(
    () => (split ? splitRows : wrapMode ? wrapPagerLines(lines, contentWidth, raw) : lines),
    [contentWidth, lines, raw, split, splitRows, wrapMode],
  );
  const rowCount = displayLines.length;
  const maxLineWidth = useMemo(
    () =>
      wrapping
        ? 0
        : displayLines.reduce(
            (maximum, line) => Math.max(maximum, pagerLineCellWidth(line.text)),
            0,
          ),
    [displayLines, wrapping],
  );
  const horizontalMax = Math.max(0, maxLineWidth - contentWidth);
  const horizontalStep = Math.max(1, contentWidth - 4);
  const visibleHorizontalOffset = Math.min(horizontalOffset, horizontalMax);
  // Search runs over the logical lines, so a match that a hard wrap cuts in two is still found; each
  // match then maps to the first display row of its line for scrolling and the highlight.
  const displaySource = useMemo(
    () => displayLines.map((line, row) => line.sourceIndex ?? row),
    [displayLines],
  );
  const firstDisplayRow = useMemo(() => {
    const rowsByLine: number[] = [];
    displaySource.forEach((source, row) => {
      rowsByLine[source] ??= row;
    });
    return rowsByLine;
  }, [displaySource]);
  const searchLines = useMemo(() => (split ? sideBySideRows(lines) : lines), [lines, split]);
  const displayMatches = (found: readonly number[]): readonly number[] =>
    found.map((line) => firstDisplayRow[line] ?? 0);
  const logicalMatches = useMemo(() => searchMatches(searchLines, query), [searchLines, query]);
  const matches = useMemo(() => displayMatches(logicalMatches), [logicalMatches, firstDisplayRow]);
  // The line of the search takes a row of the page, so that the frame stays as high as it was.
  const viewport = Math.max(3, rows - (searchDraft !== undefined || query !== "" ? 1 : 0));
  const top = clampTop(topState ?? rowCount, rowCount, viewport);
  const setTopState = (to: number | ((top: number) => number)): void =>
    setTop((now) =>
      typeof to === "number" ? to : to(clampTop(now ?? rowCount, rowCount, viewport)),
    );
  /** The answers in order, each with its first and last row. */
  const answers = useMemo(() => {
    const found = new Map<number, { readonly entry: TranscriptEntry; readonly first: number; last: number }>();
    if (onCopyQuote === undefined) return [];
    displayLines.forEach(({ entryN }, row) => {
      if (entryN === undefined) return;
      const known = found.get(entryN);
      if (known !== undefined) {
        known.last = row;
        return;
      }
      const entry = source.entries[entryN - 1];
      if (entry?.role === "assistant" && entry.rawText.trim().length > 0) found.set(entryN, { entry, first: row, last: row });
    });
    return [...found.values()];
  }, [displayLines, source, onCopyQuote === undefined]);
  /** The answer that `c` copies: the chosen one, else the last one on the screen. Never one that is not on it. */
  const answerAt = (from: number) => {
    const onScreen = answers.filter(({ first, last }) => first < from + viewport && last >= from);
    return onScreen.find(({ entry }) => entry.n === picked()) ?? onScreen.at(-1);
  };
  const answer = answerAt(top);
  const topNow = (): number => clampTop(liveTop() ?? rowCount, rowCount, viewport);
  const stepAnswer = (direction: 1 | -1): void => {
    const from = topNow();
    const current = answerAt(from);
    // With no answer on the screen, the ones above it come before the next one.
    const above = answers.filter(({ first }) => first < from).length;
    const at = current !== undefined ? answers.indexOf(current) + direction : direction > 0 ? above : above - 1;
    // Past either end it begins again at the other one, as `n` does.
    const next = answers[at] ?? (direction > 0 ? answers[0] : answers.at(-1));
    if (next === undefined) return;
    setPicked(next.entry.n);
    if (next.first < from || next.first >= from + viewport) setTopState(centerOn(next.first, rowCount, viewport));
  };
  const currentMatchSource =
    matchIdx !== undefined && matchIdx < logicalMatches.length
      ? logicalMatches[matchIdx]
      : undefined;

  const jumpToMatch = (idx: number | undefined): void => {
    setMatchIdx(idx);
    if (idx !== undefined && matches[idx] !== undefined) {
      setPicked(displayLines[matches[idx]!]?.entryN);
      setTopState(centerOn(matches[idx]!, rowCount, viewport));
    }
  };
  /** Where the search began: words that are typed on are looked for from there, not from the last place. */
  const lookedFrom = useRef<number | undefined>(undefined);
  /** What is typed is looked for at once. */
  const look = (words: string): void => {
    const from = (lookedFrom.current ??= top);
    setSearchDraft(words);
    setQuery(words);
    setEndOfPlaces(undefined);
    const found = displayMatches(searchMatches(searchLines, words));
    // From the last page nothing may follow: then the nearest match above it, not the oldest one.
    const isBelow = found.some((row) => row >= from);
    // Ctrl+F looks further up from where one reads, so the newest place on the screen comes first.
    const seen = isFind.current ? found.filter((row) => row < from + viewport).length - 1 : -1;
    const idx =
      seen >= 0 ? seen : isBelow || found.length === 0 ? firstMatchAtOrAfter(found, from) : found.length - 1;
    setMatchIdx(idx);
    if (idx !== undefined && found[idx] !== undefined) {
      setPicked(displayLines[found[idx]!]?.entryN);
      setTopState(centerOn(found[idx]!, rowCount, viewport));
    }
  };
  const goOn = (direction: "up" | "down"): void => {
    const count = searchMatches(searchLines, liveSearchDraft() ?? "").length;
    const to = (liveMatchIdx() ?? 0) + (direction === "up" ? -1 : 1);
    if (count === 0) return;
    setEndOfPlaces(to < 0 || to >= count ? direction : undefined);
    if (to >= 0 && to < count) jumpToMatch(to);
  };

  const isAtWord = useRef(word === "");
  useEffect(() => {
    if (isAtWord.current || matches.length === 0) return;
    isAtWord.current = true;
    jumpToMatch(matches.length - 1);
  }, [matches]);

  const jumpToHunk = (direction: 1 | -1): void => {
    if (!splitAvailable) return;
    // The first display row of each hunk header, also when the header itself wraps.
    const hunks = displayMatches(
      searchLines.flatMap((line, index) => (isDiffHunk(line.text) ? [index] : [])),
    );
    if (hunks.length === 0) return;
    const next =
      direction > 0
        ? (hunks.find((index) => index >= top + viewport) ?? hunks[0]!)
        : ([...hunks].reverse().find((index) => index < top) ?? hunks[hunks.length - 1]!);
    setTopState(clampTop(next, rowCount, viewport));
  };

  usePickerInput((ch, key, pasted) => {
    const searchDraft = liveSearchDraft();
    setNotice(undefined);
    if (pasted) {
      if (searchDraft === undefined) return "for-message";
      const text = filterChunkText(ch);
      if (text !== undefined) look(searchDraft + text);
      return;
    }
    // Ctrl-C closes the pager from anywhere, the / search included (Ink: `c` + ctrl).
    if (key.ctrl && ch === "c") {
      onClose();
      return;
    }
    // W4-03 — wheel scrolls the line window a few lines at a time. Handled FIRST (even mid-search) so
    // the raw SGR sequence can never fall through into the search-draft buffer as typed text; clicks
    // have no meaningful target in a scrolling pager, so they are consumed (never leaked) but ignored.
    const mouse = parseMouseEvent(ch);
    if (mouse !== undefined) {
      if (mouse.kind === "wheel-up") {
        setTopState((t) => clampTop(t - WHEEL_LINE_STEP, rowCount, viewport));
      } else if (mouse.kind === "wheel-down") {
        setTopState((t) => clampTop(t + WHEEL_LINE_STEP, rowCount, viewport));
      }
      return;
    }
    if (searchDraft !== undefined) {
      if (key.escape && finds !== undefined) {
        onClose();
        return "closed";
      }
      if (key.escape || (key.return && !isFind.current)) {
        setSearchDraft(undefined);
        lookedFrom.current = undefined;
        return;
      }
      if (key.return || key.upArrow || (key.ctrl && ch === "f")) goOn("up");
      else if (key.downArrow) goOn("down");
      else if (key.pageUp || key.pageDown)
        setTopState((t) => clampTop(t + (key.pageUp ? -1 : 1) * Math.max(1, viewport - 1), rowCount, viewport));
      else if (key.backspace || key.delete) look([...searchDraft].slice(0, -1).join(""));
      else if (key.ctrl && ch === "u") look("");
      else if (ch !== undefined && ch.length > 0 && !key.ctrl && !key.meta && ch >= " ") look(searchDraft + ch);
      return;
    }
    if (key.ctrl && ch === "f") {
      isFind.current = true;
      setSearchDraft("");
      return;
    }
    if (key.escape || ch === "q" || (key.ctrl && ch === "t")) {
      onClose();
      return;
    }
    if (ch === "/") {
      isFind.current = false;
      setSearchDraft("");
      return;
    }
    if (ch === "r") {
      onToggleRaw();
      return;
    }
    if (ch === "w" && !split) {
      setWrapMode((enabled) => !enabled);
      setHorizontalOffset(0);
      return;
    }
    if (!wrapping && key.leftArrow) {
      setHorizontalOffset((offset) => Math.max(0, offset - horizontalStep));
      return;
    }
    if (!wrapping && key.rightArrow) {
      setHorizontalOffset((offset) => Math.min(horizontalMax, offset + horizontalStep));
      return;
    }
    if (ch === "s" && splitAvailable) {
      setSideBySide((current) => !current);
      return;
    }
    if (ch === "]" && splitAvailable) {
      jumpToHunk(1);
      return;
    }
    if (ch === "[" && splitAvailable) {
      jumpToHunk(-1);
      return;
    }
    if (ch === "g") {
      setTopState(0);
      return;
    }
    if (ch === "G") {
      setTopState(clampTop(rowCount, rowCount, viewport));
      return;
    }
    if (ch === "j" || key.downArrow) {
      setTopState((t) => clampTop(t + 1, rowCount, viewport));
      return;
    }
    if (ch === "k" || key.upArrow) {
      setTopState((t) => clampTop(t - 1, rowCount, viewport));
      return;
    }
    if (key.pageDown || ch === " " || ch === "f") {
      setTopState((t) => clampTop(t + Math.max(1, viewport - 1), rowCount, viewport));
      return;
    }
    if (key.pageUp || ch === "b") {
      setTopState((t) => clampTop(t - Math.max(1, viewport - 1), rowCount, viewport));
      return;
    }
    if (ch === "e" && onEdit !== undefined) {
      const entryN = displayLines[top]?.entryN; // `top` counts display rows, not logical lines
      const entry = entryN === undefined ? undefined : source.entries[entryN - 1];
      if (entry?.role === "user" && entry.turn !== undefined) {
        onEdit(entry);
      }
      return;
    }
    if (key.tab) {
      stepAnswer(key.shift ? -1 : 1);
      return;
    }
    if (ch === "c" && !key.ctrl && !key.meta && onCopyQuote !== undefined) {
      const chosen = answerAt(topNow());
      setNotice(
        chosen !== undefined
          ? onCopyQuote(chosen.entry)
          : answers.length > 0
            ? "No answer on this screen to quote. Tab goes to the next one."
            : "There is no answer to quote yet.",
      );
      return;
    }
    if ((ch === "n" || ch === "N") && matches.length > 0) {
      jumpToMatch(stepMatch(matches, matchIdx, ch === "n" ? 1 : -1));
    }
  });

  const position = pagerPositionLine(top, viewport, rowCount);
  const { plate, plateInk, text, bright, dim, muted } = rolesOf(theme);
  const currentMark = plate === undefined ? { inverse: true } : { backgroundColor: plate, color: plateInk };
  const findLabel = contentWidth < 50 ? "Find: " : FIND_LABEL;
  const placeOfMatch = matches.length === 0 || matchIdx === undefined ? "" : ` · ${matchIdx + 1} of ${matches.length}`;
  const visible = displayLines.slice(top, top + viewport);
  const lineColor = (line: Pick<PagerLine, "kind">): { color: string; bold?: boolean } => {
    if (raw) {
      return { color: text };
    }
    switch (line.kind) {
      case "header":
      case "heading":
        return { color: bright, bold: true };
      case "code":
      case "quote":
        return { color: muted };
      default:
        return { color: text };
    }
  };

  return (
    <Surface theme={theme} columns={page} hasKeys>
      <Text
        bold
        wrap="truncate-end"
        color={bright}
      >{`${pagerHeaderLine(source, raw, contentWidth - (split ? 8 : 0))}${split ? " · SPLIT" : ""}`}</Text>
      {searchDraft !== undefined ? (
        <Text wrap="truncate-start">
          <Text color={muted}>{findLabel}</Text>
          <Text color={bright}>{`${searchDraft}▏`}</Text>
          <Text color={muted}>{placeOfMatch}</Text>
        </Text>
      ) : query.length > 0 ? (
        <Text color={muted} wrap="truncate-end">
          {matches.length === 0 ? `Nothing found for "${query}".` : `${findLabel}${query}${placeOfMatch} · n and N go on`}
        </Text>
      ) : null}
      <Box flexDirection="column" marginTop={1}>
        {source.entries.length === 0 ? (
          <Text color={muted}>{"nothing here yet — say something first."}</Text>
        ) : (
          visible.map((line, i) => {
            const tone =
              raw && line.kind === "header" ? { color: bright, bold: true } : lineColor(line);
            const isCurrentMatch =
              currentMatchSource !== undefined && displaySource[top + i] === currentMatchSource;
            if (line.left !== undefined || line.right !== undefined) {
              const cellWidth = Math.max(1, Math.floor((contentWidth - 3) / 2));
              const colorFor = (
                change: SideBySideRow["leftChange"] | SideBySideRow["rightChange"],
              ): string =>
                change === "removed"
                  ? theme.danger
                  : change === "added"
                    ? theme.success
                    : muted;
              return (
                <Box key={`${top + i}`} flexDirection="row">
                  <Box width={cellWidth} overflow="hidden">
                    <Text
                      color={colorFor(line.leftChange)}
                      {...(isCurrentMatch ? currentMark : {})}
                      wrap="truncate-end"
                    >
                      <Found theme={theme} text={line.left?.length ? line.left : " "} typed={query} />
                    </Text>
                  </Box>
                  <Text color={dim}> {frameSigns("│")} </Text>
                  <Box width={cellWidth} overflow="hidden">
                    <Text
                      color={colorFor(line.rightChange)}
                      {...(isCurrentMatch ? currentMark : {})}
                      wrap="truncate-end"
                    >
                      <Found theme={theme} text={line.right?.length ? line.right : " "} typed={query} />
                    </Text>
                  </Box>
                </Box>
              );
            }
            // The sign takes the place of the first dash of the header, so the row is as wide as it was.
            const words =
              top + i === answer?.first && line.text.startsWith("──") ? `▸${line.text.slice(1)}` : line.text;
            return (
              <Text
                key={`${top + i}`}
                color={tone.color}
                bold={tone.bold === true}
                {...(isCurrentMatch ? currentMark : {})}
                wrap={wrapping ? "wrap" : "truncate-end"}
              >
                <Found
                  theme={theme}
                  typed={query}
                  text={
                    words.length === 0
                      ? " "
                      : wrapping
                        ? words
                        : pagerLineSlice(words, visibleHorizontalOffset, contentWidth)
                  }
                />
              </Text>
            );
          })
        )}
      </Box>
      <Box marginTop={1}>
        <Text
          color={dim}
          wrap="truncate-end"
        >{notice !== undefined ? notice : searchDraft !== undefined ? `${findHint(searchDraft, matches.length, endOfPlaces, contentWidth)} · ${position}` : `${position} · ${pagerFooterHint(wrapMode, splitAvailable ? (split ? "split" : "inline") : undefined, contentWidth - pagerLineCellWidth(position) - 3, answers.length === 0 ? undefined : (answer?.entry.n ?? 0))}`}</Text>
      </Box>
    </Surface>
  );
}

/** The keys while words are looked for, as in the search with the message box at the bottom (FindBar.tsx). */
function findHint(typed: string, places: number, end: "up" | "down" | undefined, columns: number): string {
  if (typed === "") return "Type what you look for · Esc back";
  if (places === 0) return `${nothingFound(typed, columns - 11, true)} · Esc back`;
  if (places === 1) return "The only place · Esc back";
  if (end === "up") return "Nothing further up · Down: further down · Esc back";
  if (end === "down") return "Nothing further down · Up: further up · Esc back";
  return "Up: further up · Down: further down · Esc back";
}
