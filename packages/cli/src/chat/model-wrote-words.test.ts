/** The CLI has its own copy of a file of the core package, which does not export it. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("the words of an error after the model has written are the same as in the core package", () => {
  const text = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");
  expect(text("./model-wrote-words.ts")).toBe(text("../../../core/src/model-wrote-words.ts"));
});
