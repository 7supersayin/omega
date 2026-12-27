/**
 * The rows that stand while one scrolls through the chat: at its top the person's own message to which the text below it belongs, below that
 * Omega's name at the first words that one sees, and above the message box how much stands further down. At the right of the chat a thin
 * bar shows where in the whole chat that is. Their words and their look are in this file and nowhere else. They are painted into the finished picture (use-fullscreen-transcript.ts): for a scrolled row nothing is laid
 * out or drawn again.
 */
import { stripVTControlCharacters } from "node:util";
import { bidiVisualText } from "./bidi.js";
import { cellWidth, cutToCells } from "../cell-width.js";
import { sanitizeExternalTerminalText } from "../terminal-text-sanitizer.js";
import {
  FROM_COLUMNS,
  FROM_ROWS,
  insideMargins,
  marginOf,
  namesHang,
  surfaceEdge,
  surfacePad,
  surfaceWidth,
} from "./page.js";
import { rolesOf, tuiColourDepth, type TuiTheme } from "./theme.js";
import { rowsLeftOutBelow, seenRow } from "./above-card.js";

/** The key that goes to the own message, as its row names it. */
export const OWN_MESSAGE_KEY = "Shift+Up";
/** Fewer rows of the chat are needed for the text itself. */
export const OWN_MESSAGE_FROM_ROWS = 5;
/** From so many rows on, an empty one may keep the second row apart from the chat. */
export const APART_FROM_ROWS = 8;
/** So long the message that one went to is lighter than the others. */
export const LANDING_MS = 250;
/** In so many steps it becomes the ordinary one again. */
export const LANDING_STEPS = 3;

/** From this height of the window on an empty row stands below the own message. */
export const AIR_BELOW_OWN_FROM = FROM_ROWS.medium;

/** From this width on the hints are whole sentences; below the second one the row at the top has none. */
const [WIDE_FROM, HINT_FROM] = [FROM_COLUMNS.barAndSentences, FROM_COLUMNS.twoRows] as const;
/** So much of the message is worth more than the longer hint. */
const WORDS_FROM = 24;

/** Free between a name in the margin and the surfaces, as in components/surface/InMargin.tsx. */
const BEFORE_SURFACE = 2;

const RESET = "\u001B[0m";
const BOLD = "\u001B[1m";
const FAINT = "\u001B[2m";

/** The colours that a palette of sixteen has for words (readable-palette.ts). */
const NAMED: Readonly<Record<string, number>> = {
  red: 31,
  green: 32,
  yellow: 33,
  blue: 34,
  magenta: 35,
  cyan: 36,
  redBright: 91,
  magentaBright: 95,
};

