/**
 * What was typed behind an Esc at a question.
 *
 * An Esc is always No. The program can be held up for a moment, by a slow line or a busy computer, and then the Esc and the keys behind it
 * are read together: `ESC ESC [ B` is Alt+Down for a terminal parser, and the Down and the Enter behind it would give the answer that the
 * person has just refused. So at a question the Esc is taken out first, whatever stands behind it. Whoever typed the other keys had not
 * seen what stands there now, so none of them answers anything: neither this question nor the one that comes in its place. Only a text for
 * the message box goes on. To a list that has opened by itself it goes as a paste, which chooses nothing there.
 *
 * No clock and no terminal here: the reads give the parts, and what is true now says what becomes of each.
 */

import { regExpExec, regExpTest } from "../../own-fields.js";
import { saysSomething } from "../answer-words.js";

const ESC = "\u001b";
/** `ESC` and one of these begin a sequence of the terminal, which can come in several reads. */
export const BEGINS_SEQUENCE = /^\u001b[[\]OPX^_]$/u;
/** An answer of the terminal that ends with a sign of its own: a colour, a name, a picture. Nobody types that behind an Esc. */
const ANSWER_BEGUN = /^\u001b(?:\]\d{1,4};|P[\d$>!+]|_G)/u;
export const isAnswerBegun = (text: string): boolean => regExpTest(ANSWER_BEGUN, text);
/** Whether its end came along. */
export const isAnswerWhole = (text: string): boolean =>
  text.includes("\u0007") || text.includes("\u001b\\");
