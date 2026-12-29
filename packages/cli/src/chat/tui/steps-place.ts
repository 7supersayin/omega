/**
 * Where the steps of the work stand in the full screen. They are drawn above the live row, and that one stands right above the message box
 * (components/RunStatus.tsx). A chat that is lower than its window ends far above it, so the layout puts the steps right below the text:
 * there one reads on, and there the answer begins. The live row stays where it is, and the block is as high as before for all who count rows.
 */
import type { DOMElement } from "ink";
import { YOGA_EDGE_TOP } from "./live-region-cap.js";

/** Said on the box of the steps, and in it on the row with the words that are being written: the layout looks for them. */
export const PLACED = { position: "relative" } as const;

const boxesIn = (node: DOMElement): readonly DOMElement[] =>
  node.childNodes.filter((child): child is DOMElement => child.nodeName === "ink-box");

function placedIn(node: DOMElement, depth: number): DOMElement | undefined {
  for (const box of boxesIn(node)) {
    const found =
      box.style.position === PLACED.position
        ? box
        : depth > 1
          ? placedIn(box, depth - 1)
          : undefined;
    if (found !== undefined) return found;
  }
  return undefined;
}

export interface Steps {
  readonly box: DOMElement;
  /** The row with the words that are being written, while nobody knows whether they are the answer. */
  readonly words: DOMElement | undefined;
}

/** The steps in the block below the chat; undefined while none are there. */
export function stepsIn(live: DOMElement | null): Steps | undefined {
  const box = live === null ? undefined : placedIn(live, 2);
  return box === undefined ? undefined : { box, words: placedIn(box, 3) };
}

const wordsOf = (node: DOMElement): string =>
  node.childNodes
    .map((child) => (child.nodeName === "#text" ? child.nodeValue : wordsOf(child)))
    .join("");

/** The row in a box in which its first words stand. A name above them is none of them. */
export function firstWordsRow(node: DOMElement): number | undefined {
  for (const child of node.childNodes) {
    if (child.nodeName === "#text" || child.style.position === "absolute") continue;
    const top = child.yogaNode?.getComputedTop() ?? 0;
    if (child.nodeName === "ink-text") {
      if (!/^\s*(?:(?:\S )?Omega)?\s*$/u.test(wordsOf(child))) return top;
      continue;
    }
    const row = firstWordsRow(child);
    if (row !== undefined) return top + row;
  }
  return undefined;
}

/** Puts the steps so many rows further up than they are laid out. */
export class StepsPlace {
  private last: { readonly box: DOMElement; readonly up: number } | undefined;

  /** By how much they stand further up now. */
  upOf(box: DOMElement): number {
    return this.last?.box === box ? this.last.up : 0;
  }

  /** Returns whether the layout has to be made again. */
  put(box: DOMElement, up: number): boolean {
    if (this.upOf(box) === up) return false;
    this.last = { box, up };
    box.yogaNode?.setPosition(YOGA_EDGE_TOP, up === 0 ? undefined : -up);
    return true;
  }
}
