import { describe, expect, it } from "vitest";
import { answerEvidence } from "./answer-evidence.js";

const NOTE = "Displayed code is a suggestion. No applied edits recorded.";
const evidence = (answer: string): string => answerEvidence("show it", answer, [], []);

describe("the note about code in an answer", () => {
  it.each(["text", "txt", "plaintext", "markdown", "md", "Text"])(
    "does not stand under a quotation fenced as %s",
    (label) => {
      expect(evidence(`The file says:\n\`\`\`${label}\nhello\n\`\`\`\nThat is all.`)).toBe("");
      expect(evidence(`The file says:\n~~~${label}\nhello\n~~~`)).toBe("");
    },
  );

  it.each([
    ["a labelled block", "```ts\nconst answer = 42;\n```"],
    ["a block without a label", "```\nconst answer = 42;\n```"],
    ["an indented block", "1. Run:\n   ```sh\n   ls\n   ```"],
    ["a diff without a fence", "diff --git a/a.ts b/a.ts\n-old\n+new"],
    ["code after a quotation", "```text\nhello\n```\nChange it:\n```ts\nconst answer = 42;\n```"],
  ])("stands under %s", (_name, answer) => {
    expect(evidence(answer)).toBe(NOTE);
  });

  it("reads a longer fence around quoted Markdown as one quotation", () => {
    expect(evidence("````markdown\n# Title\n```ts\nconst quoted = 1;\n```\n````")).toBe("");
  });
});
