import { useCallback, useEffect, useRef, useState } from "react";
import type { RewindPoint } from "../rewind-list.js";

/** Said while the last message stands in the box again. Nothing of the chat is gone yet: only Enter takes the old one out. */
export const CHANGES_LAST = "Enter replaces your last message · Esc leaves it";

const SENT_WITHIN_MS = 100;

export interface ChangeLast {
  /** The sentence, while the box holds the last message to change it. */
  readonly said: string | undefined;
  /** Esc twice: this message stands in the box now. */
  readonly begin: (message: RewindPoint) => void;
  /** The box is sent: the message whose place it takes, if any. */
  readonly take: () => RewindPoint | undefined;
}

/**
 * Esc twice brings the last message back into the box, to say it differently. What is sent from there takes the place of the old one
 * and its answer. An emptied box ends that, and so does another line that Up fetched (`isEarlier`): what stands there then is a new message.
 */
export function useChangeLast(
  draft: {
    readonly read: () => string;
    readonly subscribe: (listener: () => void) => () => void;
  },
  isEarlier: (text: string) => boolean,
): ChangeLast {
  const message = useRef<RewindPoint | undefined>(undefined);
  const [isOn, setIsOn] = useState(false);
  const emptied = useRef<NodeJS.Timeout | undefined>(undefined);
  const earlier = useRef(isEarlier);
  earlier.current = isEarlier;
  const take = useCallback((): RewindPoint | undefined => {
    clearTimeout(emptied.current);
    emptied.current = undefined;
    const taken = message.current;
    message.current = undefined;
    setIsOn(false);
    return taken;
  }, []);
  const begin = useCallback((next: RewindPoint): void => {
    clearTimeout(emptied.current);
    emptied.current = undefined;
    message.current = next;
    setIsOn(true);
  }, []);
  useEffect(() => {
    if (!isOn) return undefined;
    return draft.subscribe(() => {
      const text = draft.read();
      const wasEmptied = emptied.current !== undefined;
      clearTimeout(emptied.current);
      emptied.current = undefined;
      // Enter empties the box too, just before it is sent.
      if (text === "") emptied.current = setTimeout(take, SENT_WITHIN_MS);
      else if (wasEmptied || (text !== message.current?.text && earlier.current(text))) take();
    });
  }, [isOn, draft, take]);
  useEffect(() => () => clearTimeout(emptied.current), []);
  return { said: isOn ? CHANGES_LAST : undefined, begin, take };
}
