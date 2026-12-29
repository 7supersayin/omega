/**
 * How a question stands on the screen: one sentence as its head, what it is about, and the choices one under the other. No clock, and
 * an empty row above and below the words where the window has room for it. Pure: `ApprovalOverlay.tsx` draws exactly these rows and
 * counts them.
 */
import type { TuiApprovalDecision } from "../types.js";
import type { ApprovalPaintRow } from "./approval-card-layout.js";
import {
  type ApprovalDiffWindow,
  approvalCellWidth,
  fitApprovalDiff,
  wrapApprovalPaint,
  wrapWords,
} from "./approval-card-text.js";
import { insideMargins, surfacePad } from "../page.js";
import { choiceIndent } from "./surface/ChoiceRow.js";

/** The most rows a question takes whose text is longer than the window; of a change to a file the window shows what it can. */
export const QUESTION_ROWS = 9;
/** The words of a card are as wide as those of the chat, with the empty rows around them and without. */
export const cardWidth = (columns: number): number => insideMargins(Math.floor(columns));
/** Where no surface can be drawn, a frame stands for the empty rows, and it needs the column beside the words. */
export const canStandApart = (columns: number, hasSurfaces: boolean): boolean =>
  hasSurfaces || surfacePad(columns) > 0;
/** So many rows of a long text always stand on the question, or it would not say what it is about. */
const LEAST_BODY_ROWS = 2;
/** With so many rows for the card (a window of twelve) one changed line above "Show the rest first" is enough; below that the small card shows more. */
const ONE_LINE_FROM = 9;

/** A line that can be marked: a choice, or one that only shows more of the text. While `rest` stands there, some of the text was never on the screen. */
export type QuestionLine = TuiApprovalDecision | "rest" | "whole";

export interface QuestionChoice {
  readonly line: QuestionLine;
  readonly text: string;
}

/** A long change that is allowed although only its beginning stands there (`CardYes.takesBack`): the first line says how much more there is. */
export interface QuestionBeginning {
  readonly headline: (shown: number) => string;
  /** The choice that shows all of it. */
  readonly whole: string;
  /** The change without a line that the headline says already. */
  readonly diff: string;
  /** How many lines it adds and takes out. */
  readonly changed: number;
  readonly takesOut: boolean;
}

/** One line that is longer than this can hold as much as a file. */
const LONGEST_LINE = 300;
/** With fewer lines on the screen the beginning says nothing about the change. */
const LEAST_BEGINNING = 3;

/** `file`: its name as it stands in the question. Undefined for a change that is read to its end in any case. */
export function beginningOf(
  detail: string,
  file: string,
  isWrite: boolean,
): QuestionBeginning | undefined {
  const lines = detail.split("\n");
  const count = /^@@ new file · ([\d,]+) lines? @@$/u.exec(lines[0]!)?.[1];
  const body = count === undefined ? lines : lines.slice(1);
  // `!` is a note of Omega's about the change, and these headers stand over one that is no comparison of two files.
  const isPlain = body.every(
    (line) => line.length <= LONGEST_LINE && !/^(?:!|@@ (?:edit|every|rewrites) )/u.test(line),
  );
  if (!isPlain) return undefined;
  // A last line without a line end goes and comes again when something is added behind it: nothing is lost by that.
  const same = body.filter(
    (line, at) =>
      line.startsWith("-") &&
      body[at + 1]?.startsWith("\\") === true &&
      body[at + 2] === `+${line.slice(1)}`,
  ).length;
  const added = body.filter((line) => line.startsWith("+")).length - same;
  const takenOut = body.filter((line) => line.startsWith("-")).length - same;
  const some = (number: number, what: string): string =>
    `${number.toLocaleString("en-US")} ${what}${number === 1 ? "" : "s"}`;
  if (count !== undefined && Number(count.replaceAll(",", "")) !== added) return undefined;
  const says =
    count !== undefined
      ? `write ${file}, ${some(added, "line")}`
      : `${isWrite && takenOut > 0 ? "write over" : "change"} ${file}: ${[
          ...(added === 0 ? [] : [some(added, "new line")]),
          ...(takenOut === 0
            ? []
            : [
                `${added === 0 ? some(takenOut, "line") : takenOut.toLocaleString("en-US")} taken out`,
              ]),
        ].join(", ")}`;
  return {
    headline: (shown) => `Omega wants to ${says}. The first ${shown}:`,
    whole: count !== undefined ? `Show all ${some(added, "line")}` : "Show the whole change",
    diff: body.join("\n"),
    changed: added + takenOut + 2 * same,
    takesOut: takenOut > 0,
  };
}