/** The code that writes in this colour, or on it. Undefined where the terminal has no such colour. */
export function inColour(colour: string | undefined, isGround: boolean): string | undefined {
  const depth = tuiColourDepth();
  const code = isGround ? 48 : 38;
  if (colour === undefined || colour === "") return undefined;
  if (depth === "ansi16" && !isGround && NAMED[colour] !== undefined)
    return `\u001B[${NAMED[colour]}m`;
  if (depth === "truecolor" && /^#[0-9a-f]{6}$/iu.test(colour))
    return `\u001B[${code};2;${[1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16)).join(";")}m`;
  // The palette is made for this terminal already (readable-palette.ts): what has no such name here cannot be drawn.
  const fixed = /^ansi256\((\d+)\)$/u.exec(colour)?.[1];
  return fixed === undefined || depth === "ansi16" ? undefined : `\u001B[${code};5;${fixed}m`;
}

/** Without such a colour under them the bold words are what tells a row from the text below it. */
const hasBand = (ground: string | undefined): boolean => inColour(ground, true) !== undefined;

interface Part {
  readonly text: string;
  readonly colour: string;
  readonly isBold?: boolean;
}

const widthOf = (parts: readonly Part[]): number =>
  parts.reduce((sum, { text }) => sum + cellWidth(text), 0);

/**
 * One row exactly as wide as the window: a band from edge to edge of the page, with some words at its left and some at its right, and a name
 * beside it in the margin. Without such a colour bold words are enough: reversed is only the row that Enter takes.
 */
function band(
  columns: number,
  ground: string | undefined,
  left: readonly Part[],
  right: readonly Part[],
  name: Part | undefined = undefined,
): string {
  const on = inColour(ground, true) ?? "";
  const write = ({ text, colour, isBold = false }: Part, fill: string): string =>
    `${RESET}${fill}${isBold ? BOLD : ""}${inColour(colour, false) ?? ""}${text}`;
  const blank = (cells: number): Part => ({ text: " ".repeat(Math.max(0, cells)), colour: "" });
  const edge = surfaceEdge(columns);
  const pad = blank(surfacePad(columns));
  const margin =
    name === undefined
      ? [blank(edge)]
      : [blank(edge - BEFORE_SURFACE - cellWidth(name.text)), name, blank(BEFORE_SURFACE)];
  const between = blank(insideMargins(columns) - widthOf(left) - widthOf(right));
  return [
    ...margin.map((part) => write(part, "")),
    ...[pad, ...left, between, ...right, pad].map((part) => write(part, on)),
    write(blank(columns - edge - surfaceWidth(columns)), ""),
  ].join("");
}

/**
 * The last of these painted rows of the chat that stay empty above the second one: always one, and with it a surface that only begins there
 * with its title. So the person's next block never stands there without its words.
 */
export const rowsLeftOut = (above: readonly string[]): number =>
  rowsLeftOutBelow(above.map(seenRow));
/** So many of the last rows of the chat are looked at for it. */
export const ROWS_LOOKED_AT = 5;

const KEYS = /(\bclick\b|Shift\+Up|Ctrl\+F|\bEsc\b|\bEnd\b)/u;
/** The keys in a hint stand out from its other words. */
const hintOf = (hint: string, bright: string, quiet: string): readonly Part[] =>
  hint
    .split(KEYS)
    .filter((text) => text !== "")
    .map((text) => ({ text, colour: KEYS.test(text) ? bright : quiet }));

export interface OwnMessageRow {
  readonly text: string;
  readonly columns: number;
  readonly theme: TuiTheme;
  /** The mouse is reported, so a click goes there too. */
  readonly hasMouse: boolean;
  /** False while a list, a question or the search of words has the keys: then the row says nothing of a way there. */
  readonly hasKeys?: boolean;
}

/**
 * `You  why is the checkout so slow?`, and at the right, all of it quiet, how to go there. In a wide window the name stands in the margin; in
 * a narrow one the hint gives way to the words, and they end with "\u2026" where the message goes on.
 */
export function drawOwnMessage({
  text,
  columns,
  theme,
  hasMouse,
  hasKeys = true,
}: OwnMessageRow): string {
  const { youLanding, you, bright, dim } = rolesOf(theme);
  const name = { text: "You", colour: you, isBold: true };
  const isBeside = namesHang(columns) && hasBand(youLanding);
  const before = isBeside ? [] : [name, { text: "  ", colour: "" }];
  // This row is not drawn by Ink, which leaves such signs out of the chat: no escape sequence, and nothing that turns the direction round.
  const lines = sanitizeExternalTerminalText(text)
    .split("\n")
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => line !== "");
  const first = lines[0] ?? "";
  const key = `${hasMouse ? "click or " : ""}${OWN_MESSAGE_KEY}`;
  const further = `  and ${lines.length - 1} more line${lines.length === 2 ? "" : "s"}`;
  const goesOn = lines.length > 1 ? " \u2026" : "";
  const forms: readonly (readonly [more: string, hint: string, words: string])[] = [
    ...(columns < WIDE_FROM
      ? []
      : ([
          [lines.length > 1 ? further : "", `${key}: go to it`, first],
          ["", `${key}: go to it`, first + goesOn],
        ] as const)),
    ...(columns < HINT_FROM
      ? []
      : ([
          ["", key, first + goesOn],
          ["", hasMouse ? "click" : "", first + goesOn],
        ] as const)),
    ["", "", first + goesOn],
  ];
  const shown = hasKeys
    ? forms
    : ([
        [lines.length > 1 && columns >= WIDE_FROM ? further : "", "", first],
        ["", "", first + goesOn],
      ] as const);
  const room = ([more, hint]: (typeof forms)[number]): number =>
    insideMargins(columns) -
    widthOf(before) -
    cellWidth(more) -
    (hint === "" ? 0 : cellWidth(hint) + 2);
  const form =
    shown.find((one) => room(one) >= Math.min(WORDS_FROM, cellWidth(one[2]))) ?? shown.at(-1)!;
  const [more, hint, words] = form;
  return band(
    columns,
    youLanding,
    [
      ...before,
      {
        text: bidiVisualText(cutToCells(words, Math.max(1, room(form)))),
        colour: bright,
        isBold: !hasBand(youLanding),
      },
      { text: more, colour: dim },
    ],
    [{ text: hint, colour: dim }],
    isBeside ? name : undefined,
  );
}

