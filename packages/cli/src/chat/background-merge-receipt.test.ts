import { describe, expect, it } from "vitest";
import { mergedEdits } from "./background-merge-receipt.js";
import type { ChatEditDelta } from "./types.js";

const edit = (path: string, more: Partial<ChatEditDelta> = {}): ChatEditDelta => ({
  path,
  before: null,
  after: "text\n",
  written: true,
  ...more,
});

describe("what a merge of a background task wrote, for its receipt", () => {
  it("counts the files of the folder that were written since the merge began", () => {
    const changedByAnotherTool: ChatEditDelta = { path: "src/b.ts", before: null, after: "text\n" };
    const stack = [edit("before.ts"), edit("src/a.ts"), changedByAnotherTool];
    expect(mergedEdits(stack, 1).map(({ path }) => path)).toEqual(["src/a.ts"]);
  });

  it("does not count a file outside the folder: with nothing else written, the merge brought no changes", () => {
    expect(mergedEdits([edit("/home/me/notes.md", { outside: true })], 0)).toEqual([]);
  });
});
