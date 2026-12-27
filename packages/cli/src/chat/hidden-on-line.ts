/**
 * The input line of the chat without the full screen draws a key as dots, by the rule of the full screen's message box. Its first letters are
 * left out: with a key of the same company saved, the mask over all output would write `[redacted]` for them, and the cursor would stand wrong.
 */
import type { Interface } from "node:readline";
import { regExpTest } from "../own-fields.js";
import { keysHidden } from "./hidden-keys.js";

/** The editing state that readline keeps, and the three functions through which it draws the line. */
type DrawnLine = Omit<Interface, "line" | "cursor"> & {
  line: string;
  cursor: number;
  /** What the arrow keys walk through, the newest first. */
  readonly history: string[];
  _refreshLine(): void;
  _writeToOutput(text: string): void;
};

const LINE_BREAK = /^\r?\n/u;

/** Whether a key stands in a line, or the first piece of one. */
export const holdsHiddenKey = (line: string): boolean => keysHidden(line) !== undefined;

/** `text` with dots for each key, for a row that shows what waits to be sent. */
export const keysAsDots = (text: string): string => keysHidden(text, 0, false)?.text ?? text;

/** Only the drawing changes: `line` holds what was typed, and that is what Enter sends. A line with a key does not come back with the arrow keys. */
export function hideKeysOnLine(rl: Interface): void {
  const editor = rl as DrawnLine;
  const refresh = editor._refreshLine.bind(editor);
  const write = editor._writeToOutput.bind(editor);
  const place = editor.getCursorPos.bind(editor);
  let isHidden = false;
  let plain = ""; // the last line in which no key stood
  const hiddenNow = (): ReturnType<typeof keysHidden> => {
    if (isHidden || editor.line === plain) return undefined;
    const hidden = keysHidden(editor.line, editor.cursor, false);
    if (hidden === undefined) plain = editor.line;
    return hidden;
  };
  /** Readline counts rows and columns from the line it holds, so for as long as it draws that is the hidden one. */
  const drawn = <T>(draw: () => T): T => {
    const hidden = hiddenNow();
    if (hidden === undefined) return draw();
    const { line, cursor } = editor;
    isHidden = true;
    editor.line = hidden.text;
    editor.cursor = hidden.cursor;
    try {
      return draw();
    } finally {
      isHidden = false;
      editor.line = line;
      editor.cursor = cursor;
    }
  };
  editor._refreshLine = () => drawn(refresh);
  editor.getCursorPos = () => drawn(place);
  // Behind the end of the line readline writes just the new letter.
  editor._writeToOutput = (text) => {
    if (regExpTest(LINE_BREAK, text) || hiddenNow() === undefined) write(text);
    else editor._refreshLine();
  };
  // Readline has put the line there just before it tells of it.
  rl.on("line", () => {
    if (editor.history[0] !== undefined && holdsHiddenKey(editor.history[0]))
      editor.history.shift();
  });
}