const PARTS =
  /\u001b\[200~[^]*?(?:\u001b\[201~|$)|\u001b[\]PX^_][^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001bO[A-Za-z]|\u001b|[^\u001b]+/gu;
/** What the terminal says by itself: an answer, or that the window has the focus. */
const SAID_BY_TERMINAL =
  /^\u001b(?:\[(?:\?[\d;]*\$?[a-z]|\d+;\d+R|\d+(?:;\d+)*[nt]|[IO])$|[\]PX^_].)/u;
const CTRL_C = /^\u001b\[99(?::\d*)*;(\d+)(?::[12])?(?:;[\d:]*)?u$/u;
/** A sequence of which the end has not come yet. */
const NOT_WHOLE = /^\u001b\[[0-?]+[ -/]*$/u;

/** A report of the mouse of which the `ESC` went ahead alone. */
const REPORT_WITHOUT_ESC = /^\[<\d{1,3};\d{1,5};\d{1,5}[Mm]/u;

/** The reads as the keys, texts and answers of the terminal that they hold, also where a sequence was cut between two of them. */
export function partsOf(reads: readonly string[]): readonly string[] {
  const text = reads.join("");
  const report = regExpExec(REPORT_WITHOUT_ESC, text)?.[0] ?? "";
  return [...(report === "" ? [] : [report]), ...(text.slice(report.length).match(PARTS) ?? [])];
}
/** What a person writes into the message box. */
export const isTextForBox = (part: string): boolean =>
  regExpTest(/[^\u0000-\u001f\u007f]/u, part) &&
  !part.startsWith(ESC) &&
  !regExpTest(REPORT_WITHOUT_ESC, part);

/** A part as Ink gives it to those who read keys: a paste and an answer of the terminal come in pieces. */
export const asInkGives = (part: string): readonly string[] =>
  regExpTest(/^\u001b(?:\[200~|[\]PX^_].)/u, part)
    ? part.split(/(\u001b(?:\[20[01]~|[\]PX^_\\]))/u).filter((piece) => piece !== "")
    : [part];

export const isWhole = (part: string): boolean =>
  part.length > 2 && part.startsWith(ESC) && !regExpTest(NOT_WHOLE, part);
export const isBegun = (text: string): boolean => regExpTest(NOT_WHOLE, text);

function isCtrlC(part: string): boolean {
  const modifiers = regExpExec(CTRL_C, part)?.[1];
  return part === "\u0003" || (modifiers !== undefined && ((Number(modifiers) - 1) & 63) === 4);
}

/**
 * The key Esc, pressed or held down, in each form a terminal has for it. The newer codes carry the state of the keyboard, and Num Lock or
 * Caps Lock are part of that: it is Esc whatever number stands there. Letting it go is no press.
 */
export const isEscKey = (event: string): boolean =>
  regExpTest(/^\u001b(?:\[27(?::\d*)*(?:;\d*(?::[12]?)?(?:;[\d:]*)?)?u|\[27;\d+;27~)?$/u, event);

const ENTER_IN_A_CODE = /^\u001b\[(?:13|57414)(?:;[0-9;:]*)?u$/u;
/** One sign, a yes or a no: it was typed for the question that the Esc has closed, and is no message. */
const isAnswerOnly = (text: string): boolean =>
  !saysSomething(text) && !regExpTest(/^\s*[/!]/u, text);

/** A key that only moves: a mark, a page or the cursor. */
const MOVES = /^\u001b(?:O[A-DFH]|\[(?:1;\d+(?::[12])?)?[A-DFH]|\[[1-8](?:;\d+(?::[12])?)?~)$/u;

/**
 * What goes on of a part that came behind the Esc. `isAsked`: a question or a list stands there now, `isQuestion`: it is a question.
 * `isText`: a text for the box has begun, so the keys behind it belong to that text, and `typed` is what went there. Its Enter sends it,
 * but not when it is the answer that somebody had for the question before. `isFromList`: the Esc closed a list and no question.
 * Then a key that moves and what is typed go on, only later, and an Enter still chooses nothing.
 */
export function goesOn(
  part: string,
  {
    isAsked,
    isQuestion = isAsked,
    isText,
    typed = "",
    isFromList = false,
  }: {
    readonly isAsked: boolean;
    readonly isQuestion?: boolean;
    readonly isText: boolean;
    readonly typed?: string;
    readonly isFromList?: boolean;
  },
): string {
  // One more Esc closes the next list or stops the work, as always. A question that nobody has read gets no answer, a No neither.
  if (isEscKey(part)) return isQuestion ? "" : part;
  // Ctrl+C stops and leaves: it says yes to nothing. The text of a paste is no key anywhere.
  if (isCtrlC(part) || part.startsWith("\u001b[200~") || regExpTest(SAID_BY_TERMINAL, part))
    return part;
  if (isFromList && !isQuestion && regExpTest(MOVES, part)) return part;
  if (part.startsWith(ESC))
    return isText && !isAsked && !(regExpTest(ENTER_IN_A_CODE, part) && isAnswerOnly(typed))
      ? part
      : "";
  if (isFromList && isAsked && !isQuestion)
    return part.replace(/[\u0000-\u0002\u0005-\u001f\u007f]+/gu, "");
  if (isAsked) {
    if (part.includes("\u0003")) return "\u0003";
    const text = isQuestion ? "" : part.replace(/[\u0000-\u001f\u007f]+/gu, "");
    return isTextForBox(text) ? `${ESC}[200~${text}${ESC}[201~` : "";
  }
  const text = isText ? part : part.replace(/^[\u0000-\u0002\u0005-\u001f\u007f]+/u, "");
  const words = text.replace(/[\r\n]+$/u, "");
  return isAnswerOnly(typed + words) ? words : text;
}

/** Alt and a key that moves or chooses, where the terminal says so in one code: at a question it is no Esc, and it does nothing. */
export function isAltMove(event: string): boolean {
  const modifiers = regExpExec(
    /^\u001b\[(?:(?:1;(\d+)(?::[12])?[A-HPQS])|(?:\d+;(\d+)(?::[12])?~)|(?:9;(\d+)(?::[12])?u))$/u,
    event,
  );
  const code = modifiers?.[1] ?? modifiers?.[2] ?? modifiers?.[3];
  return code !== undefined && ((Number(code) - 1) & 2) !== 0;
}
