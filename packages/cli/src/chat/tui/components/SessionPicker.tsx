import { Box, type DOMElement, Text, useStdout, type Key } from "ink";
import { useEffect, useRef, useState } from "react";
import { rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import type { ChatSessionSummary } from "../../session-controls.js";
import {
  transcriptPeekLines,
  type PeekSourceMessage
} from "../../session-search.js";
import { orderResumableSessions } from "../../session-switch.js";
import { replaceControlCharsWithSpaces } from "../../terminal-text-sanitizer.js";
import { folderInWords } from "../../other-folder-chats.js";
import type { OtherFolderChat } from "../../session-controls.js";
import { QUESTION_NEW_MS } from "../consent-gesture.js";
import { ChoiceHint, PAGE_HINT } from "./choice-hint.js";
import { nothingFound } from "./found-words.js";
import { airRows, insideFrame, ListFrame, ListNote, ListRow } from "./ListFrame.js";
import { usePaintAtOnce, usePromptClock } from "./use-shown-ms.js";
import { cellWidth, cutToCells, padToCells } from "../../cell-width.js";
import { modelPickerAction } from "./ModelPicker.js";
import { parseMouseEvent } from "../mouse.js";
import { writeTtyControlSequence } from "../terminal-input.js";
import { clickedRow, CURSOR_REPORT_RE, type ClickTarget } from "../terminal-row.js";
import { surfaceEdge, surfaceWidth, withoutMark } from "../page.js";
import { filterChunkText, usePickerInput } from "../picker-input.js";
import { deleteLastWord } from "./ApiKeyOverlay.js";

/** A short, human relative age for an ISO timestamp (pure — `now` injected for tests). */
export function relativeAge(timestamp: string, now: number): string {
  const t = Date.parse(timestamp);
  if (Number.isNaN(t)) {
    return "";
  }
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 45) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day === 1) return "yesterday";
  return `${day}d ago`;
}

/** Short session id for display (first 8 chars). */
export function shortSessionId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/** The shortest prefix length that still tells every id in a set apart. */
const SESSION_ID_MIN_LABEL = 8;

/**
 * Labels for a WHOLE picker list, widened until no two rows read the same.
 *
 * A fixed 8-character cut is only distinguishing when the entropy is at the FRONT of the id. Real
 * chat ids are `chat-` plus a time-ordered suffix, so the fixed prefix eats five of the eight
 * characters and two sessions created in the same bucket both render as `chat-mt1`. Measured in a
 * live multi-chat drive: the resume picker listed
 *
 *     1. chat-mt1 - 1 turn - just now  * current
 *     2. chat-mt1 - 1 turn - just now
 *
 * — two rows, identical labels, on the one surface whose entire job is choosing between them. The
 * `* current` marker moved correctly on resume, so the switching worked; you simply could not tell
 * which row you were switching to.
 *
 * This widens like a git short hash: start at the same 8 characters, and only grow when a collision
 * forces it, so the common case is unchanged and the pathological case stays readable.
 */
export function sessionIdLabels(ids: readonly string[]): readonly string[] {
  if (ids.length === 0) return [];
  const longest = ids.reduce((max, id) => Math.max(max, id.length), 0);
  for (let len = SESSION_ID_MIN_LABEL; len < longest; len += 1) {
    const cut = ids.map((id) => (id.length > len ? id.slice(0, len) : id));
    if (new Set(cut).size === cut.length) return cut;
  }
  // Nothing shorter separates them — show the ids whole. If two are genuinely equal this still
  // repeats, which is honest: the duplication is in the data, not in the rendering.
  return [...ids];
}

/** How many chats the list shows at once; the mark moves on through the others, and typing searches them. */
export const SESSION_PICKER_MAX_VISIBLE = 20;
/** The rows around the list: an empty one, the frame, title, line above, the hint, and the message box with the rows below. */
const ROWS_AROUND = 12;

