/**
 * The keys of the last chats on the first screen (components/LastChats.tsx). Down in the empty message box marks the first one, Enter opens
 * the marked one, Esc and everything that is typed gives the keys back to the box. After the last row Down leads to the list that it opens
 * everywhere else.
 */
import { useRef } from "react";
import { useLiveState } from "./live-state.js";
import type { ChatsInCard } from "./last-chats-card.js";

interface CardKey {
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly return?: boolean;
  readonly escape?: boolean;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

export interface LastChatsKeys {
  /** The marked row; undefined while the box has the keys. */
  readonly marked: number | undefined;
  /** The card takes this key, and nobody else may. `isBoxEmpty`: nothing is written, and no list of the box is open. */
  readonly takes: (key: CardKey, isBoxEmpty: boolean) => boolean;
  /** Down in the box is for the card: the list that it opens elsewhere stays closed. */
  readonly ownsDown: () => boolean;
}

export function useLastChatsKeys({
  card,
  onOpen,
  onAll,
  onBelow,
}: {
  /** What stands on the screen now; undefined while there is no card. */
  readonly card: ChatsInCard | undefined;
  readonly onOpen: (id: string) => void;
  readonly onAll: () => void;
  /** Down on the last row. */
  readonly onBelow: () => void;
}): LastChatsKeys {
  const [marked, setMarked, liveMarked] = useLiveState<number | undefined>(undefined);
  const shown = useRef(card);
  shown.current = card;
  if (card === undefined && marked !== undefined) setMarked(undefined);
  const takes: LastChatsKeys["takes"] = (key, isBoxEmpty) => {
    const now = shown.current;
    if (now === undefined) return false;
    const at = liveMarked();
    const isPlain = key.ctrl !== true && key.meta !== true && key.shift !== true;
    if (at === undefined) {
      if (!isPlain || key.downArrow !== true || !isBoxEmpty) return false;
      setMarked(0);
      return true;
    }
    const last = now.chats.length;
    if (isPlain && key.upArrow === true) setMarked(at === 0 ? undefined : at - 1);
    else if (isPlain && key.downArrow === true) {
      setMarked(at >= last ? undefined : at + 1);
      if (at >= last) onBelow();
    } else if (isPlain && key.return === true) {
      setMarked(undefined);
      if (at >= last) onAll();
      else onOpen(now.chats[at]!.id);
    } else {
      setMarked(undefined);
      // What is typed goes into the box, and a key with Ctrl does what it always does.
      return key.escape === true;
    }
    return true;
  };
  return {
    marked: card === undefined ? undefined : marked,
    takes,
    ownsDown: () => shown.current !== undefined,
  };
}
