/**
 * The one form for everything that broke off: what happened (one word in red, one sentence), what is safe, and the ways on. The
 * sentence is folded, never cut. All of it stands on the surface of every card; where none can be drawn the same rows stand on the page.
 */
import { cellWidth } from "../../../cell-width.js";
import type { WithTheme } from "../../types.js";
import { commandsWhole, withCommands } from "./commands-in-words.js";
import { usePlace } from "./place.js";
import { Row } from "./Row.js";
import { STEP_COLUMNS } from "./StepRow.js";
import { Surface } from "./Surface.js";
import type { Tone } from "./Words.js";
import { foldLine } from "./YouBlock.js";

/** Below this the rows under the head begin at its first word. */
const HANGS_FROM_COLUMNS = 70;

export interface TroubleBlockProps extends WithTheme {
  readonly columns?: number | undefined;
  /** `Not sent`, `Stopped`, `Cut off` …: the only red in the block. */
  readonly word: string;
  readonly what: string;
  /** What is kept, or was not changed. */
  readonly safe?: readonly string[];
  /** What one can do now. */
  readonly ways?: readonly string[];
  /** The keys that help, in one quiet row. */
  readonly keys?: readonly string[];
  /** What else is known, in the words of the service. */
  readonly more?: readonly string[];
  /** Of callers that still give it: there are no empty rows inside in any window. */
  readonly isLow?: boolean;
}

export function TroubleBlock({
  theme,
  columns,
  word,
  what,
  safe = [],
  ways = [],
  keys = [],
  more = [],
}: TroubleBlockProps) {
  const place = usePlace(columns);
  const room = place.room;
  const sentenceAt = Math.max(STEP_COLUMNS.thing, cellWidth(word) + 2);
  const bodyAt = place.columns < HANGS_FROM_COLUMNS ? 0 : sentenceAt;
  const head = foldLine(what, Math.max(10, room - sentenceAt));
  const rowsOf = (lines: readonly string[], tone: Tone) =>
    lines
      .flatMap((line) => foldLine(commandsWhole(line), Math.max(10, room - bodyAt)))
      .map((text) => ({ text, tone }));
  const body = [
    ...rowsOf(safe, "text"),
    ...rowsOf(ways, "muted"),
    ...rowsOf(keys.length === 0 ? [] : [keys.join(" · ")], "dim"),
    ...rowsOf(more, "dim"),
  ];
  return (
    <Surface theme={theme} columns={columns} isTight>
      {head.map((text, index) => (
        <Row
          key={index}
          theme={theme}
          pieces={[
            { at: 0, words: index === 0 ? word : "", tone: "bad", bold: true },
            { at: sentenceAt, words: text, tone: "bright", bold: true },
          ]}
        />
      ))}
      {body.map(({ text, tone }, index) => (
        <Row
          key={`below ${index}`}
          theme={theme}
          pieces={[{ at: bodyAt, words: withCommands(text), tone }]}
        />
      ))}
    </Surface>
  );
}
