import { useCursor, useStdout, type DOMElement } from "ink";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { CURSOR_AS_BAR, CURSOR_AS_IT_WAS, cursorPlace } from "../hardware-cursor.js";

/** The shell had the cursor as it was, so it becomes a bar again when the chat is back. One listener, however many boxes there are. */
const bars = new Set<() => void>();
const backFromShell = (): void => {
  for (const asBar of bars) asBar();
};

export interface HardwareCursorProps {
  /** What holds the rows of the message. It stays the same element while the cursor goes from row to row. */
  readonly anchor: RefObject<DOMElement | null>;
  /** Display cells from its left edge to the insertion point. */
  readonly column: number;
  /** Rows from its upper edge to the insertion point. */
  readonly row?: number;
  /** Set to true while the cursor is shown here. */
  readonly shownRef?: RefObject<boolean> | undefined;
}

/**
 * Shows the terminal's own cursor at the composer's insertion point, as a thin bar. Ink asks for the place when it writes a frame, after
 * the frame is laid out: so the cursor is never written where the frame before had it. Unmounting hides it again.
 */
export function HardwareCursor({ anchor, column, row = 0, shownRef }: HardwareCursorProps): null {
  const { setCursorPosition } = useCursor();
  const { stdout } = useStdout();
  // The element is there from the second drawing on.
  const [isLaidOut, setIsLaidOut] = useState(false);
  setCursorPosition(isLaidOut ? cursorPlace(() => anchor.current, column, row) : undefined);
  useLayoutEffect(() => {
    if (!isLaidOut && anchor.current !== null) setIsLaidOut(true);
    if (shownRef === undefined) return;
    shownRef.current = isLaidOut;
    return () => {
      shownRef.current = false;
    };
  });
  // An element that comes with this one, and stands behind it, is there only now. Nothing else may be drawn before the next key.
  useEffect(() => {
    if (!isLaidOut && anchor.current !== null) setIsLaidOut(true);
  });
  // A window of another size brings another element. The frame that came with it was written before it was known here, with the cursor in the
  // corner of the window: one more frame puts it to its place.
  const placedIn = useRef<DOMElement | null>(null);
  const [, placeAgain] = useState(0);
  useEffect(() => {
    if (anchor.current === null || anchor.current === placedIn.current) return;
    if (placedIn.current !== null) placeAgain((count) => count + 1);
    placedIn.current = anchor.current;
  });
  useEffect(() => {
    if (stdout?.isTTY !== true) return undefined;
    const asBar = (): void => void stdout.write(CURSOR_AS_BAR);
    asBar();
    if (bars.size === 0) process.on("SIGCONT", backFromShell);
    bars.add(asBar);
    return () => {
      bars.delete(asBar);
      if (bars.size === 0) process.off("SIGCONT", backFromShell);
      stdout.write(CURSOR_AS_IT_WAS);
    };
  }, [stdout]);
  return null;
}
