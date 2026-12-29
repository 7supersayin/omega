/**
 * Word motion and word deletion for the composer, and the chord tests that decide which keys mean
 * them. One concern: turning "move/delete by word" into cursor indices that respect the composer's
 * atomic paste tokens. The reducer in `Composer.tsx` only applies the answer.
 *
 * WHY TOKENS MATTER
 *
 * A big paste collapses into one atomic token (`[300 pasted lines]`) whose payload
 * lives in App's ledger and is swapped back in at submit. The swap matches the token text EXACTLY.
 * A whitespace word boundary cuts that token in half — ⌃W right after it used to delete only
 * `full]` — and the broken remainder no longer matches, so the literal fragment was sent and the
 * 300-line payload was silently dropped. Every word edge here therefore treats a token as one word.
 */
import { placeholderSpanAfter, placeholderSpanBefore } from "./paste-collapse.js";

const WHITESPACE = /\s/;

/** Start of the word before `cursor`: skip whitespace, then the word (a paste token is one word). */
export function wordLeft(value: string, cursor: number): number {
  let i = cursor;
  while (i > 0 && WHITESPACE.test(value[i - 1] ?? "")) i -= 1;
  const token = placeholderSpanBefore(value, i);
  if (token !== undefined) {
    return token.start;
  }
  // Stop where a token ends, too: a word glued onto a token never takes half of it with it.
  while (i > 0 && !WHITESPACE.test(value[i - 1] ?? "") && placeholderSpanBefore(value, i) === undefined) {
    i -= 1;
  }
  return i;
}

/** End of the word after `cursor`: skip whitespace, then the word (a paste token is one word). */
export function wordRight(value: string, cursor: number): number {
  let i = cursor;
  while (i < value.length && WHITESPACE.test(value[i] ?? "")) i += 1;
  const token = placeholderSpanAfter(value, i);
  if (token !== undefined) {
    return token.end;
  }
  while (i < value.length && !WHITESPACE.test(value[i] ?? "") && placeholderSpanAfter(value, i) === undefined) {
    i += 1;
  }
  return i;
}

/** The key flags these chord tests read — a structural slice of Ink's `Key`. */
export interface WordMotionKey {
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly super?: boolean;
  readonly leftArrow: boolean;
  readonly rightArrow: boolean;
  readonly upArrow: boolean;
  readonly downArrow: boolean;
  readonly return: boolean;
  readonly tab: boolean;
  readonly escape: boolean;
  readonly backspace: boolean;
  readonly delete: boolean;
}

/**
 * Whether a legacy arrow code with the number 9 (`ESC[1;9D`) is Option here. It is Cmd in most terminals, but iTerm2 sends it for
 * Option where that key is set to be Meta, and never for Cmd. tmux and ssh hand on the second of the two names.
 */
const optionIsNine = (): boolean =>
  process.env["TERM_PROGRAM"] === "iTerm.app" || process.env["LC_TERMINAL"] === "iTerm2";

/** Cmd held with an arrow. The legacy code sets `meta` as well, the one with the kind of event does not. */
const isCmd = (key: WordMotionKey): boolean =>
  key.super === true && !key.ctrl && !(key.meta && optionIsNine());

/** Cmd+←: the start of the row. */
export function isRowStartChord(key: WordMotionKey): boolean {
  return key.leftArrow && isCmd(key);
}

/** Cmd+→: the end of the row. */
export function isRowEndChord(key: WordMotionKey): boolean {
  return key.rightArrow && isCmd(key);
}

/**
 * Word-left: ⌃← (xterm/VS Code/Linux), ⌥← as a CSI modifier, or ⌥B — what macOS Terminal.app and
 * iTerm2's "natural text editing" send for Option+←.
 */
export function isWordLeftChord(input: string, key: WordMotionKey): boolean {
  return ((key.ctrl || key.meta) && key.leftArrow) || (key.meta && !key.ctrl && input === "b");
}

/** Word-right: ⌃→, ⌥→ as a CSI modifier, or ⌥F (Option+→ on macOS terminals). */
export function isWordRightChord(input: string, key: WordMotionKey): boolean {
  return ((key.ctrl || key.meta) && key.rightArrow) || (key.meta && !key.ctrl && input === "f");
}

/** ⌥⌫ — delete the word before the cursor (macOS sends ESC DEL, which Ink reports as meta+delete). */
export function isWordDeleteChord(key: WordMotionKey): boolean {
  return key.meta && !key.ctrl && (key.backspace || key.delete);
}