export interface QuestionInput {
  readonly headline: string;
  /** Lines that belong to the question and are read before a yes. */
  readonly reasons: readonly string[];
  /** All rows of what is asked about, wrapped; none when the headline says it. */
  readonly body: readonly ApprovalPaintRow[];
  /**
   * The first row of `body` only says how many lines come and go. Whether the head has room for that behind its last row: then the
   * row is left out. The head of a beginning says it in any case.
   */
  readonly countsInHead?: (headline: readonly string[]) => boolean;
  /** The body is the text of several new files. */
  readonly isSeveral?: boolean;
  /** The change of a file, as text: its changed lines come first when it is longer than the room. */
  readonly diff?: string;
  /** There is more behind "Show the whole text" also when every row stands here. */
  readonly more: boolean;
  /** The choices, without the line that shows more. `short` for a narrow window. */
  readonly choices: readonly (QuestionChoice & {
    readonly short: string;
    /** In their place where they would need a second row, so that nothing else gives way for them. */
    readonly inOneRow?: string;
  })[];
  /** What has no room here was not on the screen yet: no yes stands on the card before it was. */
  readonly unread: boolean;
  /** The same also when every row stands here: characters that cannot be seen, lines that Omega cannot show. */
  readonly opens?: boolean;
  /** When the change has no room here, its beginning is enough for the plain yes. */
  readonly beginning?: QuestionBeginning | undefined;
  /** The yes to all edits stands first on this card. Below a beginning it stands behind the plain one. */
  readonly editsFirst?: boolean;
  /** The line below: what was typed and what Enter does with it, or a notice. */
  readonly foot: string | undefined;
  /**
   * The text had no room without {@link foot}. It stays cut beside it: a card that grew behind a key would look as if the
   * key had opened it.
   */
  readonly staysCut?: boolean;
  /** The line there when nothing else has to be said. */
  readonly hint: string;
  /** The keys, in a row below it: they give way before the hint does. */
  readonly keys?: string;
  readonly columns: number;
  /** The card has an empty row above its words and one below them, or a frame in their place. */
  readonly isFramed?: boolean;
  /** It stands on a surface: below its head there is one empty row and not two. */
  readonly hasSurfaces?: boolean;
  /** The rows there are. */
  readonly rows: number;
}

export interface QuestionPlan {
  readonly width: number;
  readonly bodyWidth: number;
  /** What a choice has beside its mark. */
  readonly choiceWidth: number;
  readonly isFramed: boolean;
  readonly headline: readonly string[];
  /** How many lines come and go stands behind the headline, and not above them. */
  readonly saysCounts: boolean;
  readonly reasons: readonly string[];
  readonly body: readonly ApprovalPaintRow[];
  readonly choices: readonly QuestionChoice[];
  readonly foot: string | undefined;
  /** An empty row between the parts. */
  readonly gap: 0 | 1;
  /** The same above the first part below the head. */
  readonly lead: 0 | 1;
  /** Rows of what is asked about that have no room here. */
  readonly hiddenRows: number;
  readonly hiddenChanged: number;
  /** The rows that all of it takes. */
  readonly height: number;
  readonly fits: boolean;
  /** Only the beginning of the change stands here, the first line says so, and the plain yes counts at once. */
  readonly isBeginning: boolean;
}

/** So many rows of a change stand on the card before it has empty ones. */
const LEAST_CHANGE = 6;
/** With so many rows for the card a text that does not fit gives one of them to the keys. */
const PLENTY_OF_ROWS = 24;

/** The choices below the beginning of a change, and where the yes to all edits is one of them. */
const ONLY_THIS: readonly QuestionLine[] = ["once", "deny"];
const BELOW_BEGINNING: readonly QuestionLine[] = ["once", "session", "deny"];

/** The frame above a question and below it, or an empty row in its place, and the two rows that a notice can need. */
const ROOM_AROUND = 4;
/** Whether the question can have a frame, also while it says something to a key. */
export const standsApart = (plan: QuestionPlan, rows: number): boolean =>
  plan.height + ROOM_AROUND <= rows;

/** The last choice, with the number of lines that do not stand here. */
export function wholeTextChoice(hidden: number): string {
  return hidden === 0
    ? "Show the whole text"
    : `Show the whole text, ${hidden} more line${hidden === 1 ? "" : "s"}`;
}

/** The first line of a card whose text was not read: it stands in the place of every yes. */
export function restChoice(hidden: number): string {
  return hidden === 0
    ? "Show the whole text first"
    : `Show the rest first, ${hidden} more line${hidden === 1 ? "" : "s"}`;
}

