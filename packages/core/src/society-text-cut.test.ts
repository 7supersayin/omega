import { describe, expect, it } from "vitest";
import { textEnd, textStart } from "./society-text-cut.js";

const FACE = "\u{1F600}";

describe("a text is cut between whole characters", () => {
  it("cuts a start and an end, and leaves a text that fits as it is", () => {
    expect(textStart(`a${FACE}b`, 2)).toBe("a");
    expect(textStart(`a${FACE}b`, 3)).toBe(`a${FACE}`);
    expect(textStart(`a${FACE}`, 3)).toBe(`a${FACE}`);
    expect(textStart("abc", 0)).toBe("");
    expect(textStart("abc", 9)).toBe("abc");
    expect(textEnd(`a${FACE}b`, 2)).toBe("b");
    expect(textEnd(`a${FACE}b`, 3)).toBe(`${FACE}b`);
    expect(textEnd("abc", 0)).toBe("");
    expect(textEnd("abc", 9)).toBe("abc");
  });
});
