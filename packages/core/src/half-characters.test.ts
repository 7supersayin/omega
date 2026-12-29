import { describe, expect, it } from "vitest";
import { approvalActionSummary } from "./harness-os/managed/approval-action.js";

/** Half a character: the first unit of a pair without its second, or the second without its first. */
const HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("half of an emoji", () => {
  it("is not left by the cut of a long command, wherever the cut falls", () => {
    for (const lead of ["", "x"]) {
      const command = lead + "\u{1F642}".repeat(220);
      const summary = approvalActionSummary({ command });
      expect(summary).not.toMatch(HALF);
      expect(JSON.stringify({ command }).startsWith(summary.slice(0, 319))).toBe(true);
      expect(summary).toMatch(/\.\.\.\[sha256:[0-9a-f]{64}\]$/);
    }
    expect(approvalActionSummary({ command: "a".repeat(500) })).toMatch(
      /^\{"command":"a{308}\.\.\.\[sha256:/,
    );
  });
});
