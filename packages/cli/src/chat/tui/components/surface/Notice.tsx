/**
 * Something that Omega tells beside the work: one or two rows on the page, no surface, no answer needed. With a name in front it begins at the
 * column of the words and its sentence at the column of the things; where bold words begin the sentence itself there is no gap. What one has
 * just done oneself (copied, opened, saved) stands at the right end of the message box in place of this: `justDone` in WriteBox.
 */
import { cellWidth } from "../../../cell-width.js";
import { pageColumns } from "../../page.js";
import { readInEveryWindow } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { commandsWhole, withCommands } from "./commands-in-words.js";
import { foldWords } from "./fold.js";
import { usePlace } from "./place.js";
import { Row, type Piece } from "./Row.js";
import { STEP_COLUMNS } from "./StepRow.js";
import type { Tone, Wording } from "./Words.js";

export interface NoticeProps extends WithTheme {
  readonly columns?: number | undefined;
  /** What it is about, bold, before the sentence: `Model`, `Summed up`. */
  readonly name?: string | undefined;
  /** The bold words that begin the sentence: `Taken back.` */
  readonly begins?: string | undefined;
  /** White. `waits` only where the person has to do something, `bad` for what does not work. */
  readonly tone?: Tone;
  readonly text: Wording;
  /** What the list under Down offers first, in its own words. Only the newest row of the chat promises something. */
  readonly down?: string | undefined;
}

export function Notice({ theme, columns, name, begins, tone = "bright", text, down }: NoticeProps) {
  const place = usePlace(columns);
  const cells = place.room;
  const at = name === undefined ? 0 : Math.max(STEP_COLUMNS.thing, cellWidth(name) + 2);
  const room = Math.max(10, Math.min(pageColumns(cells), cells) - at);
  // A background that is only remembered can be another one now: then the sentence has the terminal's own colour.
  const quiet: Tone =
    begins === undefined && readInEveryWindow(theme.muted) === theme.muted ? "muted" : "text";
  const sentence = typeof text === "string" ? withCommands(commandsWhole(text)) : text;
  const rows: Piece[][] = foldWords(
    begins === undefined ? sentence : [{ text: begins, tone, bold: true }, " ", ...sentence],
    room,
  ).map((words, index) => [
    ...(index === 0 && name !== undefined ? [{ at: 0, words: name, tone, bold: true }] : []),
    { at, words, tone: quiet },
  ]);
  if (down !== undefined)
    for (const words of foldWords(`Down: ${down}`, room)) rows.push([{ at, words, tone: "dim" }]);
  return rows.map((pieces, index) => (
    <Row key={index} theme={theme} columns={columns} pieces={pieces} />
  ));
}
