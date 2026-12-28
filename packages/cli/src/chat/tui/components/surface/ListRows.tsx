/**
 * The rows of every list: what state something is in or which group it belongs to, its name, what it does or how it stands, and at the
 * right edge a time or a key. All rows share their columns. Words that are too long go on below their first letter, never cut, and the mark
 * covers every row of its thing. Whoever has a list hands in {@link ListItem}s and draws nothing.
 */
import { memo, useRef, type ReactNode } from "react";
import { cellWidth } from "../../../cell-width.js";
import { FROM_COLUMNS } from "../../page.js";
import { rolesOf } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { foldWords } from "./fold.js";
import { ChosenRow, onPlate } from "./MarkedRow.js";
import { usePlace } from "./place.js";
import { endingAt, type Piece } from "./Row.js";
import { asWords, wordsWidth, type Tone, type Word, type Wording } from "./Words.js";

export interface ListItem {
  /** What one chooses: white, never blue. Only what one can type or open is blue, `{ text: "/model", tone: "omega" }`. */
  readonly name: Wording;
  /** What it does, in the second column. It goes in a window of less than 80 columns: say it in `about`, too. */
  readonly words?: Wording | undefined;
  /** How it stands now, `Opus 5.6`, `on`, `2 files`: in the second column. In a narrow window it goes only where a `state` says the most of it. */
  readonly value?: Wording | undefined;
  /** At the right edge: `now`, a time, a key. */
  readonly right?: Wording | undefined;
  /** Rows with the same one stand together, an empty row before the next group; from 100 columns on it is said at the left of the first. */
  readonly group?: string | undefined;
  /** What it is just now, at the left at every width: `Needs you`, `Running`, `Failed`, `Scheduled`. */
  readonly state?: ItemState | undefined;
  /** One quiet sentence about it, below the list while it is marked. */
  readonly about?: string | undefined;
  /** Only read: the mark goes past it, and it is quiet. */
  readonly isStill?: boolean | undefined;
}

/** The states that something in a list can say. Amber is only for what waits for the person. */
export type ItemState =
  | "Needs you"
  | "Running"
  | "Failed"
  | "Scheduled"
  | "Ended"
  | "Working"
  | "Done"
  | "Waiting"
  | "Stopped";
const STATES: Readonly<Record<ItemState, { readonly tone: Tone; readonly bold: boolean }>> = {
  "Needs you": { tone: "waits", bold: true },
  Running: { tone: "bright", bold: true },
  Failed: { tone: "bad", bold: true },
  Working: { tone: "text", bold: false },
  Done: { tone: "good", bold: false },
  Scheduled: { tone: "muted", bold: false },
  Ended: { tone: "muted", bold: false },
  Waiting: { tone: "muted", bold: false },
  Stopped: { tone: "muted", bold: false },
};

/** From these widths of the window on the groups stand at the left, and what a thing does stands behind its name. */
export const [GROUPS_FROM, WORDS_FROM] = [FROM_COLUMNS.wide, FROM_COLUMNS.secondColumn] as const;
/** The least room for the word at the left, and what stays free behind the longest one. */
const [SIDE, SIDE_APART] = [11, 3] as const;
/** Free between the columns. */
const APART = 3;
/** The name takes at most this much, and at least this much where a list says nothing else. */
const [MOST_NAME, FEWEST_NAME] = [44, 16] as const;
/** In a window without the second column a value stands here where the rows of a list have a state. */
const VALUE_NARROW = 26;

export interface ListLook {
  /** Cells for the names; the same while one searches, so that no column moves with a letter. Left out: as the longest name wants it. */
  readonly names?: number | undefined;
  /** The letters that are searched: bold wherever they stand in a name. */
  readonly find?: string | undefined;
  /** The list under Down: its names are the brightest words, and in a narrow window its values stay beside them. */
  readonly isNow?: boolean | undefined;
}

interface Columns {
  readonly side: number;
  /** From the beginning of the name. */
  readonly names: number;
  readonly room: number;
  readonly hasGroups: boolean;
  readonly hasWords: boolean;
  /** Only bold and one step brighter says it where a fill can be drawn; else the letters are underlined, too. */
  readonly isPlain: boolean;
}

function columnsOf(
  items: readonly ListItem[],
  look: ListLook,
  room: number,
  window: number,
  isPlain: boolean,
): Columns {
  const hasGroups = window >= GROUPS_FROM && items.some(({ group }) => group !== undefined);
  const hasStates = items.some(({ state }) => state !== undefined);
  const labels = items.flatMap(({ group, state }) => [
    ...(hasGroups && group !== undefined ? [cellWidth(group)] : []),
    ...(state === undefined ? [] : [cellWidth(state)]),
  ]);
  const widest = Math.max(0, ...labels);
  const side =
    hasGroups || hasStates ? Math.max(SIDE, widest + (widest > SIDE - 2 ? SIDE_APART : 2)) : 0;
  const names =
    look.names ??
    Math.max(
      FEWEST_NAME,
      Math.min(MOST_NAME, Math.max(0, ...items.map(({ name }) => wordsWidth(name))) + APART),
    );
  return {
    side,
    names,
    room,
    hasGroups,
    hasWords: window >= (look.isNow === true ? GROUPS_FROM : WORDS_FROM),
    isPlain,
  };
}

