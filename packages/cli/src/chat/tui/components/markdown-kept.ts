/**
 * What is worked out from the text of an answer alone, kept for the next time that it is drawn: its lines as they are laid out, and the
 * colours of its code. While one scrolls, messages leave the window and come back; without this each of them was taken apart anew.
 *
 * Nothing in here knows a colour, a width or a file, so a kept result is right in every window and with every theme. It holds a number of
 * characters, not of answers: what was not asked for the longest goes first, and an answer that is still being written pushes out no more
 * than its own length each time.
 */
import type { SyntaxToken } from "../syntax-highlight.js";

/** Characters of all texts that are kept. */
const MOST_CHARACTERS = 2_000_000;

export class Kept<Value> {
  private readonly values = new Map<string, Value>();
  private characters = 0;

  constructor(
    private readonly work: (text: string, about: string) => Value,
    private readonly most = MOST_CHARACTERS,
  ) {}

  /** `about`: what else the result depends on, such as the language of the code. */
  of(text: string, about = ""): Value {
    const key = `${about}\n${text}`;
    const known = this.values.get(key);
    if (known !== undefined) {
      this.values.delete(key);
      this.values.set(key, known);
      return known;
    }
    const value = this.work(text, about);
    if (key.length > this.most) return value;
    this.values.set(key, value);
    this.characters += key.length;
    for (const [oldest] of this.values) {
      if (this.characters <= this.most) break;
      this.values.delete(oldest);
      this.characters -= oldest.length;
    }
    return value;
  }

  get size(): number {
    return this.values.size;
  }
}

export type KeptTokens = readonly (readonly SyntaxToken[])[];