const STAR = "\u25c6";
/** `\u25c6 Omega` once the turn is finished; while it runs the star is beside the live row and nowhere else. */
const nameOf = (isDone: boolean): string => (isDone ? `${STAR} Omega` : "Omega");
const nameWidth = (isDone: boolean): number => cellWidth(nameOf(isDone));

/** Whether a painted row says already whose words these are: a name in the margin, or the name alone in its row. */
export function isNamed(row: string, columns: number): boolean {
  const plain = stripVTControlCharacters(row);
  return namesHang(columns)
    ? plain.slice(0, surfaceEdge(columns)).trim() !== ""
    : /^\S? ?Omega$/u.test(plain.trim());
}

/** The first words that one sees of what Omega said, with its name beside them in the margin. The row is as it was painted, only its empty margin is written anew. */
export function withOmegasName(
  row: string,
  columns: number,
  theme: TuiTheme,
  isDone: boolean,
): string {
  const edge = surfaceEdge(columns);
  const codes: string[] = [];
  let [at, cells] = [0, 0];
  while (cells < edge && at < row.length) {
    const code = /^\u001b\[[\d;:]*m/u.exec(row.slice(at))?.[0];
    if (code !== undefined) codes.push(code);
    else if (row[at] !== " ")
      return row; // something else stands there
    else cells += 1;
    at += code?.length ?? 1;
  }
  const colour = inColour(rolesOf(theme).accent, false) ?? "";
  return `${RESET}${" ".repeat(Math.max(0, edge - BEFORE_SURFACE - nameWidth(isDone)))}${BOLD}${colour}${nameOf(isDone)}${RESET}${" ".repeat(BEFORE_SURFACE)}${codes.join("")}${row.slice(at)}`;
}

/** Said beside the name where the first words of the answer are out of sight. */
const BEGINS_ABOVE = "  begins further up";

/** The same in a row of its own, where the names have no margin. `isCut`: what Omega said does not begin here. */
export function drawOmegasName(
  columns: number,
  theme: TuiTheme,
  isDone: boolean,
  isCut = false,
): string {
  const at = marginOf(columns) - (isDone ? Math.min(2, surfacePad(columns)) : 0);
  const words = nameOf(isDone);
  const { accent, dim } = rolesOf(theme);
  const also = isCut && at + cellWidth(words + BEGINS_ABOVE) <= columns ? BEGINS_ABOVE : "";
  return `${RESET}${" ".repeat(at)}${BOLD}${inColour(accent, false) ?? ""}${words}${RESET}${inColour(dim, false) ?? ""}${also}${RESET}${" ".repeat(Math.max(0, columns - at - cellWidth(words + also)))}`;
}

/** Where one reads: the rows of the chat above the window, in it, and all of them. */
export interface PlaceInChat {
  readonly above: number;
  readonly seen: number;
  readonly all: number;
}

/** In fewer rows than these a bar would say nothing. */
const BAR_FROM_ROWS = OWN_MESSAGE_FROM_ROWS;
/** The thumb is never smaller, or the eye would lose it in a long chat. */
const LEAST_THUMB = 2;

/**
 * The rows of the window that the thumb of the scroll bar takes, from the first to before the last one. It touches the upper end only where the
 * chat begins, and the lower one never: at the newest line there is no bar.
 */
export function thumbOf(
  { above, seen, all }: PlaceInChat,
  rows: number,
): { readonly from: number; readonly to: number } | undefined {
  if (rows < BAR_FROM_ROWS) return undefined;
  const size = Math.max(
    LEAST_THUMB,
    Math.min(rows - 2, Math.round((rows * seen) / Math.max(1, all))),
  );
  const last = rows - size - 1;
  const at = Math.round((above / Math.max(1, all - seen)) * (last + 1));
  const from = above <= 0 ? 0 : Math.max(1, Math.min(last, at));
  return { from, to: from + size };
}

/** Half a cell at the edge of the window, or beside the chat where that has room: thin, and apart from the words. */
const BAR = "\u2590";

/**
 * A painted row with its part of the scroll bar in this column, counted from 0, where no words stand. The terminal is told the column, so the bar is
 * straight also beside a sign that it draws wider or narrower than was counted. Where no surface can be drawn only the thumb stands there,
 * and faint: in the terminal's own colour it would be the brightest thing in the window.
 */
export function withBar(row: string, column: number, theme: TuiTheme, isThumb: boolean): string {
  const { raised, dim } = rolesOf(theme);
  const track = inColour(raised, false);
  const colour = isThumb ? ((track && inColour(dim, false)) ?? FAINT) : track;
  return colour === undefined ? row : `${row}${RESET}\u001B[${column + 1}G${colour}${BAR}${RESET}`;
}

/** The last column is free of words from this width on. */
export const hasBarColumn = (columns: number): boolean => surfacePad(columns) > 0;

/** What stands below the window, and what came while one reads further up. */
export interface NewerText {
  readonly rows: number;
  /** Not all of it was drawn yet, so its height is a guess. */
  readonly isAbout: boolean;
  readonly messages: number;
  readonly isWriting: boolean;
  /** Whether rows came since the end was left. */
  readonly hasCome: boolean;
}

/** What goes to the newest line now. At a question no key goes there: it is answered. */
export interface WaysDown {
  /** False while a question or a list has the keys. */
  readonly hasKeys: boolean;
  /** A list, a page or a question stands below the chat: only whole things stand above it. Not while words are searched in the chat. */
  readonly hasCard?: boolean;
  /** Esc belongs to the message box in its vim mode. */
  readonly escGoesDown: boolean;
  /** Something runs: the first Esc goes down, and the next one stops it. */
  readonly escStops: boolean;
  readonly hasMouse: boolean;
  /** The key that finds words in the chat, unless it was given to something else: who scrolls up looks for something. */
  readonly findKey: string | undefined;
}

export interface NewerRow extends NewerText {
  readonly ways: WaysDown;
  readonly columns: number;
  readonly theme: TuiTheme;
  /** `/access on`: a reader says every row that changes, so this one names no number that changes with each step, and has no band. */
  readonly isRead: boolean;
}

const countOf = (count: number, one: string): string =>
  `${count.toLocaleString("en")} ${one}${count === 1 ? "" : "s"}`;
/** Where one is. It also holds within the newest answer. */
const SCROLLED_UP = "Scrolled up \u00b7 ";
/** Two digits of a guess are enough: `about 2,300`. */
const guessOf = (rows: number): number => {
  const step = 10 ** Math.max(1, Math.floor(Math.log10(Math.max(1, rows))) - 1);
  return Math.max(step, Math.round(rows / step) * step);
};

/**
 * `Scrolled up · 33 lines below`, and at the right the way back. While Omega writes no number stands there: it would change with
 * every line. In a narrow window the words at its ends give way, first those that say where one is: the lines below say it too.
 */
export function drawNewer({
  rows,
  isAbout,
  messages,
  isWriting,
  hasCome,
  ways,
  columns,
  theme,
  isRead,
}: NewerRow): string {
  const { hasKeys, escGoesDown, escStops, hasMouse, findKey } = ways;
  const { surface, bright, dim, accent } = rolesOf(theme);
  const key = !hasKeys ? "" : escGoesDown ? "Esc" : "End";
  const stops = key === "Esc" && escStops;
  const by = [hasMouse ? "click" : "", key].filter((one) => one !== "").join(" or ");
  const way = by === "" ? "" : `${by}: go to the newest line${stops ? " · Esc again: stop" : ""}`;
  const short =
    by === "" ? "" : stops ? "Esc: newest line \u00b7 Esc again: stop" : `${by}: newest line`;
  const news = !isWriting && messages > 0 ? ` · ${countOf(messages, "new message")}` : "";
  if (isRead)
    return cutToCells(
      `${" ".repeat(marginOf(columns))}${["Newer text below", way].filter((part) => part !== "").join(" · ")}`,
      columns,
    );
  const what = isWriting
    ? hasCome
      ? "new text below"
      : "newer text below"
    : `${isAbout ? "about " : ""}${countOf(isAbout ? guessOf(rows) : rows, "line")} below`;
  const find = findKey === undefined || !hasKeys ? "" : `${findKey}: find words · `;
  const shortest = key === "" ? short : `${key}: newest line`;
  const forms = [
    [SCROLLED_UP, news, find + way],
    [SCROLLED_UP, news, way],
    [SCROLLED_UP, news, short],
    ...(stops ? [] : ([[SCROLLED_UP, news, shortest]] as const)),
    ["", news, short],
    ...(stops ? [] : ([["", news, shortest]] as const)),
    ["", "", short],
    ["", "", shortest],
    ["", "", ""],
  ] as const;
  const room = insideMargins(columns);
  const [where, also, hint] =
    forms.find((form) => cellWidth(what + form.join("")) + 2 <= room) ?? forms.at(-1)!;
  // What came since is the one thing here that asks to be seen.
  const told = where === "" ? bright : dim;
  return band(
    columns,
    surface,
    [
      { text: where, colour: bright, isBold: !hasBand(surface) },
      {
        text: cutToCells(what, Math.max(1, room)),
        colour: isWriting && hasCome ? accent : told,
        isBold: where === "" && !hasBand(surface),
      },
      { text: also, colour: accent },
    ],
    hintOf(hint, bright, dim),
  );
}

/** A colour between two; one of the fixed ones is only the first or the second. */
function between(from: string, to: string, part: number): string {
  const hex = /^#[0-9a-f]{6}$/iu;
  if (!hex.test(from) || !hex.test(to)) return part > 0.5 ? to : from;
  const at = (colour: string, i: number): number => Number.parseInt(colour.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(at(from, i) + (at(to, i) - at(from, i)) * part)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** A painted row of the message that one went to, by so much on the lighter band; an edge of half a row is drawn in the colour of the band. */
export function lighter(painted: string, theme: TuiTheme, part: number): string {
  const { youBand, youLanding } = rolesOf(theme);
  if (youBand === undefined || youLanding === undefined) return painted;
  const colour = between(youBand, youLanding, part);
  return [true, false].reduce((row, isGround) => {
    const [from, to] = [inColour(youBand, isGround), inColour(colour, isGround)];
    return from === undefined || to === undefined ? row : row.replaceAll(from, to);
  }, painted);
}
