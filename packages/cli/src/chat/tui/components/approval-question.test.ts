/** Which card stands on the screen, and how much of its text, does not depend on whether that text was read. */
import { describe, expect, it } from "vitest";
import { planQuestion, type QuestionInput, type QuestionPlan } from "./approval-question.js";

const HINT = "Or write what it should do instead.";

function questionIn(columns: number, rows: number, lines: number, foot?: string): QuestionInput {
  return {
    headline: "Omega wants to run a command",
    reasons: ["Asks because it installs something."],
    body: Array.from({ length: lines }, (_, at) => ({
      text: `node step-${at}`,
      tone: "main" as const,
    })),
    more: false,
    choices: [
      { line: "once", text: "Yes", short: "Yes" },
      { line: "deny", text: "No", short: "No" },
    ],
    unread: true,
    foot,
    hint: HINT,
    columns,
    rows,
  };
}

/** The same question a moment later. */
const onceRead = (input: QuestionInput): QuestionPlan => planQuestion({ ...input, unread: false });

describe("a question in a window that is too low for its text", () => {
  it.each([undefined, "too early: press 1 again in a moment"])(
    "is the same card before and after its text was read, at every size (line below: %s)",
    (foot) => {
      let cut = 0;
      for (let columns = 14; columns <= 80; columns += 1)
        for (let rows = 5; rows <= 22; rows += 1)
          for (const lines of [1, 2, 3, 9, 12, 40, 120]) {
            const input = questionIn(columns, rows, lines, foot);
            const [before, after] = [planQuestion(input), onceRead(input)];
            const at = `${rows}x${columns}, ${lines} lines`;
            expect(after.fits, at).toBe(before.fits);
            if (!before.fits) continue;
            expect(after.body, at).toEqual(before.body);
            expect(Math.max(before.height, after.height), at).toBeLessThanOrEqual(rows);
            if (before.hiddenRows > 0) cut += 1;
          }
      expect(cut).toBeGreaterThan(1_000);
    },
  );
});
