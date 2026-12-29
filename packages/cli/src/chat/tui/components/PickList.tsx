/**
 * One list to choose from: Up and Down move, Enter takes the marked line, Esc goes one step back, and typing leaves only the lines that
 * hold what was typed. Up on the first line goes to the last one and back. The mark stays on its line when others come or go.
 */
import { Box, Text, useStdout } from "ink";
import { useEffect, useRef, useState } from "react";
import { consentShortcutsArmed } from "../consent-gesture.js";
import { useLiveState } from "../live-state.js";
import { mayBeKey, useKeyPieces } from "../open-field.js";
import { parseMouseEvent } from "../mouse.js";
import { filterChunkText, usePickerInput, type PickerKeyOutcome } from "../picker-input.js";
import { mayStillBeHeld, terminalQuietBefore, wasPressedAgain } from "../terminal-input-guard.js";
import { rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import { TYPING_PAUSE_MS } from "../typing-pause.js";
import { useShownAt } from "../use-shown-at.js";
import { notYet } from "./approval-keys.js";
import { cellWidth, cutToCells, padToCells } from "../../cell-width.js";
import { ChoiceHint, markOf, moreInList } from "./choice-hint.js";
import { nothingFound as nothingFoundFor } from "./found-words.js";
import { airRows, insideFrame, ListFrame, ListNote, ListRow } from "./ListFrame.js";
import { wrapWords } from "./approval-card-text.js";
import { MarkedRow } from "./surface/MarkedRow.js";
import { modelPickerRowBudget } from "./model-picker-window.js";

/** Ctrl-W in every field and search of these screens: the last word goes, with the spaces behind it, as in the message box. */
export function deleteLastWord(text: string): string {
  let end = text.trimEnd().length;
  while (end > 0 && text.charAt(end - 1).trim() !== "") end -= 1;
  return text.slice(0, end);
}

export interface PickRow {
  readonly id: string;
  readonly words: string;
  /** Beside the words, quiet. */
  readonly more?: string;
  /** This is what holds at the moment. */
  readonly isNow?: boolean;
  /** What `more` says has to be done first. */
  readonly warns?: boolean;
  /** Typed text alone does not mark the line: it takes Down and Enter. */
  readonly byArrowOnly?: boolean;
  /** Up on the first line goes past it, to the line above. */
  readonly isPassedByUp?: boolean;
  /** The words that find the line; without them its `words` and `more`. */
  readonly found?: string;
}

/** From this many lines on, the list says that typing searches it. */
const SEARCHED_FROM = 10;
/** Room, the title, how many more there are, the row above the last lines, the hint, and the frame where there is one. */
const FIXED_ROWS = 6;
/** In a window this low the two bottom rows are one, and a list needs every line that is left. */
const LOW_ROWS = 16;
/** What a search shows at most: with the room of a high window one letter would cover the chat. */
const SEARCH_ROWS = 10;
/** Where the last lines would leave a search less room than this, they are not there while something is found. */
const LEAST_FOUND_ROWS = 5;

/** The lines that hold every word of `typed`, those that begin with it first. */
export function searchRows(rows: readonly PickRow[], typed: string): readonly PickRow[] {
  const words = typed.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return rows;
  const holding = rows.filter((row) => {
    const text = (row.found ?? `${row.words} ${row.more ?? ""}`).toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const starts = (row: PickRow): boolean => row.words.toLowerCase().startsWith(words[0]!);
  return [...holding.filter(starts), ...holding.filter((row) => !starts(row))];
}

export interface PickListProps extends WithTheme {
  readonly title: string;
  /** One quiet line below the title. */
  readonly note?: string | undefined;
  readonly rows: readonly PickRow[];
  /** Below the others, also while something is searched. */
  readonly lastRows?: readonly PickRow[];
  /** The lines for a typed text, where more than `rows` can be found. */
  readonly search?: (typed: string) => readonly PickRow[];
  readonly nothingFound?: string;
  /** The line that is marked at first; without it the first one. */
  readonly startAt?: string | undefined;
  /** Text that is searched from the start, and who keeps what is typed. */
  readonly typed?: string;
  readonly onTyped?: (text: string) => void;
  /** Rows of the terminal; without it the terminal is asked. */
  readonly terminalRows?: number | undefined;
  readonly columns?: number | undefined;
  /** The list opened by itself, so the person may be typing a message: an Enter that comes with other keys takes nothing. */
  readonly openedItself?: boolean;
  /** An Enter opened the list: while it is still held, or pressed twice, it takes nothing here. After an arrow or a letter it does. */
  readonly afterEnter?: boolean;
  /** The line that a digit takes while nothing is typed. It waits for a moment first: what follows the digit makes it text, or a key. */
  readonly digits?: (digit: number) => string | undefined;
  /** Takes a key that is pasted here, and what comes behind it. Without this the list says that it has no use for one. */
  readonly onKey?: (text: string) => void;
  /** The marked line stands in full below the list when its row has no room for it. */
  readonly showsWhole?: boolean;
  readonly onPick: (id: string, typed: string) => PickerKeyOutcome;
  readonly onBack: () => void;
}

/** At most so many rows for the marked line in full. */
const MOST_WHOLE_ROWS = 4;
/** Lines break between words, so a row holds a little less than its cells. */
export const LOST_TO_BREAKS = 8;

export function PickList({
  theme,
  title,
  note,
  rows,
  lastRows = [],
  search,
  nothingFound,
  startAt,
  terminalRows,
  columns,
  openedItself = false,
  afterEnter = false,
  showsWhole = false,
  typed: typedBefore = "",
  onTyped,
  digits,
  onKey,
  onPick,
  onBack,
}: PickListProps) {
  const { stdout } = useStdout();
  const [typed, setTyped, liveTyped] = useLiveState(typedBefore);
  const [marked, setMarked, liveMarked] = useLiveState<string | undefined>(
    typedBefore === "" ? startAt : undefined,
  );
  const [said, setSaid] = useState<string | undefined>(undefined);
  const shownAt = useShownAt();
  const moved = useRef(false);
  const firstShown = useRef(0);
  const isPieceOfKey = useKeyPieces();
  const isKeyTaken = useRef(false);
  const held = useRef<{ readonly digit: string; readonly timer: NodeJS.Timeout } | undefined>(
    undefined,
  );
  const release = (): string => {
    const digit = held.current?.digit ?? "";
    clearTimeout(held.current?.timer);
    held.current = undefined;
    return digit;
  };
  useEffect(() => () => void release(), []);

  const linesFor = (text: string): readonly PickRow[] =>
    text.trim() === "" ? rows : (search?.(text) ?? searchRows(rows, text));
  const high = terminalRows ?? stdout?.rows;
  /** The lines that the window has room for, the last ones among them. */
  const roomInAll = modelPickerRowBudget(high) + (high !== undefined && high < LOW_ROWS ? 2 : 0) - FIXED_ROWS - airRows(high) - (note === undefined ? 0 : wrapWords(note, insideFrame(columns ?? stdout?.columns ?? 80)).length);
  const lastFor = (text: string): readonly PickRow[] =>
    text.trim() !== "" && roomInAll - lastRows.length < LEAST_FOUND_ROWS && linesFor(text).length > 0 ? [] : lastRows;
  /** The marked line; -1 when typed text found nothing that it could mark. */
  const indexIn = (lines: readonly PickRow[], id: string | undefined, text: string): number => {
    const at = lines.findIndex((row) => row.id === id);
    if (at >= 0 || text.trim() === "") return Math.max(0, at);
    return lines.findIndex((row) => row.byArrowOnly !== true && !lastRows.includes(row));
  };
  const type = (text: string): void => {
    setTyped(text);
    onTyped?.(text);
    setMarked(undefined);
  };

  usePickerInput((ch, key, pasted) => {
    setSaid(undefined);
    const digit = release();
    const lines = [...linesFor(liveTyped()), ...lastFor(liveTyped())];
    const at = indexIn(lines, liveMarked(), liveTyped());
    const move = (to: number): void => {
      moved.current = true;
      setMarked(lines[Math.min(Math.max(0, to), lines.length - 1)]?.id);
    };
    const take = (): PickerKeyOutcome => {
      const row = lines[at];
      return row === undefined ? undefined : onPick(row.id, liveTyped().trim());
    };
    if (!pasted && (key.escape || (key.ctrl && ch === "c"))) {
      if (key.escape && liveTyped() !== "") {
        type("");
        return "drop";
      }
      onBack();
      return "closed";
    }
    const mouse = parseMouseEvent(ch);
    if (mouse !== undefined) {
      if (mouse.kind === "wheel-up") move(at - 1);
      else if (mouse.kind === "wheel-down") move(at + 1);
      return undefined; // where a click falls is not known here, so it takes nothing
    }
    if (key.upArrow)
      move(at <= 0 ? lines.length - 1 - Number(lines.at(-1)?.isPassedByUp === true) : at - 1);
    else if (key.downArrow) move(at === lines.length - 1 ? 0 : at + 1);
    else if (key.pageUp) move(at - 10);
    else if (key.pageDown) move(at + 10);
    else if (key.return && digit !== "") return onPick(digits!(Number(digit))!, "");
    else if (key.return) {
      const held = mayStillBeHeld();
      const isArmed = consentShortcutsArmed({
        shownMs: Date.now() - shownAt.current,
        keyHeld: held,
        again: wasPressedAgain(),
      });
      if (
        openedItself &&
        (!isArmed || (!moved.current && terminalQuietBefore() < TYPING_PAUSE_MS))
      ) {
        setSaid(notYet("Enter", 0));
        return "drop";
      }
      if (afterEnter && !isArmed && !moved.current && liveTyped() === "") {
        setSaid(notYet("Enter", Date.now() - shownAt.current));
        return "drop";
      }
      return take();
    } else if (key.backspace || key.delete) type(Array.from(liveTyped()).slice(0, -1).join(""));
    else if (key.ctrl && (ch === "u" || ch === "U")) type("");
    else if (key.ctrl && (ch === "w" || ch === "W")) type(deleteLastWord(liveTyped()));
    else if (!key.ctrl && !key.meta && !key.tab) {
      const chunk = filterChunkText(ch);
      const text = chunk === undefined ? undefined : digit + chunk;
      if (text === undefined || (text === "/" && liveTyped() === "")) return undefined; // `/` began a search in the lists of before
      if (isKeyTaken.current) {
        onKey?.(text);
        return undefined;
      }
      const numbered =
        !pasted && liveTyped() === "" && /^[1-9]$/u.test(text) ? digits?.(Number(text)) : undefined;
      if (numbered !== undefined) {
        const timer = setTimeout(() => {
          // On a busy machine the next key can still be unread when the time is over.
          setImmediate(() => {
            if (held.current?.timer !== timer) return;
            release();
            onPick(numbered, "");
          });
        }, TYPING_PAUSE_MS);
        held.current = { digit: text, timer };
        return undefined;
      }
      const next = liveTyped() + text;
      if (isPieceOfKey(mayBeKey(next), text)) {
        type("");
        if (onKey !== undefined) {
          isKeyTaken.current = true;
          onKey(next.trim());
          return undefined;
        }
        setSaid("That looks like a key, so it is not shown here. This is a list of names.");
        return "drop";
      }
      type(next.trimStart());
    }
    return undefined;
  });

  const lines = linesFor(typed);
  const last = lastFor(typed);
  const all = [...lines, ...last];
  const at = indexIn(all, marked, typed);
  const width = insideFrame(columns ?? stdout?.columns ?? 80);
  const wholeWidth = Math.max(1, width - LOST_TO_BREAKS);
  /** What its row cannot hold. */
  const cutText = (row: PickRow | undefined): string =>
    row !== undefined && cellWidth(row.words) + cellWidth(markOf(true)) > width
      ? (row.found ?? row.words)
      : "";
  const free = roomInAll - last.length;
  // As many rows whichever line is marked, so the list does not jump. In a low window the lines of the list come first.
  const wanted = !showsWhole
    ? 0
    : Math.min(
        MOST_WHOLE_ROWS,
        Math.max(0, ...rows.map((row) => Math.ceil(cellWidth(cutText(row)) / wholeWidth))),
      );
  const wholeRows = free >= 2 * (wanted + 1) ? wanted : 0;
  const budget = free - (wholeRows === 0 ? 0 : wholeRows + 1);
  const isTyped = typed.trim() !== "";
  // The list keeps its height while it is searched, so nothing below it moves with a letter.
  const height = useRef(0);
  const most = Math.max(1, isTyped ? Math.min(budget, Math.max(SEARCH_ROWS, height.current)) : budget);
  // One row more than that where all of them have room: then no row says how many there are besides.
  const count = !isTyped && lines.length === most + 1 ? lines.length : Math.min(lines.length, most);
  // While the mark is on a line behind the list, the list stays where it was: it opens with its first line.
  const start = Math.min(
    at < lines.length ? Math.max(0, at - Math.floor(count / 2)) : firstShown.current,
    Math.max(0, lines.length - count),
  );
  firstShown.current = start;
  const shown = lines.slice(start, start + count);
  const wordsWidth = Math.min(
    Math.max(0, ...shown.filter((row) => row.more !== undefined).map((row) => cellWidth(row.words))),
    Math.floor(width * 0.6),
  );
  /** The same number wherever the mark stands: the line under the list says it all the time, and not only above its end. */
  const hidden = lines.length - shown.length;
  const isSearched = typed !== "" || lines.length + lastRows.length >= SEARCHED_FROM;
  const used = Math.max(1, shown.length) + (hidden > 0 ? 1 : 0);
  height.current = Math.min(most + 1, Math.max(isTyped ? height.current : 0, used));

  const line = (row: PickRow): React.ReactNode => (
    <ListRow
      key={row.id}
      theme={theme}
      isMarked={all[at]?.id === row.id}
      isNow={row.isNow === true}
      words={row.more === undefined ? row.words : padToCells(row.words, wordsWidth)}
      more={row.more}
      typed={typed}
      {...(row.warns === true ? { moreTone: "waits" } : {})}
    />
  );

  return (
    <ListFrame
      theme={theme}
      title={title}
      typed={typed}
      {...(isTyped && lines.length > 0 ? { note: `${lines.filter((row) => row.byArrowOnly !== true).length} found` } : {})}
      columns={columns}
      rows={terminalRows}
      head={
        note === undefined ? null : <ListNote theme={theme}>{note}</ListNote>
      }
      foot={
        said === undefined ? (
          <ChoiceHint theme={theme} {...(all.length === 0 && typed !== "" ? { text: " " } : {})} isSearched={isSearched && (typed !== "" || hidden === 0)} />
        ) : <Text color={rolesOf(theme).waits}>{said}</Text>
      }
    >
      {lines.length === 0 ? (
        <Text color={rolesOf(theme).muted} wrap="truncate-end">{nothingFound === "" ? " " : nothingFound ?? nothingFoundFor(typed, width)}</Text>
      ) : (
        shown.map(line)
      )}
      {hidden > 0 ? (
        <MarkedRow
          theme={theme}
          isMarked={false}
          words={[{ text: typed === "" ? moreInList(hidden) : `${hidden} more`, tone: "dim" }]}
        />
      ) : null}
      <Box height={Math.max(0, height.current - used)} flexShrink={0} />
      {lines.length > 0 && last.length > 0 && airRows(high) > 0 ? <Text> </Text> : null}
      {last.map(line)}
      {wholeRows === 0 ? null : (
        <Box marginTop={1} height={wholeRows} overflow="hidden">
          <Text color={rolesOf(theme).muted}>{cutToCells(cutText(all[at]), wholeWidth * wholeRows)}</Text>
        </Box>
      )}
    </ListFrame>
  );
}
