/**
 * The hardware cursor option: keep the terminal's own cursor visible at the composer's insertion
 * point, so a screen magnifier or reader that follows the cursor tracks what is typed. Ink hides the
 * cursor while it draws; `useCursor` shows it at a position relative to the top-left corner of Ink's
 * live output. This module turns a laid-out element into that position.
 *
 * The position is read from the Yoga layout of the composer row that holds the caret: its absolute
 * offset (the sum of each ancestor's computed left/top up to the root) plus the display width of
 * the text before the caret.
 */

export interface CursorOrigin {
  readonly x: number;
  readonly y: number;
}

/** The parts of an Ink DOM element this module reads. */
export interface LayoutNodeLike {
  readonly yogaNode?: { getComputedLeft(): number; getComputedTop(): number; getComputedHeight?(): number } | undefined;
  readonly parentNode?: LayoutNodeLike | null | undefined;
}

/**
 * The element's top-left corner in Ink's output, or undefined when it has no layout yet (before the
 * first frame, or after it was unmounted).
 */
export function absoluteLayoutOrigin(
  node: LayoutNodeLike | null | undefined,
): CursorOrigin | undefined {
  if (node === null || node === undefined || node.yogaNode === undefined) return undefined;
  let x = 0;
  let y = 0;
  for (
    let current: LayoutNodeLike | null | undefined = node;
    current !== null && current !== undefined;
    current = current.parentNode
  ) {
    const yoga = current.yogaNode;
    if (yoga === undefined) continue;
    const left = yoga.getComputedLeft();
    const top = yoga.getComputedTop();
    if (!Number.isFinite(left) || !Number.isFinite(top)) return undefined;
    x += left;
    y += top;
  }
  return { x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) };
}

/**
 * Whether an element is on the screen of a window with `rows` rows: the terminal shows the END of Ink's
 * output, so what stands too far above it is cut off. True when the window's height is not known.
 */
export function laidOutOnScreen(
  node: LayoutNodeLike | null | undefined,
  rows: number | undefined,
): boolean {
  if (rows === undefined) return true;
  let top = 0;
  let height: number | undefined;
  const own = node?.yogaNode?.getComputedHeight?.() ?? 0;
  for (let current = node; current !== null && current !== undefined; current = current.parentNode) {
    top += current.yogaNode?.getComputedTop() ?? 0;
    height = current.yogaNode?.getComputedHeight?.() ?? height;
  }
  return height !== undefined && top >= 0 && top + own <= height && height - top < rows;
}

/**
 * The cursor as a thin bar between two letters, and as the person has it in their shell. The NUL ends the word for a stream that holds
 * back letters at the end of a write (output-mask-stream.ts), and no terminal does anything with it: the cursor stays where the last frame
 * has put it, also when nothing is drawn after this.
 */
export const CURSOR_AS_BAR = "\x1b[6 q\0";
export const CURSOR_AS_IT_WAS = "\x1b[0 q\0";

/**
 * A place that is worked out when it is read, `column` cells and `row` rows from the corner of an element. Ink reads it while it writes
 * a frame, and then the element stands where that frame has it.
 */
export function cursorPlace(
  element: () => LayoutNodeLike | null | undefined,
  column: number,
  row: number,
): CursorOrigin {
  let last: CursorOrigin = { x: 0, y: 0 };
  const now = (): CursorOrigin => (last = absoluteLayoutOrigin(element()) ?? last);
  return {
    get x() {
      return now().x + column;
    },
    get y() {
      return now().y + row;
    },
  };
}
