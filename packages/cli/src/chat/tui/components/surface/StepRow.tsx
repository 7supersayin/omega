/**
 * One step in its columns: the kind as a quiet word, the thing, the result, the time. All steps of a chat share the columns, so one
 * reads them like a list. In a window below 100 columns the result follows the thing. Only what runs or failed has a
 * time, directly behind its last word.
 */
import type { WithTheme } from "../../types.js";
import { usePlace } from "./place.js";
import { HEAD_FILL } from "./RaisedRow.js";
import { Row, type Piece } from "./Row.js";
import { barWords } from "./TrueBar.js";
import { asWords, cutWords, wordsWidth, type Tone, type Word, type Wording } from "./Words.js";

/** Counted from where the words begin. The time of what runs ends where all words end. */
export const STEP_COLUMNS = { thing: 11, result: 47 } as const;
/** In a narrow window. */
const THING_NARROW = 10;
const WIDE_FROM = 100;

/** What was done is quiet, so that the files and what came out are read first; only what failed is red. */
export const toneOfKind = (kind: string): Tone => (kind === "Failed" ? "bad" : "muted");

export interface StepRowProps extends WithTheme {
  readonly columns?: number | undefined;
  /** One word with a capital letter. */
  readonly kind: string;
  readonly thing: Wording;
  readonly result?: Wording | undefined;
  readonly time?: string | undefined;
  /** It runs: bold, and the head of its card. */
  readonly isNow?: boolean;
  readonly hasFailed?: boolean;
  /** The result stands in a second row, below the thing: in a window of less than 50 columns, where both have no room beside each other. */
  readonly isResultBelow?: boolean;
  /** Tests done of all, as a bar behind the result. */
  readonly done?: { readonly share: number } | undefined;
}

export function StepRow({ isResultBelow = false, ...step }: StepRowProps) {
  const { theme, columns, result = "", isNow, hasFailed } = step;
  if (!isResultBelow || wordsWidth(result) === 0) return <OneRow {...step} />;
  const fill = isNow === true || hasFailed === true ? { fill: HEAD_FILL } : {};
  return (
    <>
      <OneRow {...step} result="" />
      <Row
        theme={theme}
        columns={columns}
        {...fill}
        pieces={[{ at: THING_NARROW, words: result, tone: "muted" }]}
      />
    </>
  );
}

function OneRow({
  theme,
  columns,
  kind,
  thing,
  result = "",
  time = "",
  isNow = false,
  hasFailed = false,
  done,
}: Omit<StepRowProps, "isResultBelow">) {
  const place = usePlace(columns);
  const room = place.room;
  const isWide = place.columns >= WIDE_FROM;
  const thingAt = isWide ? STEP_COLUMNS.thing : THING_NARROW;
  const isSaid = kind === "Thought" || kind === "Asked"; // words, not a name: they may take the column of the result
  // How long a finished step took is said once, at the end of the job. Of what runs it stands directly behind the last word.
  const hasBar = done !== undefined && isWide;
  const timeWords: readonly Word[] =
    time === "" || !(isNow || hasFailed)
      ? []
      : [{ text: `${hasBar ? "  " : " · "}${time}`, tone: "muted", bold: false }];
  const timeCells = wordsWidth(timeWords);
  const pieces: Piece[] = [
    {
      at: 0,
      words: kind,
      tone: hasFailed ? "bad" : isNow ? "bright" : toneOfKind(kind),
      bold: isNow || hasFailed || kind === "Failed",
    },
  ];
  const resultCells = wordsWidth(result);
  const isBehindThing = resultCells === 0;
  const thingEnds =
    isSaid || isBehindThing
      ? room - timeCells
      : isWide
        ? STEP_COLUMNS.result - 2
        : room - timeCells - resultCells - 2;
  const shown = cutWords(asWords(thing), Math.max(4, thingEnds - thingAt));
  pieces.push({
    at: thingAt,
    words: isBehindThing ? [...shown, ...timeWords] : shown,
    tone: isNow || hasFailed ? "bright" : kind === "Thought" ? "aside" : "text",
    bold: isNow || hasFailed ? true : undefined,
  });
  if (resultCells > 0 && !(isSaid && isWide)) {
    const at = isWide ? STEP_COLUMNS.result : thingAt + wordsWidth(shown) + 2;
    const bar = hasBar
      ? ["  ", ...barWords({ theme, share: done.share, cells: 14, tone: "muted" })]
      : [];
    const said = cutWords([...asWords(result), ...bar], Math.max(0, room - timeCells - at));
    pieces.push({ at, words: [...said, ...timeWords], tone: "muted" });
  }
  const fill = isNow || hasFailed ? HEAD_FILL : undefined;
  return (
    <Row
      theme={theme}
      columns={columns}
      {...(fill === undefined ? {} : { fill })}
      pieces={pieces}
    />
  );
}
