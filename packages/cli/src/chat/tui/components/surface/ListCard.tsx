/**
 * The one form of every list: in its first row the name or the groups and, at the right, how many there are; the things; one quiet sentence
 * about the marked one; the keys. It is as high as its rows and never higher than `room`: then the head says which of them one sees. Hand in
 * `items` and draw nothing. (`children` and `foot` are for lists that still draw their own rows.) {@link NowCard} is the list under Down.
 */
import { Text } from "ink";
import type { ReactNode } from "react";
import { insideMargins, isLowWindow, pageColumns } from "../../page.js";
import { rolesOf, type TuiTheme } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { InListKeys } from "../choice-hint.js";
import { FRAME_ROWS } from "./CardFrame.js";
import { foldWords } from "./fold.js";
import { HintRow } from "./HintRow.js";
import { foldKeys, isAboutMoving, keysInOneRow, keysOf } from "./keys.js";
import { useListRows, WORDS_FROM, type ListItem, type ListLook } from "./ListRows.js";
import { usePlace } from "./place.js";
import { HEAD_FILL, HEAD_ROWS, RaisedRow } from "./RaisedRow.js";
import { Row } from "./Row.js";
import { Surface } from "./Surface.js";
import { TabRow, type Tab } from "./TabRow.js";
import { asWords, wordsWidth, type Tone, type Wording } from "./Words.js";
import { foldLine } from "./YouBlock.js";

/**
 * The rows of a list that draws its own lines, besides these: its head, the row of the keys, the frame where no surface can be drawn, and in
 * a window that is high enough the air around both.
 */
export const listCardRows = (theme: TuiTheme, rows: number | undefined): number =>
  rolesOf(theme).hasSurfaces
    ? HEAD_ROWS + 1 + (isLowWindow(rows) ? 0 : 4)
    : FRAME_ROWS + HEAD_ROWS + 1 + (isLowWindow(rows) ? 0 : 2);

interface ListHead extends WithTheme {
  /** Of the window. */
  readonly columns?: number | undefined;
  /** Of the window: a low one has no empty rows inside. */
  readonly rows?: number | undefined;
  readonly title: string;
  readonly tone?: Tone | undefined;
  /** The groups of the list, in place of the title; the first one is all of it. Left and Right change them. */
  readonly tabs?: readonly Tab[] | undefined;
  /** At the right of the head: `3 of 178` while one searches. `1 to 10 of 178` comes by itself where not all `items` are seen. */
  readonly note?: Wording | undefined;
}

export interface DrawnListProps extends ListHead {
  readonly items?: undefined;
  /** What is typed to search the list, behind the title. */
  readonly typed?: string | undefined;
  /** Below the title: what must be known before one chooses. */
  readonly head?: ReactNode;
  readonly children?: ReactNode;
  /** The last row: the keys, or why the last one did nothing. */
  readonly foot?: ReactNode;
}

export interface ItemListProps extends ListHead, ListLook {
  readonly items: readonly ListItem[];
  /** The place of the marked one; undefined while the keys are not here, or nothing is found. */
  readonly marked: number | undefined;
  /** The rows that the whole card may take (`roomForCard`). It takes only what it needs. */
  readonly room?: number | undefined;
  /** What must be known before one chooses, one sentence each; also `Nothing found for “zebra”.` */
  readonly says?: readonly Wording[] | undefined;
  /** In place of the `about` of the marked one. */
  readonly about?: string | undefined;
  /** {@link keysOf}. */
  readonly keys?: readonly string[] | undefined;
  /** Before the keys, once: `Saved.` */
  readonly done?: string | undefined;
}

export type ListCardProps = DrawnListProps | ItemListProps;

export function ListCard(props: ListCardProps) {
  return props.items === undefined ? <DrawnList {...props} /> : <ItemList {...props} />;
}

function HeadOfList({
  theme,
  columns,
  title,
  tone = "bright",
  typed,
  tabs,
  note,
}: ListHead & { readonly typed?: string | undefined }) {
  const place = usePlace(columns);
  const room = insideMargins(place.columns);
  const said: Wording =
    typed === undefined || typed === ""
      ? title
      : [title, { text: `   Search: ${typed}▏`, tone: "text", bold: false }];
  if (tabs !== undefined)
    return <TabRow theme={theme} columns={columns} title={title} tabs={tabs} note={note} />;
  // A name that is too long for its row is told whole, in several.
  if (wordsWidth(said) > room)
    return foldLine(
      asWords(said)
        .map(({ text }) => text)
        .join(""),
      room,
    ).map((line, at) => (
      <Row
        key={at}
        theme={theme}
        columns={columns}
        fill={HEAD_FILL}
        pieces={[{ at: 0, words: line, tone, bold: true }]}
      />
    ));
  return (
    <RaisedRow
      theme={theme}
      columns={columns}
      title={said}
      tone={tone}
      {...(note === undefined ? {} : { note })}
    />
  );
}

