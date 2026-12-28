/**
 * The rows below the message box in the running chat: their one clock, the mark in them, the keys and the clicks. The App passes events in
 * and draws what comes out; `rows-below.ts` knows when the rows come and go.
 *
 * Down leaves the text of the box and marks a row, Up and Down move, Enter opens, Esc goes back to writing and stops nothing. Everything
 * that is typed goes into the message, and the mark goes. The message box and the App both hear every key, in no fixed order, so each key
 * has a number: whoever takes it says so, and the other lets it be.
 */
import type { DOMElement } from "ink";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  type AgentRow,
  boxSays,
  boxSaysOfMarked,
  liveWords,
  rowsKept,
  whoNeedsYou,
} from "./agent-rows.js";
import { type Job, type JobPage, jobsNow } from "./agent-groups.js";
import type { TrayState } from "./background-tray.js";
import { useLiveState } from "./live-state.js";
import { type MotionLevel, subscribeMotion } from "./motion.js";
import { parseMouseEvent } from "./mouse.js";
import { RENEWED_MS, RowsBelow } from "./rows-below.js";
import type { TeamBoards } from "./team-boards.js";
import type { TeamBoardModel } from "./team-rows.js";
import type { TuiMessage } from "./types.js";

/** A screen reader says each row that changes: there the clock goes slower. What is urgent comes at once all the same. */
const CALM_MS = 10_000;

export interface RowKey {
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly return?: boolean;
  readonly escape?: boolean;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

export interface AgentRowsSeams {
  readonly boards: TeamBoards;
  /** Called for each event of an agent, and when the teams of the chat were deleted (use-team-board.ts). */
  readonly heard: { current: () => void };
  readonly gone: { current: () => void };
  readonly tray: TrayState;
  /** The chat that is open now: another one has other jobs. */
  readonly chat: string | undefined;
  readonly messages: readonly TuiMessage[];
  readonly draft: {
    readonly subscribe: (listener: () => void) => () => void;
    readonly read: () => string;
  };
  readonly columns: number;
  readonly rows: number;
  readonly isOwnScreen: boolean;
  /** The rows of the window belong to a question or to a list. */
  readonly isCovered: boolean;
  /** The board in the place of the chat, while it stands there. */
  readonly board: TeamBoardModel | undefined;
  readonly motion: MotionLevel;
  /** `/access on`. */
  readonly isRead: boolean;
}

export interface AgentRowsHandle {
  /** The one picture of all jobs. */
  readonly below: RowsBelow;
  /** Rows to keep below the box now; 0 while there are none. */
  readonly height: number;
  readonly hasRightSide: boolean;
  /** True when the right-side panel actually owns display on a wide window (below-box height is 0). */
  readonly sideOwnsRows: boolean;
  /** Called by RightSide when a full-width screen takes over or releases the right columns. */
  readonly setSideDrawn: (drawn: boolean) => void;
  readonly marked: string | undefined;
  /** The JobPage currently marked by keyboard focus (highlighted in the right side when sideOwnsRows is true). */
  readonly markedOpens: JobPage | undefined;
  /** At the right end of the box: `Down: open one`. */
  readonly says: string | undefined;
  /** In the empty box while a row is marked. */
  readonly saysOfMarked: string | undefined;
  /** Whether the mark stood in the rows when this picture was begun: a card that comes now must not take the next key. */
  readonly hadMark: boolean;
  /** The App says what a row opens and what stands behind the last one, once it knows it. */
  readonly does: RefObject<RowsDo>;
  /** Down out of the box: marks who needs you, else the first row. False when there are no rows. */
  readonly enter: () => boolean;
  /** The App hears a key: true when it was for the rows. */
  readonly takes: (key: RowKey) => boolean;
  /** The message box hears it: true when it is for the rows, or was. */
  readonly ownsKey: (key: RowKey) => boolean;
  /** Before anybody hears a key. */
  readonly keyComes: () => void;
  readonly boxRef: RefObject<DOMElement | null>;
  /** A mouse report; true when it was on one of the rows. */
  readonly clicked: (report: string) => boolean;
  /** What was opened from here is closed: the mark comes back to its row, unless somebody has written meanwhile. */
  readonly cameBack: () => void;
  /** What the live row says while agents of the message work. */
  readonly liveWords: () => string | undefined;
}

export interface RowsDo {
  readonly open: (row: AgentRow) => void;
  /** Down behind the last row. */
  readonly below: () => void;
}

/** The row of a box on the screen, counted from 0. */
function screenRow(node: DOMElement): number {
  let row = 0;
  for (let at: DOMElement | undefined = node; at !== undefined; at = at.parentNode)
    row += at.yogaNode?.getComputedTop() ?? 0;
  return row;
}

/** The words of the person's newest message; a command is none. */
function lastWish(messages: readonly TuiMessage[]): TuiMessage | undefined {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at]!;
    if (
      message.role === "user" &&
      (!message.text.startsWith("/") || message.text.startsWith("/team "))
    )
      return message;
  }
  return undefined;
}

