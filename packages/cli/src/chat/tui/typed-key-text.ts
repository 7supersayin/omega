import { inOneLine } from "../../auth/pasted-api-key.js";
import { sanitizeStrayPromptText } from "./terminal-input.js";

/** Said at a field for a key after an Enter on words. */
export const NO_KEY_HAS_SPACES =
  "A key has no spaces, so this was not saved. Paste only the key, or press Esc to go back and write your message.";

/** The text of a paste without the signs of the terminal. A line break stays one, also where the terminal sends it as a carriage return. */
export const pastedLines = (piece: string): string =>
  sanitizeStrayPromptText(piece.replace(/\r\n?/gu, "\n")) ?? "";

/**
 * What came into a hidden field for a key, with its spaces. The field itself keeps only the signs that a key can have, so "q1 hello there"
 * stood in it as one word and was saved as a key. Nothing of this is ever shown or handed on: it may be a key.
 */
export class TypedKeyText {
  private text = "";

  add(piece: string): void {
    this.text += pastedLines(piece);
  }

  /** Backspace took the last sign of the field. `isEmpty`: nothing is left in it. */
  back(isEmpty: boolean): void {
    this.text = isEmpty ? "" : this.text.trimEnd().slice(0, -1);
  }

  /** The field is empty again, or holds only `text`. */
  begin(text = ""): void {
    this.text = text;
  }

  /** A space inside, not one that was copied around a key, nor what a page had around the line break of a long one. */
  get hasSpaces(): boolean {
    return /\s/u.test(inOneLine(this.text).trim());
  }
}