/** Sessions (order kept) that hold every typed word in their id, name, first or last message, or folder (pure — unit-testable). */
export function filterSessions<T extends ChatSessionSummary>(
  sessions: readonly T[],
  query: string
): readonly T[] {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) {
    return sessions;
  }
  return sessions.filter((s) => {
    const text = [s.id, s.title, s.firstMessage, s.lastMessage, folderNameOf(s)].join("\n").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** From so many letters on, a search looks at all that was said in the chats too, and how long (ms) nobody types before it does. */
const INSIDE_FROM = 3;
const INSIDE_PAUSE_MS = 200;

const folderNameOf = (session: ChatSessionSummary | OtherFolderChat): string | undefined =>
  "folderName" in session ? session.folderName : undefined;

const inOneLine = (text: string | undefined): string =>
  text === undefined ? "" : replaceControlCharsWithSpaces(text).replace(/\s+/gu, " ").trim();

/** What a row says a chat was about: its name, else its first message, as one line. */
function sessionSummaryText(session: ChatSessionSummary): string {
  return inOneLine(session.title ?? session.firstMessage) || "(no message text)";
}

/** So many letters may stand before the words that were found: they are what the row shows it for, also in a narrow window. */
const BEFORE_FOUND = 4;
const fromTheWords = (text: string, words: string): string => {
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  return at <= BEFORE_FOUND ? text : `…${text.slice(text.lastIndexOf(" ", at - BEFORE_FOUND) + 1)}`;
};

/** The signs of Markdown, which nobody saw in the chat. */
const withoutMarkdown = (text: string): string => text.replace(/[|`*#]+/gu, " ");

const LAST = ", last: ";
const INSIDE = ", in it: ";
/** Each of the two messages gets at least this many cells, or only the last one is shown. */
const LEAST_OF_A_MESSAGE = 16;

/**
 * The words of a row in `room` cells. A chat that went on to something else says that too, `create me a game, last: now a quiz page`:
 * the row "Last chat" at the start names it by that.
 */
function rowWords(session: ChatSessionSummary, room: number, said?: string): string {
  const first = sessionSummaryText(session);
  const last = inOneLine(said ?? session.lastMessage);
  if (last === "" || last === inOneLine(session.firstMessage)) return cutToCells(first, room);
  const between = said === undefined ? LAST : INSIDE;
  const forBoth = room - cellWidth(between);
  if (forBoth < 2 * LEAST_OF_A_MESSAGE) return cutToCells(session.title === undefined ? last : first, room);
  const forFirst = Math.min(cellWidth(first), Math.max(Math.floor(forBoth / 2), forBoth - cellWidth(last)));
  return `${cutToCells(first, forFirst)}${between}${cutToCells(last, forBoth - forFirst)}`;
}

/** The most a row shows of a chat's name or first message, in cells. */
export const SESSION_PICKER_SUMMARY_MAX = 100;
const SESSION_PICKER_SUMMARY_MIN = 16;

/** How long the chat is, and what a server says it used; never an invented 0. */
function sizeLabel(session: Pick<ChatSessionSummary, "turns" | "turnsUnknown" | "usage">): string {
  const parts: string[] = [];
  if (session.turnsUnknown !== true) {
    parts.push(`${session.turns} message${session.turns === 1 ? "" : "s"}`);
  }
  const totalTokens = session.usage?.totalTokens;
  if (totalTokens !== undefined) {
    parts.push(`${totalTokens.toLocaleString("en-US")} tokens`);
  }
  const costUsd = session.usage?.costUsd;
  if (costUsd !== undefined && session.usage?.costPriced !== false) {
    parts.push(costUsd >= 1 ? `~$${costUsd.toFixed(2)}` : `~$${costUsd.toFixed(4)}`);
  }
  return parts.join(" · ");
}

/** One row: what the chat was about, and what stands dim beside it. */
export interface SessionPickerRowText {
  readonly summary: string;
  readonly more: string;
}

/**
 * Lay out the visible rows (pure) in two columns: the words of the chat, and dim beside them the folder, the age and the
 * number of messages. In a narrow window the number of messages goes first. Two rows that would read alike show their ids.
 */
export function sessionPickerRowTexts(
  visible: readonly (ChatSessionSummary | OtherFolderChat)[],
  columns: number,
  now: number,
  inside?: ReadonlyMap<string, string>
): readonly SessionPickerRowText[] {
  const ages = visible.map((s) => (s.current ? "this chat" : relativeAge(s.updatedAt ?? s.createdAt, now)));
  const copies = visible.map(({ id }) => (id.startsWith("fork-") ? "copy" : undefined));
  const told = visible.map((s, i) => [sessionSummaryText(s), folderNameOf(s), ages[i], copies[i], sizeLabel(s)].join("\n"));
  const labels = sessionIdLabels(visible.map((s) => s.id));
  const moreOf = (withSize: boolean): readonly string[] =>
    visible.map((s, i) => [
      folderNameOf(s),
      ages[i],
      copies[i],
      ...(withSize ? [sizeLabel(s)] : []),
      told.indexOf(told[i]!) !== told.lastIndexOf(told[i]!) ? labels[i] : undefined
    ].filter((part) => part !== undefined && part.length > 0).join(" · "));
  const widest = (values: readonly string[]): number => values.reduce((max, value) => Math.max(max, cellWidth(value)), 0);
  // Two cells between the columns.
  const roomFor = (more: readonly string[]): number => insideFrame(columns) - 2 - widest(more);
  const whole = moreOf(true);
  const more = roomFor(whole) >= SESSION_PICKER_SUMMARY_MIN * 2 ? whole : moreOf(false);
  const budget = Math.max(SESSION_PICKER_SUMMARY_MIN, Math.min(SESSION_PICKER_SUMMARY_MAX, roomFor(more)));
  const cut = visible.map((s) => rowWords(s, budget, inside?.get(s.id)));
  const width = widest(cut);
  return cut.map((summary, i) => ({ summary: padToCells(summary, width), more: more[i] ?? "" }));
}

export interface SessionPickerProps extends WithTheme {
  /** This project's sessions in any order; the picker shows {@link orderResumableSessions} of them. */
  readonly sessions: readonly ChatSessionSummary[];
  readonly now?: number;
  /** The chats of other folders: shown when this one has none, and behind the last line when it has some. */
  readonly elsewhere?: readonly OtherFolderChat[];
  /** Which folders are missing among them, in a sentence. */
  readonly notLookedInto?: string | undefined;
  /** The name of the folder that is open. */
  readonly folder?: string;
  /** How many things still run here. They end when a chat of another folder is opened. */
  readonly running?: number;
  /** Opens a chat of another folder; asked before, because Omega then works there. */
  readonly onOpenElsewhere?: (chat: OtherFolderChat) => void;
  /** Why that chat cannot be opened from here now: then the reason stands above the list, and no question comes. */
  readonly whyNotOpen?: (chat: OtherFolderChat) => string | undefined;
  /** Terminal size; defaults to the live one. */
  readonly columns?: number;
  readonly rows?: number;
  readonly onResume: (id: string) => void;
  /**
   * Deletes a saved chat that is not the open one. The chat says what became of it, and `sessions` no longer has it. With an answer
   * it is still there: the list, which can cover the chat, says that.
   */
  readonly onDelete?: (id: string) => Promise<string | undefined>;
  readonly onCancel: () => void;
  /**
   * W2-09: load a session's transcript for the Ctrl+E peek (the App wires the controller's
   * `loadSessionTranscript`). When absent, the peek key is neither advertised nor handled.
   */
  readonly loadPeek?: (id: string) => Promise<readonly PeekSourceMessage[]>;
  /** The chats of this folder in which words were said, by id, each with a piece of that text. Without it only names and messages of the rows are searched. */
  readonly searchInside?: (words: string) => Promise<ReadonlyMap<string, string>>;
}

/** What a search found in the chats themselves; `found` is missing while it still looks. */
interface Inside {
  readonly query: string;
  readonly found?: ReadonlyMap<string, string>;
}

/** The Ctrl+E peek state: which session, and its last lines once loaded. */
interface PeekState {
  readonly id: string;
  readonly lines: readonly string[];
  readonly loading: boolean;
}

/** The name of a chat as a question has it. */
const nameInQuestion = (chat: ChatSessionSummary, columns: number): string =>
  `"${cutToCells(sessionSummaryText(chat), Math.max(10, Math.min(SESSION_PICKER_SUMMARY_MAX, insideFrame(columns) - 10)))}"`;
const folderOf = (chat: ChatSessionSummary | OtherFolderChat): string => ("folder" in chat ? chat.folder : "");

/** The answers, and which of them does it. A chat that is deleted does not come back, so there the mark begins on keeping it. */
const ANSWERS = { open: ["Yes", "Not now"], delete: ["Keep it", "Delete it"] } as const;
const YES_AT = { open: 0, delete: 1 } as const;
const DELETE_NOTE = "Its messages go. What you asked Omega to remember stays, and so do files. This cannot be undone.";

/** The parts of Ink's key the picker reads (a replayed chunk step sets only the one it stands for). */
type SessionPickerKey = Partial<Pick<Key, "upArrow" | "downArrow" | "return" | "escape" | "ctrl" | "meta" | "tab" | "backspace" | "delete">>;

/** The lines below the chats of this folder: to the others, and to the same list for deleting one. */
const OTHERS = "Chats in other folders";
const DELETE = "Delete a chat";
/** Up on the first row goes to the last line, but not while the key is held down to come to the top. */
const HELD_KEY_MS = 400;

/** What the list asks before it does it. */
type Asked =
  | { readonly to: "open"; readonly chat: OtherFolderChat }
  | { readonly to: "delete"; readonly chat: ChatSessionSummary };

/**
 * The list of saved chats: one row each, what it was about and when. {@link orderResumableSessions} gives the order: the
 * most recently active first, the open chat last; an empty start is never listed. Up and Down move, Enter opens (the App runs
 * the real `/resume <id>`), Esc goes back one step: out of a search first. Typed or pasted text searches names, messages, id and folder at
 * once and then all that was said in the chats of this folder, whose rows come below the others; `1` to `9` open the
 * row of that number while nothing is searched, and Ctrl+E shows the end of a chat. A folder without chats shows those of the
 * person's other folders; opening one is asked first, because Omega then works in that folder. The last line shows the same
 * list for deleting a chat: Enter asks, and the mark stands on keeping it.
 *
 * Every key acts on the state that the keys before it produced, however fast they come, and a chunk that mixes text with
 * Enter or backspaces replays as those keys (an Enter inside a bracketed paste is text).
 */
export function SessionPicker({ theme, sessions, elsewhere = [], notLookedInto, folder, running = 0, now, columns, rows, onResume, onOpenElsewhere, whyNotOpen, onDelete, onCancel, loadPeek, searchInside }: SessionPickerProps) {
  const [sel, setSelState] = useState(0);
  const [query, setQueryState] = useState("");
  const [peek, setPeekState] = useState<PeekState | undefined>(undefined);
  // Key handling reads the picker's state from `live`, written the moment a key changes it, never
  // from this render's closure. Ink subscribes the input handler in a passive effect after each
  // render, so a key that lands between a state change and that effect (Enter right after a typed
  // filter, a digit right after a letter, Esc right after Ctrl+E) reaches the previous render's
  // handler. Read from `live`, every key acts on the state the keys before it produced.
  const own = orderResumableSessions(sessions);
  const others = onOpenElsewhere === undefined ? [] : elsewhere;
  const [atOthers, setAtOthersState] = useState(own.length === 0 && others.length > 0);
  const [atDelete, setAtDeleteState] = useState(false);
  const [asked, setAskedState] = useState<Asked | undefined>(undefined);
  const [leaving, setLeaving] = useState<string | undefined>(undefined); // the chat that is being deleted now
  const [news, setNews] = useState<string | undefined>(undefined); // what became of it, until the next key
  const [answer, setAnswerState] = useState(0);
  const [isTooEarly, setTooEarly] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const live = useRef<{ query: string; sel: number; peek: PeekState | undefined; atOthers: boolean; atDelete: boolean; asked: Asked | undefined; answer: number; isLeaving: boolean; upAt: number }>({
    query: "",
    sel: 0,
    peek: undefined,
    atOthers,
    atDelete: false,
    asked: undefined,
    answer: 0,
    isLeaving: false,
    upAt: Number.NEGATIVE_INFINITY
  });
  const setAtOthers = (next: boolean): void => {
    live.current.atOthers = next;
    setAtOthersState(next);
  };
  const setAtDelete = (next: boolean): void => {
    live.current.atDelete = next;
    setAtDeleteState(next);
  };
  const setAsked = (next: Asked | undefined): void => {
    live.current.asked = next;
    setAskedState(next);
    live.current.answer = 0;
    setAnswerState(0);
    setTooEarly(false);
  };
  // A second Enter, or one that is held down, was meant for the list and answers nothing in the question.
  const questionClock = usePromptClock(asked === undefined ? undefined : `${asked.to} ${folderOf(asked.chat)} ${asked.chat.id}`);
  const setQuery = (next: (current: string) => string): void => {
    live.current.query = next(live.current.query);
    setQueryState(live.current.query);
  };
  const setSel = (next: (current: number) => number): void => {
    live.current.sel = next(live.current.sel);
    setSelState(live.current.sel);
  };
  const setPeek = (next: (current: PeekState | undefined) => PeekState | undefined): void => {
    live.current.peek = next(live.current.peek);
    setPeekState(live.current.peek);
  };
  const { stdout } = useStdout();
  const clock = now ?? Date.now();
  const cols = columns ?? stdout?.columns ?? 80;
  const listRef = useRef<DOMElement | null>(null);
  const pendingClick = useRef<(ClickTarget & { readonly col: number }) | undefined>(undefined);
  const viewRef = useRef({ from: 0, visibleCount: 0, filteredCount: 0, belowCount: 0 });

  /** The chats to show, as of the latest render: keys can come before the next one. */
  const lists = useRef({ own, others });
  lists.current = { own, others };
  const [inside, setInside] = useState<Inside | undefined>(undefined);
  const shownInside = useRef(inside);
  shownInside.current = inside;
  const foundInside = (): ReadonlyMap<string, string> | undefined =>
    live.current.query.trim() !== "" && shownInside.current?.query === live.current.query.trim() ? shownInside.current.found : undefined;
  /** The open chat is no row to delete: `/delete` does that one. */
  const closed = (chats: readonly ChatSessionSummary[]): readonly ChatSessionSummary[] => chats.filter((chat) => !chat.current);
  /** The rows for what is typed: first those that are called so, then those in which it was said. */
  const liveListed = (): readonly (ChatSessionSummary | OtherFolderChat)[] => {
    if (live.current.atOthers) return filterSessions(lists.current.others, live.current.query);
    const chats = live.current.atDelete ? closed(lists.current.own) : lists.current.own;
    const called = filterSessions(chats, live.current.query), said = foundInside();
    return said === undefined ? called : [...called, ...chats.filter((s) => said.has(s.id) && !called.includes(s))];
  };
  useEffect(() => {
    const words = query.trim();
    if (searchInside === undefined || atOthers || words.length < INSIDE_FROM) return;
    let isOver = false;
    const timer = setTimeout(() => {
      setInside({ query: words });
      searchInside(words).catch(() => new Map<string, string>()).then((found) => { if (!isOver) setInside({ query: words, found }); });
    }, INSIDE_PAUSE_MS);
    return () => { isOver = true; clearTimeout(timer); };
  }, [query, atOthers, own.length]);
  /** The lines below the chats of this folder: while a search only those that lead to something it finds. */
  const linesBelow = (at: { readonly atOthers: boolean; readonly atDelete: boolean; readonly query: string }): readonly string[] =>
    at.atOthers || at.atDelete || lists.current.own.length === 0 ? [] : [
      ...(filterSessions(lists.current.others, at.query).length > 0 ? [OTHERS] : []),
      ...(onDelete !== undefined && filterSessions(closed(lists.current.own), at.query).length > 0 ? [DELETE] : [])
    ];
  const countOfRows = (): number => liveListed().length + linesBelow(live.current).length;
  const listed = atOthers ? others : atDelete ? closed(own) : own;
  const filtered = liveListed();
  const below = linesBelow({ atOthers, atDelete, query });
  const called = new Set(filterSessions<ChatSessionSummary | OtherFolderChat>(listed, query));
  const said = new Map([...(foundInside() ?? [])].flatMap(([id, text]) => [...called].some((s) => s.id === id) ? [] : [[id, fromTheWords(withoutMark(inOneLine(withoutMarkdown(text))), query.trim())] as const]));
  const isLooking = searchInside !== undefined && !atOthers && query.trim().length >= INSIDE_FROM && foundInside() === undefined;
  // Beside the chats of other folders, or in their place: not below every list for ever.
  const missing = atOthers || others.length === 0 ? notLookedInto : undefined;
  const missingRows = missing === undefined ? 0 : 2 + Math.floor(cellWidth(missing) / Math.max(20, insideFrame(cols) - 12));
  const room = Math.max(3, Math.min(SESSION_PICKER_MAX_VISIBLE, (rows ?? Number.POSITIVE_INFINITY) - ROWS_AROUND - airRows(rows) - missingRows - (below.includes(DELETE) ? 1 : 0) - (refusal === undefined ? 0 : Math.floor(cellWidth(refusal) / Math.max(20, insideFrame(cols) - 12)))));
  const mark = Math.min(sel, Math.max(0, filtered.length + below.length - 1)); // a deleted row leaves the mark on the next one
  const from = Math.max(0, Math.min(mark - Math.floor(room / 2), filtered.length - room));
  const visible = filtered.slice(from, from + room);
  viewRef.current = { from, visibleCount: visible.length, filteredCount: filtered.length, belowCount: below.length };
  const rowTexts = sessionPickerRowTexts(visible, cols, clock, said);
  const foundThere = below.includes(OTHERS) ? filterSessions(others, query).length : 0;

  const showOthers = (next: boolean): void => {
    setAtOthers(next);
    if (!next) setQuery(() => ""); // on the way there a search goes on
    setSel(() => 0);
    setPeek(() => undefined);
  };
  const showDelete = (next: boolean): void => {
    setAtDelete(next);
    if (!next) setQuery(() => "");
    setSel(() => 0);
    setPeek(() => undefined);
  };
  const deleteChat = (chat: ChatSessionSummary): void => {
    const name = nameInQuestion(chat, cols);
    live.current.isLeaving = true;
    setLeaving(name);
    setPeek(() => undefined);
    const end = (stays?: string): void => {
      live.current.isLeaving = false;
      setLeaving(undefined);
      setNews(stays ?? `Deleted ${name}.`);
    };
    void onDelete?.(chat.id).then(end, () => end("Not deleted."));
  };
  const resume = (index: number): boolean => {
    const picked = liveListed()[index];
    if (picked === undefined) {
      const line = linesBelow(live.current)[index - liveListed().length];
      if (line === OTHERS) showOthers(true);
      if (line === DELETE) showDelete(true);
      return false;
    }
    if ("folder" in picked) {
      const reason = whyNotOpen?.(picked);
      if (reason === undefined) setAsked({ to: "open", chat: picked });
      else setRefusal(reason);
      return false;
    }
    if (live.current.atDelete) {
      setAsked({ to: "delete", chat: picked });
      return false;
    }
    onResume(picked.id);
    return true;
  };
  /** A key of the question before a chat of another folder, or before one is deleted. "closed" when it opens that chat. */
  const answerKey = (ch: string, key: SessionPickerKey, pasted: boolean, question: Asked): "closed" | "drop" | "for-message" | undefined => {
    if (pasted) return "for-message";
    if (/^\d$/u.test(ch) || parseMouseEvent(ch) !== undefined) return "drop";
    const action = modelPickerAction(ch, key, live.current.answer, 2);
    if (action.kind === "move") {
      questionClock.tookKey();
      live.current.answer += action.delta;
      setAnswerState(live.current.answer);
      return undefined;
    }
    if (action.kind === "cancel") {
      setAsked(undefined);
      return undefined;
    }
    if (action.kind !== "select") return "drop";
    if (questionClock.shownMs() < QUESTION_NEW_MS || questionClock.keyHeld()) {
      setTooEarly(true);
      return "drop";
    }
    questionClock.tookKey();
    if (action.index !== YES_AT[question.to]) {
      setAsked(undefined);
      return "drop";
    }
    questionClock.answered();
    if (question.to === "delete") {
      setAsked(undefined);
      deleteChat(question.chat);
      return "drop";
    }
    onOpenElsewhere?.(question.chat);
    return "closed";
  };

  /** Handle one key; true when it closed the picker (resumed or cancelled), so nothing after it runs. */
  const handleKey = (ch: string, key: SessionPickerKey, pasted: boolean): boolean => {
    if (live.current.isLeaving && key.escape !== true) return false; // the row under the mark can be the one that goes
    setNews(undefined);
    // Cursor position report answering ESC[6n] from a left-click: map to the exact rendered row inside card bounds.
    const report = CURSOR_REPORT_RE.exec(ch);
    if (report !== null) {
      const target = pendingClick.current;
      pendingClick.current = undefined;
      if (target !== undefined) {
        const left = surfaceEdge(cols);
        if (target.col <= left || target.col > left + surfaceWidth(cols)) return false;
        const line = clickedRow(listRef.current, { ...target, cursorRow: Number(report[1]) }, stdout);
        const { from: top, visibleCount, filteredCount, belowCount } = viewRef.current;
        if (line === undefined || line < 0 || line >= visibleCount + belowCount) return false;
        const index = line < visibleCount ? top + line : filteredCount + (line - visibleCount);
        setSel(() => index);
        return resume(index);
      }
      return false;
    }
    // Mouse: wheel moves the highlight; left-click asks the terminal where the cursor sits so the clicked row opens.
    const mouse = parseMouseEvent(ch);
    if (mouse !== undefined) {
      if (mouse.kind === "wheel-up") {
        setSel((s) => Math.max(0, s - 1));
      } else if (mouse.kind === "wheel-down") {
        const count = countOfRows();
        setSel((s) => Math.min(Math.max(0, count - 1), s + 1));
      } else if (mouse.kind === "click" && mouse.button === "left") {
        pendingClick.current = { row: mouse.row, col: mouse.col, cursorRow: undefined };
        if (process.stdout.isTTY === true) writeTtyControlSequence(process.stdout, "\x1b[6n");
      }
      return false;
    }
    // Esc closes an open peek first; only an Esc with no peek open cancels the picker (audit PWR-15).
    if (key.escape === true && live.current.peek !== undefined) {
      setPeek(() => undefined);
      return false;
    }
    // As in every list that is searched, Esc ends the search first.
    if (key.escape === true && live.current.query.length > 0) {
      setQuery(() => "");
      setSel(() => 0);
      return false;
    }
    if (key.ctrl === true && (ch === "u" || ch === "U")) {
      setQuery(() => "");
      setSel(() => 0);
      return false;
    }
    if (key.ctrl === true && (ch === "w" || ch === "W")) {
      setQuery((q) => deleteLastWord(q));
      setSel(() => 0);
      return false;
    }
    if (key.escape === true && live.current.atDelete) {
      showDelete(false);
      return false;
    }
    // From the other folders Esc goes back to the chats of this one, when there are some.
    if (key.escape === true && live.current.atOthers && lists.current.own.length > 0) {
      showOthers(false);
      return false;
    }
    // W2-09: Ctrl+E toggles a last-lines peek of the highlighted session (loaded from its
    // persisted transcript — never a model claim). Pressing it on the peeked session closes it.
    if (key.ctrl === true && ch === "e") {
      const target = liveListed()[live.current.sel];
      if (loadPeek === undefined || target === undefined || "folder" in target) {
        return false;
      }
      if (live.current.peek?.id === target.id) {
        setPeek(() => undefined);
        return false;
      }
      setPeek(() => ({ id: target.id, lines: [], loading: true }));
      void loadPeek(target.id)
        .then((messages) => {
          setPeek((prev) => prev?.id === target.id
            ? { id: target.id, lines: transcriptPeekLines(messages), loading: false }
            : prev);
        })
        .catch(() => {
          setPeek((prev) => prev?.id === target.id
            ? { id: target.id, lines: [], loading: false }
            : prev);
        });
      return false;
    }
    if (key.backspace === true || key.delete === true) {
      if (live.current.query.length > 0) {
        setQuery((q) => Array.from(q).slice(0, -1).join(""));
        setSel(() => 0);
      }
      return false;
    }
    // Typed or pasted text builds the filter, a whole chunk at a time. While the filter is EMPTY, a
    // lone digit keeps its 1-9 quick-pick meaning (handled by the shared key machine below); once
    // filtering, digits type into the query.
    const text = key.ctrl !== true && key.meta !== true && key.return !== true && key.escape !== true && key.tab !== true
      ? filterChunkText(ch)
      : undefined;
    const digitQuickPick = !pasted && live.current.query.length === 0 && /^[0-9]$/.test(ch);
    if (text !== undefined && !digitQuickPick) {
      setQuery((q) => q + text);
      setSel(() => 0);
      return false;
    }
    const count = countOfRows();
    if (live.current.sel >= count) setSel(() => Math.max(0, count - 1));
    if (key.upArrow === true) {
      const isHeld = performance.now() - live.current.upAt < HELD_KEY_MS;
      live.current.upAt = performance.now();
      if (live.current.sel === 0 && count > 1 && !isHeld) {
        setSel(() => count - 1);
        return false;
      }
    }
    const action = modelPickerAction(ch, key, live.current.sel, count);
    if (action.kind === "select") {
      return resume(action.index);
    }
    if (action.kind === "move") {
      setSel((s) => Math.min(Math.max(0, s + action.delta), count - 1));
    } else if (action.kind === "cancel") {
      onCancel();
      return true;
    }
    return false;
  };

  usePickerInput((ch, key, pasted) => {
    const question = live.current.asked;
    if (question !== undefined) return answerKey(ch, key, pasted, question);
    setRefusal(undefined);
    if (handleKey(ch, key, pasted)) return "closed";
    return live.current.asked !== undefined ? "drop" : undefined; // the rest of this read came before the question was seen
  });
  usePaintAtOnce(JSON.stringify([sel, query, atOthers, atDelete, asked?.to, asked?.chat.id, answer, isTooEarly, leaving, news, refusal]));

  if (asked !== undefined) {
    const notes = asked.to === "delete" ? [DELETE_NOTE] : [
      `Omega then works in ${folderInWords(asked.chat.folder)}${folder === undefined ? "" : `, no longer in ${folder}`}.`,
      ...(running === 0 ? [] : [running === 1 ? "What still runs here ends." : `The ${running} things that still run here end.`])
    ];
    return (
      <ListFrame
        theme={theme}
        title={`${asked.to === "delete" ? "Delete" : "Open"} ${nameInQuestion(asked.chat, cols)}?`}
        columns={cols}
        rows={rows}
        head={notes.map((note) => <ListNote key={note} theme={theme}>{note}</ListNote>)}
        foot={<ChoiceHint theme={theme} {...(isTooEarly ? { text: "That was too early: press Enter again · Esc back" } : {})} />}
      >
        {ANSWERS[asked.to].map((words, index) => <ListRow key={words} theme={theme} isMarked={index === answer} words={words} />)}
      </ListFrame>
    );
  }

  const told = leaving !== undefined ? `Deleting ${leaving}…` : news;
  const above = query.length === 0 && atOthers && own.length === 0
    ? `No chats in ${folder ?? "this folder"} yet. These are from your other folders.`
    : undefined;
  const many = query.length > 0
    ? isLooking && filtered.length === 0 ? undefined : `${filtered.length} found${isLooking ? ", still looking" : ""}`
    : filtered.length > visible.length
      ? `${from + 1} to ${from + visible.length} of ${filtered.length}`
      : undefined;
  return (
    <ListFrame
      theme={theme}
      title={atOthers ? OTHERS : atDelete ? "Delete a saved chat" : "Open a saved chat"}
      typed={query}
      note={many}
      columns={cols}
      rows={rows}
      head={
        refusal !== undefined ? (
          <Text color={rolesOf(theme).text} wrap="wrap">{refusal}</Text>
        ) : told !== undefined ? (
          <Text color={rolesOf(theme).muted} wrap="truncate-end">{told}</Text>
        ) : above !== undefined ? (
          <Text color={rolesOf(theme).muted} wrap="truncate-end">{above}</Text>
        ) : null
      }
      foot={<ChoiceHint theme={theme} {...(countOfRows() === 0 && !isLooking ? { text: query === "" ? PAGE_HINT : " " } : {})} isSearched={listed.length > 0} />}
    >
      {listed.length === 0 ? (
        <Text color={rolesOf(theme).muted}>{atDelete ? "There are no other saved chats." : "There are no saved chats yet."}</Text>
      ) : visible.length === 0 ? (
        <Text color={rolesOf(theme).muted} wrap="truncate-end">{isLooking ? "Looking through what was said …" : foundThere > 0 ? "Nothing found here." : nothingFound(query, insideFrame(cols))}</Text>
      ) : null}
      <Box flexDirection="column" ref={listRef}>
        {visible.map((s, i) => (
          <ListRow
            key={`${folderNameOf(s) ?? ""} ${s.id}`}
            theme={theme}
            isMarked={mark === from + i}
            words={rowTexts[i]?.summary ?? ""}
            more={rowTexts[i]?.more ?? ""}
            typed={query}
          />
        ))}
        {below.map((line, i) => (
          <ListRow key={line} theme={theme} isMarked={mark === filtered.length + i} words={line} more={line === OTHERS && query.length > 0 ? `${foundThere} found` : ""} />
        ))}
      </Box>
      {missing !== undefined ? (
        <Box marginTop={1}>
          <Text color={theme.muted} wrap="wrap">{missing}</Text>
        </Box>
      ) : null}
      {peek !== undefined ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color={rolesOf(theme).muted}>How this chat ends:</Text>
          {peek.loading ? (
            <Text color={rolesOf(theme).dim}>{"loading…"}</Text>
          ) : peek.lines.length === 0 ? (
            <Text color={rolesOf(theme).dim}>Nothing is saved in it yet.</Text>
          ) : (
            peek.lines.map((line, i) => <Text key={`peek-${i}`} color={rolesOf(theme).dim}>{`  ${line}`}</Text>)
          )}
        </Box>
      ) : null}
    </ListFrame>
  );
}
