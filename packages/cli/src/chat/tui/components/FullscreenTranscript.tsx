import { Box, type DOMElement, Text } from "ink";
import { memo, type ReactNode, type RefObject, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { cellWidth } from "../../cell-width.js";
import { CHAT_START } from "../fullscreen-scroll.js";
import type { MouseButtonEvent } from "../mouse.js";
import { insideMargins, surfaceEdge, surfaceWidth } from "../page.js";
import { rolesOf } from "../theme.js";
import type { TuiMessage, WithTheme } from "../types.js";
import { toneColour } from "./surface/Words.js";
import { hasNoRow, isPlainNotice, MessageLine } from "./MessageLine.js";

export interface FullscreenTranscriptProps extends WithTheme {
  /** The messages around what is seen, oldest first. */
  readonly messages: readonly TuiMessage[];
  /** Rows between them and the running answer, which then stands out of sight. */
  readonly gap: number;
  /** The box around the window: the live block's budget treats it as not-chrome. */
  readonly regionRef: RefObject<DOMElement | null>;
  /** The window (its measured height is the page size). */
  readonly viewportRef: RefObject<DOMElement | null>;
  /** The column in the window (every message is measured through it). */
  readonly contentRef: RefObject<DOMElement | null>;
  readonly columns: number;
  /** Max tool-output lines per card (verbose mode passes a large value). */
  readonly outputMax?: number;
  /** Render assistant replies as raw plain text (`--plain`). */
  readonly plain?: boolean;
  readonly progressGrouping?: boolean;
  /** `/access on`: who speaks is said in words. */
  readonly saysWho?: boolean;
  /** The window has few rows. */
  readonly isLow?: boolean;
  /** The messages above which the name of Omega stands, found in the whole chat: here is only a part of it. */
  readonly begins?: ReadonlySet<TuiMessage> | undefined;
  /** The star and the first words, in the place of `CHAT_START`. */
  readonly start?: ReactNode;
  /** The answer that is being written. */
  readonly children?: ReactNode;
}

/** Two quiet sentences after each other are one block. What draws no row between them does not part them. */
function followsNotice(messages: readonly TuiMessage[], index: number): boolean {
  if (messages[index]!.role !== "system" || !isPlainNotice(messages[index]!)) return false;
  let before = index - 1;
  while (before >= 0 && messages[before] !== CHAT_START && hasNoRow(messages[before]!)) before -= 1;
  return before >= 0 && messages[before] !== CHAT_START && isPlainNotice(messages[before]!);
}

/**
 * The scrolling chat of `--fullscreen`. Its region takes whatever rows the fixed-height root has left (flex-basis 0,
 * so it never pushes the composer). The messages and the running answer sit in an ABSOLUTELY positioned column: out of
 * flow, Yoga lays it out at its natural height whatever the window's size, so a message taller than the window loses
 * whole rows at the window's edges instead of being squashed onto fewer rows. `useFullscreenTranscript` puts the column
 * to its place in every layout. Nothing inside the column may clip on its own (`overflow`): Ink applies only the
 * innermost clip. And nothing here may be lower than its content (a fixed height, `flexShrink`): what stands above the
 * window by its own height is not drawn at all, also when its text ran down into the window.
 */
export const FullscreenTranscript = memo(function FullscreenTranscript({ theme, messages, gap, regionRef, viewportRef, contentRef, columns, outputMax, plain = false, progressGrouping = true, saysWho = false, isLow = false, begins, start, children }: FullscreenTranscriptProps) {
  // The first picture is not measured yet: the start stands at its place in that one too.
  const isStartAlone = messages.length === 1 && messages[0] === CHAT_START;
  return (
    <Box ref={regionRef} flexDirection="column" flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
      <Box ref={viewportRef} flexDirection="column" flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden" justifyContent={isStartAlone ? "flex-start" : "flex-end"}>
        <Box ref={contentRef} position="absolute" width={columns} flexDirection="column">
          {messages.map((message, index) => (
            <Box key={message.id} flexDirection="column" flexShrink={0}>
              {message === CHAT_START ? start : <MessageLine theme={theme} message={message} columns={columns} fullscreen {...(outputMax !== undefined ? { outputMax } : {})} {...(plain ? { plain: true } : {})} {...(!progressGrouping ? { progressGrouping: false } : {})} {...(saysWho ? { saysWho: true } : {})} {...(isLow ? { isLow: true } : {})} {...(begins?.has(message) === true ? { beginsOmega: true } : {})} {...(messages[index - 1]?.role === "assistant" ? { underAnswer: true } : {})} {...(followsNotice(messages, index) ? { underNotice: true } : {})} />}
            </Box>
          ))}
          {gap > 0 ? <Box key="gap" height={gap} flexShrink={0} /> : null}
          <Box key="running-answer" flexDirection="column" flexShrink={0}>{children}</Box>
        </Box>
      </Box>
    </Box>
  );
});

/** Asked with every button of the mouse: true when it was for the pill. */
export interface JumpPill {
  readonly clicked: (event: MouseButtonEvent) => boolean;
}

export interface JumpToBottomProps extends WithTheme {
  /** The chat does not follow its newest row. There is no pill at the newest row. */
  readonly isUp: boolean;
  /**
   * The window and the column in it. The chat also stands still while somebody marks its last rows, and then nothing is out of sight: with
   * these two the finished layout says whether anything is.
   */
  readonly viewportRef?: RefObject<DOMElement | null> | undefined;
  readonly contentRef?: RefObject<DOMElement | null> | undefined;
  /** The messages in that column up to the newest one; undefined while the newest one is not in it. */
  readonly drawn?: readonly TuiMessage[] | undefined;
  /** How many things were said in the chat. More than when its newest row was seen last means that something came below. */
  readonly said: number;
  /**
   * Whether an answer is being written, for a chat whose running text is not in what it draws. That it grows is no news; that it is finished
   * is, unless it is the one that somebody reads.
   */
  readonly writing?: { readonly subscribe: (listener: () => void) => () => void; readonly isOn: () => boolean } | undefined;
  readonly columns: number;
  readonly onScrollToBottom: () => void;
  readonly pillRef?: RefObject<JumpPill | null> | undefined;
}

const NOBODY_WRITES = { subscribe: () => () => {}, isOn: () => false };

/** The words of the pill, the longest that have room. */
export function jumpWords(hasNew: boolean, room: number): string {
  const forms = hasNew
    ? ["\u2193 New messages \u00b7 Jump to bottom (End)", "\u2193 New messages (End)", "\u2193 New"]
    : ["\u2193 Jump to bottom (End)", "\u2193 Bottom (End)", "\u2193 End"];
  return forms.find((words) => cellWidth(words) <= room) ?? forms.at(-1)!;
}

/** The cells of a box on the screen, counted from 0. */
function cellsOf(node: DOMElement): { readonly row: number; readonly column: number; readonly width: number } {
  let [row, column] = [0, 0];
  for (let at: DOMElement | undefined = node; at !== undefined; at = at.parentNode) {
    row += at.yogaNode?.getComputedTop() ?? 0;
    column += at.yogaNode?.getComputedLeft() ?? 0;
  }
  return { row, column, width: node.yogaNode?.getComputedWidth() ?? 0 };
}

/** Whether rows of the column stand below the window, as it was laid out last; undefined while that is not known. */
function hidesRows(window: DOMElement | null | undefined, column: DOMElement | null | undefined): boolean | undefined {
  if (window?.yogaNode === undefined || column?.yogaNode === undefined) return undefined;
  return column.yogaNode.getComputedTop() + column.yogaNode.getComputedHeight() > window.yogaNode.getComputedHeight();
}

/** Whether a row of what was said last stands in the window or above it. */
function showsNewest(window: DOMElement | null | undefined, column: DOMElement | null | undefined, drawn: readonly TuiMessage[]): boolean {
  const at = drawn.map(({ role }) => role === "user" || role === "assistant").lastIndexOf(true);
  const box = column?.childNodes.filter((node) => node.nodeName === "ink-box")[at];
  if (window?.yogaNode === undefined || column?.yogaNode === undefined || box?.yogaNode === undefined) return false;
  return column.yogaNode.getComputedTop() + box.yogaNode.getComputedTop() < window.yogaNode.getComputedHeight();
}

/**
 * The way back to the newest row while one reads further up: one line in the empty row between the chat and the message box. It takes no row
 * of its own, so nothing moves when it comes or goes, and it covers no word. A click on it goes there, as End does.
 */
export const JumpToBottom = memo(function JumpToBottom({ theme, isUp, said, writing = NOBODY_WRITES, columns, onScrollToBottom, pillRef, viewportRef, contentRef, drawn }: JumpToBottomProps) {
  // An answer goes one step when it begins and one when it is finished.
  const newest = 2 * said + (useSyncExternalStore(writing.subscribe, writing.isOn) ? 1 : 0);
  /** As far as somebody has seen it. */
  const seen = useRef(newest);
  // Ink has laid out a commit before its effects run, so this is the picture that is painted next.
  const [pill, setPill] = useState<"none" | "back" | "new">("none");
  useLayoutEffect(() => {
    const [window, column] = [viewportRef?.current, contentRef?.current];
    const hides = hidesRows(window, column) ?? isUp;
    // Whoever saw how it was written and reads it now knows it. One that came whole below the window of somebody at the top is not seen yet.
    const isRead = newest === 2 * said && seen.current === newest - 1 && drawn !== undefined && showsNewest(window, column, drawn);
    if (!hides || isRead) seen.current = newest;
    setPill(!isUp || !hides ? "none" : seen.current === newest ? "back" : "new");
  });
  const box = useRef<DOMElement | null>(null);
  const isPressed = useRef(false);
  useImperativeHandle(pillRef, () => ({
    clicked: ({ kind, button, row, col }) => {
      const at = box.current === null ? undefined : cellsOf(box.current);
      const isOnIt = at !== undefined && row - 1 === at.row && col - 1 >= at.column && col - 1 < at.column + at.width;
      if (kind === "press") return (isPressed.current = isOnIt && button === "left");
      if (!isPressed.current) return false;
      if (kind !== "drag") {
        isPressed.current = false;
        if (isOnIt) onScrollToBottom();
      }
      return true;
    },
  }), [onScrollToBottom]);
  if (!isUp || pill === "none") return null;
  const hasNew = pill === "new";
  const { raised } = rolesOf(theme);
  const words = ` ${jumpWords(hasNew, insideMargins(columns) - 2)} `;
  const before = surfaceEdge(columns) + Math.max(0, (surfaceWidth(columns) - cellWidth(words)) >> 1);
  return (
    <Box height={0} flexShrink={0}>
      <Box ref={box} position="absolute" marginLeft={before} width={cellWidth(words)}>
        <Text
          wrap="truncate-end"
          bold={hasNew}
          color={toneColour(theme, hasNew ? "accent" : "text", raised === undefined ? undefined : "raised")}
          {...(raised === undefined ? {} : { backgroundColor: raised })}
        >
          {words}
        </Text>
      </Box>
    </Box>
  );
});
