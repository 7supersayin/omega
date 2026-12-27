// The two rows a person has while reading further up in a chat, as in the terminal: at the top the message that the text on screen
// answers (a click goes to it), at the bottom how much is newer (a click or Esc goes to the newest line). Each row reads the
// scroller itself and draws only itself again: the messages are not drawn anew while one scrolls. With the newest line in view,
// and that message too, neither is there.

import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type RefObject,
} from "react";
import { keysReach } from "../app/modal-stack.js";

/** Reads `read` now, after each scroll and whenever the chat grows, once a frame at most; `undefined` draws nothing. */
function useRead<T extends string | number>(
  scroller: RefObject<HTMLElement>,
  column: RefObject<HTMLElement>,
  read: (at: HTMLElement) => T | undefined,
): T | undefined {
  const [value, setValue] = useState<T>();
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const at = scroller.current;
    if (at === null || column.current === null) return undefined;
    let frame = 0;
    const look = () => {
      frame = 0;
      setValue(latest.current(at));
    };
    const soon = () => {
      if (frame === 0) frame = requestAnimationFrame(look);
    };
    at.addEventListener("scroll", soon, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(soon);
    observer?.observe(column.current);
    observer?.observe(at);
    return () => {
      at.removeEventListener("scroll", soon);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scroller, column]);
  return value;
}

export interface ReadingRowProps {
  readonly scroller: RefObject<HTMLElement>;
  /** What scrolls in it. */
  readonly column: RefObject<HTMLElement>;
}

/** How high the row at the top is; under it 12 px of the page. */
const ROW_PX = 38;
/** A click on a row leaves the keys where they are: in the box, as a rule. */
const keepKeys = (event: MouseEvent) => event.preventDefault();

const messagesOf = (column: HTMLElement | null) => [
  ...(column?.querySelectorAll<HTMLElement>('[data-role="user"]') ?? []),
];

/** The row at the top: the person's message above the text one reads, once the whole of it is out of sight. */
export function StuckMessage({ scroller, column }: ReadingRowProps): ReactElement {
  const turn = useRead(scroller, column, (at) => {
    const top = at.getBoundingClientRect().top;
    // The next one that comes up to the row takes its place: first itself, then, out of sight, its row.
    const above = messagesOf(column.current)
      .filter((item) => item.getBoundingClientRect().top < top + ROW_PX)
      .at(-1);
    const words = above?.querySelector("[data-testid=chat-text]");
    return words != null && words.getBoundingClientRect().bottom <= top + 4
      ? above!.dataset["turn"]
      : undefined;
  });
  const message =
    turn === undefined
      ? undefined
      : messagesOf(column.current).find((item) => item.dataset["turn"] === turn);
  const words = message?.querySelector<HTMLElement>("[data-testid=chat-text]");
  const go = () => {
    const at = scroller.current;
    if (at === null || message === undefined) return;
    // Below the row of the message before it.
    at.scrollTop +=
      message.getBoundingClientRect().top - at.getBoundingClientRect().top - ROW_PX - 12;
  };
  return (
    <div className="chat-top">
      {words != null && (
        // It repeats a message that is in the list, so it is no second one to somebody who hears the page.
        <button
          type="button"
          className="chat-stuck"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="chat-stuck"
          data-who={words.dataset["who"]}
          onMouseDown={keepKeys}
          onClick={go}
        >
          <span className="chat-stuck-words">{words.textContent}</span>
          <span className="chat-row-hint">click: go to it</span>
        </button>
      )}
    </div>
  );
}

/** How high one line of the chat is. */
const LINE_PX = 24;

/** The row at the bottom: how many lines are newer than what is on screen, and the way to them. */
export function NewerLines({
  scroller,
  column,
  working,
  onNewest,
}: ReadingRowProps & { readonly working: boolean; readonly onNewest: () => void }): ReactElement {
  const lines = useRead(scroller, column, (at) => {
    const hidden = Math.floor((at.scrollHeight - at.scrollTop - at.clientHeight) / LINE_PX);
    return hidden < 2 ? undefined : hidden;
  });
  const go = useRef(onNewest);
  go.current = onNewest;
  const shown = lines !== undefined;
  useEffect(() => {
    if (!shown) return undefined;
    // After whatever is open over the chat or beside it: a menu, a sheet, a drawer or a field on a card takes its own Esc first.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !keysReach())
        return;
      if (
        document.querySelector('.drawer, [role="menu"], [role="listbox"], [role="dialog"]') !== null
      )
        return;
      event.preventDefault();
      go.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown]);
  return (
    <div className="chat-low">
      {lines !== undefined && (
        <button
          type="button"
          className="chat-newer"
          tabIndex={-1}
          data-testid="chat-newer"
          onMouseDown={keepKeys}
          onClick={onNewest}
        >
          <span>{working ? "Newer text below" : `${lines} newer lines below`}</span>
          <span className="chat-row-hint">
            <kbd>click</kbd> or <kbd>Esc</kbd>: go to the newest line
          </span>
        </button>
      )}
    </div>
  );
}
