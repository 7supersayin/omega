/** The card of the line chat for a call that both chats describe in the same words (own-tool-cards.ts). */
import wrapAnsi from "wrap-ansi";
import { approvalTaskOnly } from "./tui/components/approval-card-text.js";
import type { CardYes } from "./types.js";

const FURTHER = "    ";

/** The rows of the card, each with its label. `command` is the call as scripts and rules know it: it is said only where the card has no text of its own. */
export function rowsInWords(
  command: string,
  yes: CardYes,
): readonly (readonly [label: string, text: string])[] {
  return [
    [
      "asks",
      [
        `${yes.who === undefined ? "Omega wants" : `${yes.who} want`} to ${yes.title ?? "run a command"}`,
        ...(yes.warns === undefined ? [] : [yes.warns]),
        ...(yes.because === undefined ? [] : [`Asks because ${yes.because}.`]),
      ].join("\n"),
    ],
    ...(yes.isSaid === true
      ? []
      : [[yes.about ?? "job", yes.shows ?? approvalTaskOnly(command)] as const]),
    ...(yes.fields === undefined ? [] : [["besides", yes.fields] as const]),
  ];
}

/** A long line goes on set in, so its next row cannot look like a row of the card. `columns`: the room behind the label. */
export const inPieces = (text: string, columns: number): string =>
  text
    .split("\n")
    .map((line) => {
      const rows = wrapAnsi(line, Math.max(20, columns), { hard: true, trim: false }).split("\n");
      if (rows.length === 1) return line;
      return wrapAnsi(line, Math.max(20, columns - FURTHER.length), { hard: true, trim: false })
        .split("\n")
        .map((row, at) => (at === 0 ? row : `${FURTHER}${row.trimStart()}`))
        .join("\n");
    })
    .join("\n");
