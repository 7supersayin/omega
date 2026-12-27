import { Box, type DOMElement } from "ink";
import { memo, type ReactNode, type RefObject } from "react";
import { CHAT_START } from "../fullscreen-scroll.js";
import type { TuiMessage, WithTheme } from "../types.js";
import { MessageLine } from "./MessageLine.js";

export interface FullscreenTranscriptProps extends WithTheme {
  /** The messages around what is seen, oldest first. */
  readonly messages: readonly TuiMessage[];
  /** Rows between them and the running answer, which then stands out of sight. */
  readonly gap: number;
  /** Leaves an empty row below the window for the line about newer text, which is painted into the finished picture (scroll-rows.ts). */
  readonly below: boolean;
  /** The window and the line below it: the live block's budget treats it as not-chrome. */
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

/**
 * The scrolling chat of `--fullscreen`. Its region takes whatever rows the fixed-height root has left (flex-basis 0,
 * so it never pushes the composer). The messages and the running answer sit in an ABSOLUTELY positioned column: out of
 * flow, Yoga lays it out at its natural height whatever the window's size, so a message taller than the window loses
 * whole rows at the window's edges instead of being squashed onto fewer rows. `useFullscreenTranscript` puts the column
 * to its place in every layout. Nothing inside the column may clip on its own (`overflow`): Ink applies only the
 * innermost clip. And nothing here may be lower than its content (a fixed height, `flexShrink`): what stands above the
 * window by its own height is not drawn at all, also when its text ran down into the window.
 */
export const FullscreenTranscript = memo(function FullscreenTranscript({ theme, messages, gap, below, regionRef, viewportRef, contentRef, columns, outputMax, plain = false, progressGrouping = true, saysWho = false, isLow = false, begins, start, children }: FullscreenTranscriptProps) {
  // The first picture is not measured yet: the start stands at its place in that one too.
  const isStartAlone = messages.length === 1 && messages[0] === CHAT_START;
  return (
    <Box ref={regionRef} flexDirection="column" flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
      <Box ref={viewportRef} flexDirection="column" flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden" justifyContent={isStartAlone ? "flex-start" : "flex-end"}>
        <Box ref={contentRef} position="absolute" width={columns} flexDirection="column">
          {messages.map((message, index) => (
            <Box key={message.id} flexDirection="column" flexShrink={0}>
              {message === CHAT_START ? start : <MessageLine theme={theme} message={message} columns={columns} fullscreen {...(outputMax !== undefined ? { outputMax } : {})} {...(plain ? { plain: true } : {})} {...(!progressGrouping ? { progressGrouping: false } : {})} {...(saysWho ? { saysWho: true } : {})} {...(isLow ? { isLow: true } : {})} {...(begins?.has(message) === true ? { beginsOmega: true } : {})} {...(messages[index - 1]?.role === "assistant" ? { underAnswer: true } : {})} />}
            </Box>
          ))}
          {gap > 0 ? <Box key="gap" height={gap} flexShrink={0} /> : null}
          <Box key="running-answer" flexDirection="column" flexShrink={0}>{children}</Box>
        </Box>
      </Box>
      {below ? <Box height={1} flexShrink={0} /> : null}
    </Box>
  );
});
