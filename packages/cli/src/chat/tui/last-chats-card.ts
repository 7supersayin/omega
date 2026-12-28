/**
 * The last chats of the folder on the first screen: which ones, what is said of each, and where the card stands. The first picture
 * (fast-boot.tsx) and the chat that takes its place ask here with the same answers, so that nothing moves between them. Nothing heavy
 * may be loaded here.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import type { ChatSessionSummary } from "../session-controls.js";
import { hasRoomBelow, ROWS_OF_A_MENU } from "./start-picture.js";
import type { StarSize } from "./start-star.js";

/** One of them, as the card shows it. */
export interface ChatInCard {
  readonly id: string;
  readonly name: string;
  /** Omega was closed in the middle of its last message. */
  readonly wasCutOff: boolean;
  /** `6 messages`: more is not stored about what came of it. */
  readonly size?: string | undefined;
  /** `yesterday` */
  readonly when?: string | undefined;
}

export interface ChatsInCard {
  readonly chats: readonly ChatInCard[];
  /** All chats that this folder was left with. */
  readonly total: number;
}

/** So many stand in the card; the row after them leads to all. */
export const CHATS_IN_CARD = 3;
/** So many stand on the full-screen start at the most. */
export const CHATS_AT_START = 4;
/** The title, the chats, the row that leads to all of them, the keys. */
export const CARD_ROWS = CHATS_IN_CARD + 3;

/** Whether chats were ever kept in this folder: only then rows are kept for them before they are read. */
export function mayHaveChats(folder: string): boolean {
  try {
    return readdirSync(path.join(folder, ".omega")).some((name) =>
      name.startsWith("chat-sessions"),
    );
  } catch {
    return false;
  }
}

/** Above the message box it takes an empty row more, in place of the one row that says the last chat. */
const ROWS_ABOVE_BOX = CARD_ROWS;
/** The first words of the chat, the box with a menu over it, and the rows below it. */
const ROWS_BESIDE_CARD = 12 + ROWS_OF_A_MENU;
/** In a narrower window a name has no room beside its time. */
const CARD_FROM_COLUMNS = 50;

/**
 * In a chat that is printed into the terminal; the full-screen start has `chatsAtStart` (Branding.tsx).
 * - `beside`: right of the star, below the words. Only where the star is drawn again with the box, not where it was printed.
 * - `above`: over the message box.
 * - `row`: the last chat alone, in one row.
 */
export type CardPlace = "beside" | "above" | "row";

export function cardPlace({
  size,
  columns,
  rows,
  fitsBeside,
}: {
  /** Of the star; undefined without one. */
  readonly size: StarSize | undefined;
  readonly columns: number;
  readonly rows: number;
  /** The words beside the star leave room for it (Branding.tsx). */
  readonly fitsBeside: boolean;
}): CardPlace {
  const staysOpen = size !== undefined && hasRoomBelow(size, rows, ROWS_OF_A_MENU);
  if (staysOpen && fitsBeside) return "beside";
  if (columns < CARD_FROM_COLUMNS) return "row";
  if (size !== undefined)
    return staysOpen && hasRoomBelow(size, rows, ROWS_OF_A_MENU + ROWS_ABOVE_BOX) ? "above" : "row";
  return rows >= ROWS_BESIDE_CARD + ROWS_ABOVE_BOX ? "above" : "row";
}

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The day of a chat: `today`, `yesterday`, `Tuesday`, `14 Dec`, `14 Dec 2025`, on this person's clock. */
export function whenSaid(at: string | undefined, now: Date = new Date()): string | undefined {
  const then = new Date(at ?? Number.NaN);
  if (Number.isNaN(then.getTime())) return undefined;
  const startOf = (day: Date): number =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  // A day with a change of the clock has 23 or 25 hours.
  const daysAgo = Math.round((startOf(now) - startOf(then)) / DAY_MS);
  if (daysAgo === 0) return "today";
  if (daysAgo === 1) return "yesterday";
  if (daysAgo > 1 && daysAgo < 7) return DAYS[then.getDay()];
  const day = `${then.getDate()} ${MONTHS[then.getMonth()]}`;
  return then.getFullYear() === now.getFullYear() ? day : `${day} ${then.getFullYear()}`;
}

/** `6 messages`; nothing where the list came without a number. */
export const sizeSaid = ({
  turns,
  turnsUnknown,
}: Pick<ChatSessionSummary, "turns" | "turnsUnknown">): string | undefined =>
  turnsUnknown === true || turns < 1 ? undefined : `${turns} message${turns === 1 ? "" : "s"}`;

/** The words of the row behind the chats. */
export const allChatsWords = (total: number, shown = CHATS_IN_CARD): string =>
  total > shown ? `All ${total} chats` : "All chats";
