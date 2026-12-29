import { type DOMElement, measureElement } from "ink";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { cellWidth } from "../cell-width.js";
import { MIN_LIVE_BLOCK_ROWS } from "./live-viewport.js";
import type { TuiMessage } from "./types.js";

type Box = RefObject<DOMElement | null>;
const heightOf = ({ current }: Box): number =>
  current === null ? 0 : measureElement(current).height;

/** The rows that a text takes at the least. */
const rowsOf = (text: string, width: number): number =>
  text
    .split("\n")
    .reduce((sum, row) => sum + Math.max(1, Math.ceil(cellWidth(row) / Math.max(1, width))), 0);

/** The last question of the person, and how many printed rows have to go until it is no longer to be seen. */
export function questionAbove(
  messages: readonly TuiMessage[],
  width: number,
): { readonly text: string; readonly rows: number } | undefined {
  const at = messages.reduce((last, { role, delivery }, index) => (role === "user" && delivery !== "waiting" && delivery !== "restored" && delivery !== "refused" ? index : last), -1);
  const question = messages[at];
  if (question === undefined) return undefined;
  const since = messages
    .slice(at + 1)
    .filter(({ role, text }) => role === "assistant" && text !== "")
    .reduce((sum, { text }) => sum + 1 + rowsOf(text, width), 0);
  return { text: question.text, rows: since + rowsOf(question.text, width) };
}

/**
 * A list that is opened while Omega works stands over the last printed rows (use-over-the-chat.ts), and one of them is the question that it
 * works on. When that is covered it is said in one row above the running answer. The answer keeps the height that it had when the list came,
 * so that nothing above the list moves while it is read.
 */
export function useQuestionUnderList(input: {
  readonly isOpen: boolean;
  readonly root: Box;
  readonly live: Box;
  /** The printed rows down to the question. */
  readonly rows: number;
  /** The commands under a "/" stand over the chat, too, and are gone when their list comes: their rows do not count. */
  readonly hasMenu: () => boolean;
}): { readonly isCovered: boolean; readonly liveRows: number } {
  /** Everything but the running answer. The answer grows without the App, so its height is read when the list is drawn for the first time. */
  const others = useRef(0);
  const before = useRef<{ readonly root: number; readonly live: number } | undefined>(undefined);
  if (!input.isOpen) before.current = undefined;
  else if (before.current === undefined) {
    const live = heightOf(input.live);
    before.current = { root: others.current + live, live };
  }
  const [isCovered, setCovered] = useState(false);
  useLayoutEffect(() => {
    const was = before.current;
    if (was === undefined && !input.hasMenu())
      others.current = heightOf(input.root) - heightOf(input.live);
    // Its own row makes the list higher, so once it stands there it stays until the list closes.
    const now =
      was !== undefined &&
      (isCovered || heightOf(input.root) - was.root >= Math.max(1, input.rows));
    if (now !== isCovered) setCovered(now);
  });
  return {
    isCovered: isCovered && input.isOpen,
    liveRows: Math.max(MIN_LIVE_BLOCK_ROWS, before.current?.live ?? Number.POSITIVE_INFINITY),
  };
}
