import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Ink's own reader of the keyboard, which it does not give out. */
const file = path.join(
  path.dirname(createRequire(import.meta.url).resolve("ink")),
  "input-parser.js",
);
export const { createInputParser } = (await import(pathToFileURL(file).href)) as {
  readonly createInputParser: () => {
    push(read: string): readonly string[];
    flushPendingEscape(): string | undefined;
  };
};