/** The letters that were typed stand out wherever they are in a name; a slash before them is no letter. */
export function foundIn(name: Wording, find: string | undefined, isPlain = false): Wording {
  const wanted = (find ?? "").trim().replace(/^\//u, "").toLowerCase();
  const text = asWords(name)
    .map((word) => word.text)
    .join("");
  const at = wanted === "" ? -1 : text.toLowerCase().indexOf(wanted);
  // Where a letter is longer in small than in large nothing is said: a mark at the wrong letters would be worse.
  if (at < 0 || text.toLowerCase().length !== text.length) return name;
  let from = 0;
  return asWords(name).flatMap((word) => {
    const [start, end] = [
      Math.max(0, at - from),
      Math.min(word.text.length, at + wanted.length - from),
    ];
    from += word.text.length;
    if (end <= start) return [word];
    return [
      { ...word, text: word.text.slice(0, start) },
      {
        ...word,
        text: word.text.slice(start, end),
        tone: "bright" as const,
        bold: true,
        ...(isPlain ? { underline: true } : {}),
      },
      { ...word, text: word.text.slice(end) },
    ].filter(({ text: part }) => part !== "");
  });
}

/** All rows of one thing as pieces at their columns. `group`: said at the left of it. */
function rowsOf(
  item: ListItem,
  group: string | undefined,
  { find, isNow = false }: ListLook,
  columns: Columns,
): readonly (readonly Piece[])[] {
  const { room, hasWords } = columns;
  const label: Piece | undefined =
    item.state !== undefined
      ? { at: 0, words: item.state, ...STATES[item.state] }
      : group !== undefined && columns.hasGroups
        ? { at: 0, words: group, tone: "muted" }
        : undefined;
  const nameAt = nameColumn(item, columns);
  const second = hasWords ? (item.value ?? item.words) : item.value;
  const isAtRight = !hasWords && second !== undefined && !isNow;
  const right = !isAtRight
    ? item.right
    : item.right === undefined
      ? second
      : [...asWords(second), "  ", ...asWords(item.right)];
  const rightAt = right === undefined ? room : endingAt(right, room);
  const secondAt = hasWords ? nameAt + columns.names : VALUE_NARROW;
  const isSecond =
    second !== undefined &&
    !isAtRight &&
    wordsWidth(second) > 0 &&
    (hasWords || item.state === undefined);
  const nameRoom = Math.max(
    4,
    (isSecond ? secondAt - 1 : right === undefined ? room : rightAt - 2) - nameAt,
  );
  const quiet = item.isStill === true;
  const names = foldWords(foundIn(item.name, find, columns.isPlain), nameRoom);
  const says = isSecond
    ? foldWords(second, Math.max(4, (right === undefined ? room : rightAt - 2) - secondAt))
    : [];
  const [name, tone]: readonly [Tone, Tone] = quiet
    ? ["muted", "muted"]
    : isNow
      ? ["bright", "text"]
      : ["text", item.value === undefined ? "text" : "bright"];
  return Array.from({ length: Math.max(names.length, says.length, 1) }, (_, at) => [
    ...(at === 0 && label !== undefined ? [label] : []),
    ...(names[at] === undefined ? [] : [{ at: nameAt, words: names[at], tone: name }]),
    ...(says[at] === undefined ? [] : [{ at: secondAt, words: says[at], tone }]),
    ...(at === 0 && right !== undefined
      ? [{ at: rightAt, words: right, tone: "muted" as const }]
      : []),
  ]);
}

/** On the marked row the name is bold and white, what stands beside it a step quieter; the word at the left keeps its colour, or is quiet. */
const marked = (
  theme: WithTheme["theme"],
  pieces: readonly Piece[],
  nameAt: number,
): readonly Piece[] =>
  pieces.map((piece): Piece => {
    const isName = piece.at === nameAt;
    const own: readonly Word[] = asWords(piece.words).map((word) => ({
      ...word,
      tone: word.tone ?? piece.tone,
      bold: word.bold ?? piece.bold,
    }));
    // A state that is bold elsewhere is bold here, too: in a reversed row nothing else is left of it.
    const isStrong = isName || piece.bold === true;
    return {
      at: piece.at,
      words: onPlate(theme, own),
      tone: isStrong ? "plateInk" : "plateInkQuiet",
      bold: isStrong ? true : undefined,
    };
  });

/** Where the name of a thing begins: in a narrow window only what has a state keeps the column at the left. */
const nameColumn = (item: ListItem, columns: Columns): number =>
  columns.hasGroups || item.state !== undefined ? columns.side : 0;

/**
 * The things of a list that are seen in `room` rows: the rows move only when the mark would leave them, and as many stand there as have
 * room. `first`: the one that stood first in the last picture. Of a long list only the heights around the mark are asked for.
 */
export function thingsInView(
  count: number,
  heightOf: (at: number) => number,
  marked: number,
  room: number,
  first: number,
): readonly [number, number] {
  if (count === 0) return [0, 0];
  const mark = Math.min(Math.max(0, marked), count - 1);
  // Each thing has a row at least.
  let from = Math.max(0, mark - room + 1, Math.min(Math.max(0, first), mark));
  let high = 0;
  for (let at = from; at <= mark; at += 1) high += heightOf(at);
  while (from < mark && high > room) high -= heightOf(from++);
  let to = mark + 1;
  while (to < count && high + heightOf(to) <= room) high += heightOf(to++);
  while (from > 0 && high + heightOf(from - 1) <= room) high += heightOf((from -= 1));
  return [from, to];
}

const isSameWording = (a: Wording, b: Wording): boolean => {
  if (a === b) return true;
  const [one, other] = [asWords(a), asWords(b)];
  return (
    one.length === other.length &&
    one.every(
      (word, at) =>
        word.text === other[at]!.text &&
        word.tone === other[at]!.tone &&
        word.bold === other[at]!.bold &&
        word.underline === other[at]!.underline,
    )
  );
};
/** A row that says the same is not drawn again when the mark moves elsewhere. */
const ListRow = memo(
  ChosenRow,
  (a, b) =>
    a.theme === b.theme &&
    a.isMarked === b.isMarked &&
    a.isFirst === b.isFirst &&
    a.pieces.length === b.pieces.length &&
    a.pieces.every(
      (piece, at) =>
        piece.at === b.pieces[at]!.at &&
        piece.tone === b.pieces[at]!.tone &&
        piece.bold === b.pieces[at]!.bold &&
        isSameWording(piece.words, b.pieces[at]!.words),
    ),
);

export interface LaidList {
  readonly rows: ReactNode;
  /** Undefined while all are seen. */
  readonly seen: readonly [from: number, to: number] | undefined;
  readonly height: number;
}

/** Lays a list out in at most `room` rows: first the empty rows between its groups go, then things that have no room. */
export function useListRows({
  theme,
  items,
  mark,
  room,
  isAiry,
  look,
}: WithTheme & {
  readonly items: readonly ListItem[];
  /** Undefined: no row is marked, because the keys are not here or nothing counts yet. */
  readonly mark: number | undefined;
  readonly room: number;
  readonly isAiry: boolean;
  readonly look: ListLook;
}): LaidList {
  const place = usePlace(undefined);
  const first = useRef(0);
  const cells = place.room;
  const columns = columnsOf(items, look, cells, place.columns, !rolesOf(theme).hasSurfaces);
  const drawn: (readonly (readonly Piece[])[])[] = [];
  const rowsAt = (at: number): readonly (readonly Piece[])[] => {
    const { group } = items[at]!;
    return (drawn[at] ??= rowsOf(
      items[at]!,
      group !== undefined && group !== items[at - 1]?.group ? group : undefined,
      look,
      columns,
    ));
  };
  // An empty row stands between two groups, and between what is only read and what one can choose.
  const isApart = (at: number): boolean =>
    at > 0 &&
    (items[at]!.group !== items[at - 1]!.group ||
      (items[at]!.group === undefined &&
        (items[at]!.isStill === true) !== (items[at - 1]!.isStill === true)));
  // More things than rows: nobody has to know how high all of them are.
  const all =
    items.length > room ? Infinity : items.reduce((sum, _, at) => sum + rowsAt(at).length, 0);
  const hasGaps =
    isAiry && all < Infinity && all + items.filter((_, at) => isApart(at)).length <= room;
  const [from, to] =
    all <= room
      ? [0, items.length]
      : thingsInView(
          items.length,
          (at) => rowsAt(at).length,
          mark ?? 0,
          Math.max(1, room),
          first.current,
        );
  first.current = from;
  const rows = items.slice(from, to).flatMap((item, index) => {
    const at = from + index;
    // The word of its group stands at the first row that one sees.
    const pieces =
      index === 0 && from > 0 && item.group !== undefined
        ? rowsOf(item, item.group, look, columns)
        : rowsAt(at);
    const isMarked = at === mark;
    return [
      ...(hasGaps && isApart(at)
        ? [<ListRow key={`gap ${at}`} theme={theme} pieces={[]} isMarked={false} />]
        : []),
      ...pieces.map((row, line) => (
        <ListRow
          key={`${at} ${line}`}
          theme={theme}
          pieces={isMarked ? marked(theme, row, nameColumn(item, columns)) : row}
          isMarked={isMarked}
          isFirst={line === 0}
        />
      )),
    ];
  });
  return { rows, seen: to - from < items.length ? [from, to] : undefined, height: rows.length };
}
