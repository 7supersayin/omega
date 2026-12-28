/**
 * Whether a turn of this chat is at work, and how many are over. An answer can name a chart first and make it afterwards, so nobody says that a
 * file is missing before the turn is over, and then it is looked for once more.
 */
import { useSyncExternalStore } from "react";
import type { FindFile } from "./answer-files.js";

let isAtWork = false;
let over = 0;
const waiting = new Set<() => void>();

/** Said by the chat whenever it draws, before its answers are drawn. */
export function turnIsAtWork(works: boolean): void {
  if (isAtWork && !works) {
    over += 1;
    queueMicrotask(() => {
      for (const tell of [...waiting]) tell();
    });
  }
  isAtWork = works;
}

function subscribe(tell: () => void): () => void {
  waiting.add(tell);
  return () => void waiting.delete(tell);
}

/** So many turns are over, for an answer that names a picture. Every other one is not drawn anew for it. */
export const useTurnsOver = (namesPicture: boolean): number =>
  useSyncExternalStore(subscribe, () => (namesPicture ? over : 0));

/** The look for the files of an answer. While a turn is at work it says of none that it is missing. */
export const missingOnlyAtTheEnd = (find: FindFile): FindFile =>
  isAtWork ? (name) => find(name) : find;