export function useAgentRows(seams: AgentRowsSeams): AgentRowsHandle {
  const latest = useRef(seams);
  latest.current = seams;
  const {
    boards,
    tray,
    chat,
    messages,
    draft,
    columns,
    rows,
    isOwnScreen,
    isCovered,
    board,
    motion,
    isRead,
  } = seams;
  const below = useRef<RowsBelow>(undefined);
  below.current ??= new RowsBelow({
    jobs: (now) => jobsNow(latest.current.boards, latest.current.tray.entries, now),
    isBoxEmpty: () => latest.current.draft.read().trim() === "",
    isBusy: () => latest.current.boards.message !== undefined,
  });
  const store = below.current;

  // The page that is open, as the rows name it: another object only when it is another page.
  const openedPage = useRef<JobPage>(undefined);
  const group =
    board === undefined
      ? undefined
      : store.current().jobs.find(({ open }) => !("task" in open) && open.board === board.startedAt)
          ?.open;
  const wanted = openedPage.current;
  const opened =
    board === undefined
      ? undefined
      : wanted !== undefined && !("task" in wanted) && wanted.board === board.startedAt
        ? wanted
        : group;
  const canShowRightSide = isOwnScreen && !isRead && sideRoom(columns, rows) !== undefined;
  const [sideDrawn, setSideDrawn] = useState(true);
  const hasRightSide = canShowRightSide && sideDrawn;
  const most = rowsKept(rows, isOwnScreen);
  let isChanged = store.resize({ most, hasRightSide, opened });

  const lastChat = useRef(chat);
  if (lastChat.current !== chat && boards.message === undefined) {
    lastChat.current = chat;
    store.forget();
    isChanged = true;
  }
  // In the picture in which the message goes out, not in the one behind it.
  const wish = lastWish(messages);
  const lastSent = useRef(wish?.id);
  if (lastSent.current !== wish?.id) {
    lastSent.current = wish?.id;
    if (wish !== undefined && !wish.id.startsWith("resumed-") && store.sent(wish.text))
      isChanged = true;
  }
  useLayoutEffect(() => {
    if (isChanged) store.tell();
  });

  const isThere = useSyncExternalStore(store.subscribe, store.isThere);
  const dynamicHeight = useSyncExternalStore(store.subscribe, store.height);
  const isRunning = useSyncExternalStore(store.subscribe, store.isRunning);
  useEffect(
    () =>
      subscribeMotion({
        level: motion,
        baseMs: isRead ? CALM_MS : RENEWED_MS,
        essential: true,
        active: isRunning,
        onTick: () => store.tick(),
      }),
    [store, motion, isRead, isRunning],
  );
  // What is urgent does not wait for the clock, and the App is not drawn for it.
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [lookSoon] = useState(() => (): void => {
    // A timer can come a moment too early: then it waits for the rest.
    const look = (): void => {
      const wait = store.look();
      later.current = wait > 0 ? setTimeout(look, wait) : undefined;
    };
    later.current ??= setTimeout(look, 0);
  });
  useLayoutEffect(() => {
    let wasMessage = boards.message !== undefined;
    seams.heard.current = () => {
      const isMessage = boards.message !== undefined;
      // How its teams ended is kept from here on: the next message can come before anything is drawn.
      if (wasMessage && !isMessage) store.tick();
      else lookSoon();
      wasMessage = isMessage;
    };
    seams.gone.current = () => {
      store.forget();
      store.tell();
    };
    return () => clearTimeout(later.current);
  }, [seams.heard, seams.gone, boards, store, lookSoon]);
  // What came out of the last team of a chat that was opened again.
  useEffect(() => {
    if (boards.message === undefined) boards.openedAgain(lookSoon);
  }, [boards, chat, lookSoon]);
  // A command that began or ended, another window.
  useEffect(lookSoon, [lookSoon, tray, boards, most, chat]);
  useEffect(() => {
    store.wrote(draft.read());
    return draft.subscribe(() => store.wrote(draft.read()));
  }, [store, draft.subscribe, draft.read]);

  // ---- The mark and the keys
  const [marked, paintMark, liveMark] = useLiveState<string | undefined>(undefined);
  const hadMark = marked !== undefined;
  const place = useRef(0);
  const keyNo = useRef(0);
  const enteredAt = useRef(-1);
  const takenAt = useRef(-1);
  const cameFrom = useRef<{ readonly id: string; readonly words: string }>(undefined);
  const setMark = (id: string | undefined): void => {
    if (id !== undefined)
      place.current = Math.max(
        0,
        store.rows().findIndex((row) => row.id === id),
      );
    store.mark(id !== undefined);
    paintMark(id);
  };
  const height = isThere && !hasRightSide ? dynamicHeight : 0;
  const hasKeys = isThere && !isCovered && board === undefined;
  if (!hasKeys && marked !== undefined) setMark(undefined);
  const keysAreHere = useRef(hasKeys);
  keysAreHere.current = hasKeys;
  /** The marked row; when it has gone, the one that stands in its place. */
  const markedRow = (): AgentRow | undefined => {
    const id = liveMark();
    if (id === undefined) return undefined;
    const now = store.rows();
    return now.find((row) => row.id === id) ?? now[Math.min(place.current, now.length - 1)];
  };
  const markedId = useSyncExternalStore(store.subscribe, () => markedRow()?.id);
  const markedOpens = useSyncExternalStore(store.subscribe, () => {
    const opens = markedRow()?.opens;
    return opens === undefined || opens === "all" ? undefined : opens;
  });
  const does = useRef<RowsDo>({ open: () => undefined, below: () => undefined });

  const isPlain = ({ ctrl, meta, shift }: RowKey): boolean =>
    ctrl !== true && meta !== true && shift !== true;
  // Ink calls every Esc an Alt key, too.
  const isForRows = (key: RowKey): boolean =>
    key.escape === true ||
    (isPlain(key) && (key.upArrow === true || key.downArrow === true || key.return === true));
  const openRow = (row: AgentRow): void => {
    openedPage.current = row.opens === "all" ? undefined : row.opens;
    does.current.open(row);
  };
  const boxRef = useRef<DOMElement | null>(null);

  const handle = useMemo(() => {
    const enter = (): boolean => {
      if (!keysAreHere.current) return false;
      if (liveMark() !== undefined) return true;
      const now = store.rows();
      const row = whoNeedsYou(now) ?? now[0];
      if (row === undefined) return false;
      enteredAt.current = keyNo.current;
      setMark(row.id);
      return true;
    };
    const takes = (key: RowKey): boolean => {
      if (!keysAreHere.current) return false;
      // The Down that came in here is used up; the box was asked first.
      if (key.downArrow === true && enteredAt.current === keyNo.current) return true;
      const row = markedRow();
      if (row === undefined) return false;
      if (!isForRows(key)) {
        // What is typed goes into the message, and a key with Ctrl does what it always does.
        setMark(undefined);
        return false;
      }
      takenAt.current = keyNo.current;
      const now = store.rows();
      const at = now.indexOf(row);
      if (key.escape === true) setMark(undefined);
      else if (key.upArrow === true) setMark(now[at - 1]?.id);
      else if (key.downArrow === true) {
        const next = now[at + 1];
        setMark(next?.id);
        if (next === undefined) does.current.below();
      } else {
        cameFrom.current = { id: row.id, words: latest.current.draft.read() };
        openRow(row);
      }
      return true;
    };
    return {
      enter,
      takes,
      ownsKey: (key: RowKey): boolean =>
        isForRows(key) &&
        keysAreHere.current &&
        enteredAt.current !== keyNo.current &&
        (liveMark() !== undefined || takenAt.current === keyNo.current),
      keyComes: (): void => {
        keyNo.current += 1;
        store.hand();
      },
      clicked: (report: string): boolean => {
        const node = boxRef.current;
        const at = /^\x1b?\[<(\d+);\d+;(\d+)[Mm]$/u.exec(report);
        if (node === null || at === null) return false;
        store.hand();
        // The wheel is for the chat, wherever the pointer is.
        if (Number(at[1]) >= 64) return false;
        const line = Number(at[2]) - 1 - screenRow(node);
        if (line < 0 || line >= (node.yogaNode?.getComputedHeight() ?? 0)) return false;
        const row = store.rows()[line];
        const event = parseMouseEvent(report);
        if (row !== undefined && event?.kind === "click" && event.button === "left") {
          cameFrom.current = undefined;
          openRow(row);
        }
        return true;
      },
      cameBack: (): void => {
        const from = cameFrom.current;
        cameFrom.current = undefined;
        openedPage.current = undefined;
        if (from === undefined || from.words !== latest.current.draft.read()) return;
        if (store.rows().some(({ id }) => id === from.id)) setMark(from.id);
      },
      liveWords: (): string | undefined => {
        const { message } = latest.current.boards;
        if (message === undefined) return undefined;
        const ofMessage = (jobs: readonly Job[]): readonly Job[] =>
          jobs.filter(({ open }) => !("task" in open) && open.board === message.startedAt);
        const shown = ofMessage(store.current().jobs);
        // A team that has just begun is not in the picture yet: these words come before the rows, and must not change with them.
        const jobs =
          shown.length > 0
            ? shown
            : ofMessage(
                jobsNow(latest.current.boards, latest.current.tray.entries, Date.now()).jobs,
              );
        return liveWords(jobs, store.at(), latest.current.columns);
      },
    };
    // Everything in it is read through what stays the same object.
  }, [store]);

  const says = useSyncExternalStore(store.subscribe, () =>
    store.rows().length === 0 ? undefined : boxSays(store.rows(), hasRightSide),
  );
  const saysOfMarked = useSyncExternalStore(store.subscribe, () => {
    const row = markedRow();
    return row === undefined ? undefined : boxSaysOfMarked(row);
  });
  return {
    ...handle,
    below: store,
    height,
    hasRightSide: canShowRightSide,
    sideOwnsRows: hasRightSide,
    setSideDrawn,
    hadMark,
    marked: hasKeys ? markedId : undefined,
    markedOpens: hasKeys ? markedOpens : undefined,
    says: hasKeys ? says : undefined,
    saysOfMarked: hasKeys ? saysOfMarked : undefined,
    does,
    boxRef,
  };
}
import { sideRoom } from "./right-side.js";
