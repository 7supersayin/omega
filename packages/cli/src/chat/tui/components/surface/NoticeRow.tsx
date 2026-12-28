/** Something Omega tells beside the work: one bold word that says what it is about, one sentence, no surface. */
import { cellWidth } from "../../../cell-width.js";
import { readInEveryWindow } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { commandsWhole, withCommands } from "./commands-in-words.js";
import { usePlace } from "./place.js";
import { Row } from "./Row.js";
import { STEP_COLUMNS } from "./StepRow.js";
import type { Tone } from "./Words.js";
import { foldLine } from "./YouBlock.js";

export function NoticeRow({
  theme,
  columns,
  word,
  tone = "bright",
  text,
}: WithTheme & {
  readonly columns?: number | undefined;
  /** Without one the sentence begins at the margin. */
  readonly word?: string | undefined;
  /** `waits` for a warning, `bad` for what does not work. */
  readonly tone?: Tone;
  readonly text: string;
}) {
  const place = usePlace(columns);
  const at = word === undefined ? 0 : Math.max(STEP_COLUMNS.thing, cellWidth(word) + 2);
  const room = Math.max(10, place.room - at);
  // A background that is only remembered can be another one now: then the sentence has the terminal's own colour.
  const quiet: Tone = readInEveryWindow(theme.muted) === theme.muted ? "muted" : "text";
  return (
    <>
      {text
        .split("\n")
        .flatMap((line) => foldLine(commandsWhole(line), room))
        .map((row, index) => (
          <Row
            key={index}
            theme={theme}
            columns={columns}
            pieces={[
              ...(word === undefined || index > 0
                ? []
                : [{ at: 0, words: word, tone, bold: true }]),
              { at, words: withCommands(row), tone: quiet },
            ]}
          />
        ))}
    </>
  );
}