function DrawnList({ rows, head, children, foot, ...named }: DrawnListProps) {
  const isLow = isLowWindow(rows);
  const gap = isLow ? null : <Text> </Text>;
  return (
    <Surface
      theme={named.theme}
      columns={named.columns}
      isTight={isLow}
      hasKeys
      head={
        <>
          <HeadOfList {...named} />
          {head}
        </>
      }
    >
      {children}
      {foot === undefined ? null : gap}
      <InListKeys.Provider value>{foot}</InListKeys.Provider>
    </Surface>
  );
}

/** The rows of an {@link ItemListProps} card without its things: its edges, its head, what it says, the sentence below and the keys. */
function ItemList({ theme, columns, rows, room = Infinity, says = [], ...list }: ItemListProps) {
  const { hasSurfaces } = rolesOf(theme);
  const isLow = isLowWindow(rows);
  return (
    <Surface theme={theme} columns={columns} isTight={isLow} hasEdges hasKeys hasGap={false}>
      <InsideList
        theme={theme}
        columns={columns}
        isLow={isLow}
        room={room - (hasSurfaces ? 2 : FRAME_ROWS)}
        says={says}
        {...list}
      />
    </Surface>
  );
}

function InsideList({
  theme,
  columns,
  isLow,
  room,
  title,
  tone,
  tabs,
  note,
  items,
  marked,
  says = [],
  about,
  keys = keysOf(),
  done,
  names,
  find,
  isNow = false,
}: Omit<ItemListProps, "rows"> & { readonly isLow: boolean; readonly room: number }) {
  const place = usePlace(columns);
  const cells = place.room;
  const said = says.flatMap((words) => foldWords(words, pageColumns(cells)));
  const one = about ?? (marked === undefined ? undefined : items[marked]?.about);
  const below = one === undefined || one === "" ? [] : foldWords(one, pageColumns(cells));
  // Who has just changed something knows how one moves.
  const [firstKey = "", ...otherKeys] =
    done === undefined ? keys : keys.filter((key) => !isAboutMoving(key));
  const whole = [done === undefined ? firstKey : `${done} ${firstKey}`.trim(), ...otherKeys];
  const inOne = keysInOneRow(
    whole.filter((key) => key !== ""),
    cells,
  );
  const hint = foldKeys(inOne, cells);
  /** The empty rows below the head, below what it says, above the sentence and above the keys. */
  const gaps = (isAiry: boolean): readonly [number, number, number, number] =>
    !isAiry
      ? [0, 0, 0, 0]
      : [
          1,
          said.length > 0 && items.length > 0 ? 1 : 0,
          below.length > 0 ? 1 : 0,
          below.length > 0 && isNow ? 0 : 1,
        ];
  const around = (isAiry: boolean): number =>
    HEAD_ROWS +
    said.length +
    below.length +
    hint.length +
    gaps(isAiry).reduce((sum, gap) => sum + gap, 0);
  const isAiry = !isLow && around(true) + Math.min(items.length, 3) <= room;
  const [afterHead, afterSaid, beforeAbout, beforeKeys] = gaps(isAiry);
  const laid = useListRows({
    theme,
    items,
    mark: marked,
    room: Math.max(1, room - around(isAiry)),
    isAiry,
    look: { names, find, isNow },
  });
  // In a narrow window how many there are is worth more than the names of the other groups; Left and Right still change them.
  const hasTabs = tabs !== undefined && place.columns >= WORDS_FROM;
  const open = tabs?.findIndex(({ isChosen }) => isChosen) ?? 0;
  const named = hasTabs || open < 1 ? title : `${title}: ${tabs![open]!.label}`;
  const seen =
    laid.seen === undefined
      ? undefined
      : `${laid.seen[0] + 1} to ${laid.seen[1]} of ${items.length}`;
  const empty = (count: number) => (count === 0 ? null : <Text> </Text>);
  return (
    <>
      <HeadOfList
        theme={theme}
        columns={columns}
        title={named}
        tone={tone}
        tabs={hasTabs ? tabs : undefined}
        note={note ?? seen}
      />
      {empty(afterHead)}
      {said.map((words, at) => (
        <Row key={at} theme={theme} pieces={[{ at: 0, words, tone: "text" }]} />
      ))}
      {empty(afterSaid)}
      {laid.rows}
      {empty(beforeAbout)}
      {below.map((words, at) => (
        <Row key={at} theme={theme} pieces={[{ at: 0, words, tone: "dim" }]} />
      ))}
      {empty(beforeKeys)}
      <HintRow theme={theme} hints={inOne} />
    </>
  );
}

/** The title of the one list under Down. */
export const NOW_TITLE = "What you can do now";

/**
 * The one list under Down. Its things come in a fixed order: what belongs to the words in the box, what the newest row promised, what asks,
 * what runs, the last job, this chat. A thing that leads into nothing is not there.
 */
export function NowCard({
  isWorking = false,
  title = NOW_TITLE,
  ...list
}: Omit<ItemListProps, "title" | "keys" | "tabs" | "isNow" | "find"> & {
  /** Omega works: the first Esc closes the list, the next one stops. */
  readonly isWorking?: boolean;
  readonly title?: string;
}) {
  return <ListCard {...list} title={title} isNow keys={keysOf({ isWorking })} />;
}