const heightOf = (texts: readonly string[], width: number): number =>
  texts.reduce((sum, text) => sum + wrapApprovalPaint(text || " ", width).length, 0);

export function planQuestion(input: QuestionInput): QuestionPlan {
  const isFramed = input.isFramed === true;
  const width = cardWidth(input.columns);
  const bodyWidth = width;
  const choiceWidth = Math.max(1, width - choiceIndent(input.columns));
  const isDiff = input.diff !== undefined;
  const all = heightOf(
    input.body.map(({ text }) => text),
    bodyWidth,
  );
  const layOut = (
    gap: 0 | 1,
    hint: 0 | 1 | 2,
    short: boolean,
    beginning?: QuestionBeginning,
  ): QuestionPlan => {
    let headline = wrapWords(
      beginning === undefined ? input.headline : beginning.headline(beginning.changed),
      width,
    );
    const below = [
      ...(hint > 0 ? [input.hint] : []),
      ...(hint > 1 && input.keys !== undefined ? [input.keys] : []),
    ].join("\n");
    const foot = input.foot ?? (below === "" ? undefined : below);
    // The empty row below the head of a surface is there already.
    const lead = isFramed && input.hasSurfaces === true && input.reasons.length === 0 ? 0 : gap;
    const allChoices: readonly QuestionChoice[] = input.choices.map((choice) => {
      // As long as there are empty rows, the short words stand only where they save a row: the whole ones say more of what an answer covers.
      const isShort =
        short &&
        (gap === 0 || heightOf([choice.short], choiceWidth) < heightOf([choice.text], choiceWidth));
      const text = isShort ? choice.short : choice.text;
      const isFolded = heightOf([text], width - 2) > 1;
      return { line: choice.line, text: isFolded ? (choice.inOneRow ?? text) : text };
    });
    const heightAround = (names: readonly string[]): number =>
      headline.length +
      heightOf(input.reasons, width) +
      lead +
      heightOf(names, choiceWidth) +
      (foot === undefined ? 0 : gap + heightOf([foot], width));
    /**
     * Everything but what is asked about. A choice has two cells of mark in front of it. The room is always the one beside all
     * choices, so the same rows of the text stand there before and after it was read.
     */
    const around = (hidden?: number): number =>
      heightAround([
        ...allChoices.map(({ text }) => text),
        ...(hidden === undefined ? [] : [wholeTextChoice(hidden)]),
      ]);
    const free = (hidden?: number): number => input.rows - around(hidden) - gap;
    const isCounted =
      input.countsInHead !== undefined &&
      input.body.length > 1 &&
      (beginning !== undefined || input.countsInHead(headline));
    /** The first row stands in the head. */
    const said = isCounted ? 1 : 0;
    const total = all - said;
    const isWhole = total === 0 || total <= free(input.more ? 1 : undefined);
    let body: readonly ApprovalPaintRow[] = input.body.slice(said);
    let hiddenRows = 0;
    let hiddenChanged = 0;
    if (!isWhole) {
      const most = input.body.length; // the line with the count is one letter longer from two lines on, and can need a second row for it
      const wanted = isDiff
        ? free(most)
        : Math.max(LEAST_BODY_ROWS, QUESTION_ROWS - around(most) - gap);
      const room = Math.max(0, Math.min(free(most), wanted));
      if (input.diff !== undefined) {
        // With its first row the change says the numbers of its lines.
        const text = isCounted ? input.diff : (beginning?.diff ?? input.diff);
        const noLine = (): undefined => undefined; // the last choice counts what is left out
        const fitIn = (rows: number): ApprovalDiffWindow =>
          fitApprovalDiff(text, bodyWidth, Math.max(1, rows), false, noLine);
        const isFirstSaid = ({ rows }: ApprovalDiffWindow): boolean =>
          isCounted && rows[0]?.text === input.body[0]!.text;
        const roomier = fitIn(room + said);
        const fitted = isCounted && !isFirstSaid(roomier) ? fitIn(room) : roomier;
        body = isFirstSaid(fitted) ? fitted.rows.slice(1) : fitted.rows;
        ({ hiddenRows, hiddenChanged } = fitted);
      } else {
        let used = 0;
        const kept: ApprovalPaintRow[] = [];
        for (const row of input.body) {
          used += wrapApprovalPaint(row.text || " ", bodyWidth).length;
          if (used > room) break;
          kept.push(row);
        }
        body = kept;
        hiddenRows = input.body.length - kept.length;
      }
    }
    const shown = beginning === undefined ? 0 : beginning.changed - hiddenChanged;
    if (beginning !== undefined) headline = wrapWords(beginning.headline(shown), width);
    const isUnread =
      beginning === undefined &&
      input.unread &&
      allChoices.some(({ line }) => line !== "deny") &&
      (input.opens === true || (isDiff ? hiddenChanged > 0 : hiddenRows > 0));
    const onceRead: readonly QuestionChoice[] =
      hiddenRows > 0 || input.more
        ? [...allChoices, { line: "whole", text: wholeTextChoice(hiddenRows) }]
        : allChoices;
    const choices: readonly QuestionChoice[] = isUnread
      ? [
          // Between several files stand rows that are no lines of any of them.
          { line: "rest", text: restChoice(input.isSeveral === true ? hiddenChanged : hiddenRows) },
          ...allChoices.filter(({ line }) => line === "deny"),
        ]
      : beginning !== undefined
        ? [
            // Any other yes for more than this one change waits for all of its text.
            ...(input.editsFirst === true ? BELOW_BEGINNING : ONLY_THIS).flatMap((wanted) =>
              allChoices.filter(({ line }) => line === wanted),
            ),
            { line: "whole", text: beginning.whole },
          ]
        : onceRead;
    const heightWith = (lines: readonly QuestionChoice[]): number =>
      heightAround(lines.map(({ text }) => text)) +
      (body.length === 0
        ? 0
        : gap +
          heightOf(
            body.map(({ text }) => text),
            bodyWidth,
          ));
    const height = heightWith(choices);
    const isNarrow = [...headline, ...input.reasons, ...(foot === undefined ? [] : [foot])].every(
      (text) => wrapApprovalPaint(text, width).every((row) => approvalCellWidth(row) <= width),
    );
    return {
      width,
      bodyWidth,
      choiceWidth,
      isFramed,
      headline,
      saysCounts: isCounted && beginning === undefined,
      reasons: input.reasons,
      body,
      choices,
      foot,
      gap,
      lead,
      hiddenRows,
      hiddenChanged,
      height,
      isBeginning: beginning !== undefined,
      fits:
        width >= 12 &&
        isNarrow &&
        // Who sees only what is added does not learn that something goes.
        (beginning === undefined ||
          (hiddenChanged > 0 &&
            shown >= LEAST_BEGINNING &&
            (!beginning.takesOut || body.some(({ tone }) => tone === "del")))) &&
        // Its text was read a moment later: a card that has no room for the answers then would give way to another one, and that one
        // is unread again, without an end.
        Math.max(height, isUnread ? heightWith(onceRead) : 0) <= input.rows &&
        // For the moment that a line of Omega's own stands there it can take the row of a changed one. One changed line alone says too
        // little: the small card has room for the line that goes and the one that comes.
        (isWhole ||
          input.foot !== undefined ||
          (body.some(({ tone }) => !isDiff || tone === "add" || tone === "del") &&
            (!isDiff || body.length > said || input.rows >= ONE_LINE_FROM))),
    };
  };
  const tries: readonly (readonly [0 | 1, 0 | 1 | 2, boolean])[] = [
    [1, 2, false],
    [1, 1, false],
    [1, 2, true],
    [1, 1, true],
    [1, 0, true],
    [0, 0, true],
  ];
  /** A row of the change is worth more than one that names the keys, unless there are plenty. */
  const hasPlenty = input.rows >= PLENTY_OF_ROWS;
  let loosest: QuestionPlan | undefined;
  let plan = layOut(1, 1, false);
  for (const [gap, hint, short] of tries) {
    plan = layOut(gap, hint, short);
    if (!plan.fits) continue;
    // What fits the window stands there whole, before the hint: a yes then needs no key more. The empty rows stay, because
    // what the card says to a key takes their place, and the text must not go away for it.
    const isAllThere = (isDiff ? plan.hiddenChanged : plan.hiddenRows) === 0;
    if (!isAllThere && hint === 2 && !hasPlenty) continue;
    if (isAllThere && (gap === 1 || (input.foot !== undefined && input.staysCut !== true)))
      return plan;
    // In a window with few rows the empty ones and the hint give way until some of the change stands there.
    if (
      loosest === undefined ||
      (isDiff && loosest.body.length < LEAST_CHANGE && plan.hiddenChanged < loosest.hiddenChanged)
    )
      loosest = plan;
  }
  plan = loosest ?? plan;
  const { beginning } = input;
  if (beginning === undefined || !input.unread || input.opens === true) return plan;
  if (!plan.fits || plan.hiddenChanged === 0) return plan;
  for (const [gap, hint, short] of tries) {
    if (hint === 2 && !hasPlenty) continue;
    const start = layOut(gap, hint, short, beginning);
    if (start.fits) return start;
  }
  return plan;
}
