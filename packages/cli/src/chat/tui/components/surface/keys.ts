/**
 * The last row of everything that has the keys, in one order: moving, the groups, Enter, typing, Esc. Each screen says only what differs: the
 * word behind Enter, and what Esc leads to. A row that is too long goes on in the next one, broken between two keys.
 */
import { cellWidth } from "../../../cell-width.js";

export interface KeysOfCard {
  /** False on a page without anything to choose. */
  readonly moves?: boolean;
  /** Left and Right go to the next group. */
  readonly hasGroups?: boolean;
  /**
   * What Enter does: `chooses` for things to do, commands and settings, `opens` for chats and pages, `adds it` for a file for the message,
   * `answers` in a question, `saves` in a field, or with a colon `: on or off`.
   */
  readonly enter?: string | undefined;
  /** Typed letters search. */
  readonly isSearched?: boolean;
  /** `back`, `denies`, or with a colon the answer that it gives: `: no`, `: answer later`. */
  readonly esc?: string | undefined;
  /** Omega works, so the first Esc only closes this. */
  readonly isWorking?: boolean;
  /** A question of permission: its last row stands there letter by letter as it always did. */
  readonly isPermission?: boolean;
}

const [MOVE, MOVE_IN_PERMISSION] = ["Up and Down move", "Up and Down choose"] as const;
/** What one knows first: where a list has one row for its keys it is the first to go. */
export const isAboutMoving = (key: string): boolean => key === MOVE || key === MOVE_IN_PERMISSION;

/** A word stands behind its key with a blank, a sentence behind a colon with none. */
const behind = (key: string, does: string): string =>
  does.startsWith(":") ? key + does : `${key} ${does}`;

export const keysOf = ({
  moves = true,
  hasGroups = false,
  enter = "chooses",
  isSearched = false,
  esc = "back",
  isWorking = false,
  isPermission = false,
}: KeysOfCard = {}): readonly string[] => [
  ...(moves ? [isPermission ? MOVE_IN_PERMISSION : MOVE] : []),
  ...(hasGroups ? ["Left and Right: groups"] : []),
  ...(moves && enter !== "" ? [behind("Enter", enter)] : []),
  ...(isSearched ? ["Type to search"] : []),
  ...(esc === "" ? [] : [behind("Esc", esc)]),
  ...(isWorking ? ["Esc again: stop"] : []),
];

const BETWEEN = " · ";

/** The keys in rows of at most `room` cells. A key and what it does stay together. */
export function foldKeys(keys: readonly string[], room: number): readonly string[] {
  const rows: string[] = [];
  for (const key of keys) {
    const last = rows.at(-1);
    if (last !== undefined && cellWidth(last + BETWEEN + key) <= room)
      rows[rows.length - 1] = last + BETWEEN + key;
    else rows.push(key);
  }
  return rows;
}

/** A list has one row for its keys: what one knows first goes first, what Enter and Esc do always stays. */
export function keysInOneRow(keys: readonly string[], room: number): readonly string[] {
  const left = [...keys];
  for (const isLeast of [
    isAboutMoving,
    (key: string) => key === "Type to search",
    (key: string) => key === "Left and Right: groups",
  ]) {
    if (cellWidth(left.join(BETWEEN)) <= room) break;
    const at = left.findIndex(isLeast);
    if (at >= 0) left.splice(at, 1);
  }
  return left;
}
