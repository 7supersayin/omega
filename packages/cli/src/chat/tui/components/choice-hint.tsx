/**
 * The one hint of every screen that is chosen from, and the mark of its chosen line. Up and Down move, Enter takes the marked line, Esc
 * goes back: that is enough everywhere, so it is said in one way and at most once on a screen. Keys that people know from before still
 * work; they stand on `/keys` and in no hint.
 */
import { Text } from "ink";
import { createContext, useContext } from "react";
import { cellWidth } from "../../cell-width.js";
import type { WithTheme } from "../types.js";
import { HintRow } from "./surface/HintRow.js";
import { usePlace } from "./surface/place.js";

/** Below a list, a menu, a card or a board. */
export const CHOICE_HINT = "Enter chooses · Esc back";

/** Above the message box while it holds a command that takes words. */
export const SEND_HINT = "Enter sends · Esc back";

/** Below a field that is typed or pasted into. */
export const FIELD_HINT = "Enter saves · Esc back";

/** Below a page that is read. */
export const PAGE_HINT = "Esc back";

/** Below the lines of a list that does not fit: how many it has besides the ones on the screen, and what brings one there. */
export const moreInList = (count: number, how = "type a name"): string => `${count} more · ${how} to find one`;

/** In front of the chosen line. Seen without colour too; as wide as {@link UNMARKED}. */
export const MARKED = "❯ ";
export const UNMARKED = "  ";

export const markOf = (isChosen: boolean): string => (isChosen ? MARKED : UNMARKED);

/** Inside a {@link import("./surface/ListCard.js").ListCard} the row of the keys names all that work there. */
export const InListKeys = createContext(false);

const MOVES = "Up and Down choose";
/** Left and Right, in a list with groups. */
export const GROUPS_HINT = "Left and Right: groups";
export const SEARCH_HINT = "Type to search";
/** What a narrow window leaves out, in this order. */
const FIRST_TO_GO = [MOVES, SEARCH_HINT, GROUPS_HINT];

/** The keys of a list in their fixed order: moving, the groups, Enter, typing, Esc. */
export function keysOfList(text: string, room: number, isSearched = false): readonly string[] {
  const said = text.split(" · ");
  const takes = said.findIndex((key) => key.startsWith("Enter "));
  // A screen that names one of them itself has it once.
  const keys = [...new Set([
    ...(takes >= 0 && said[takes] === "Enter chooses" ? [MOVES] : []),
    ...said.flatMap((key) => (key === "Esc back" && isSearched ? [SEARCH_HINT, key] : [key])),
  ])];
  for (const least of FIRST_TO_GO)
    if (cellWidth(keys.join(" · ")) > room && keys.includes(least)) keys.splice(keys.indexOf(least), 1);
  return keys;
}

/**
 * {@link CHOICE_HINT} as a line of its own. `text` only where the screen has no line to choose, such as a page that is read.
 * `isSearched`: typed letters look for a line.
 */
export function ChoiceHint({
  theme,
  text = CHOICE_HINT,
  isSearched = false,
}: WithTheme & { readonly text?: string; readonly isSearched?: boolean }) {
  const place = usePlace(undefined);
  if (useContext(InListKeys))
    return <HintRow theme={theme} hints={keysOfList(text, place.width - 2 * place.pad, isSearched)} />;
  return (
    <Text color={theme.dim} wrap="truncate-end">
      {text}
    </Text>
  );
}
