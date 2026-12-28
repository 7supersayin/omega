import { describe, expect, it } from "vitest";
import { ownMarkingWord } from "./run-words.js";

describe("how the terminal itself marks", () => {
  it.each([
    [{ TERM_PROGRAM: "iTerm.app" }, "Option"],
    [{ TERM_PROGRAM: "tmux", LC_TERMINAL: "iTerm2" }, "Option"],
    [{ TERM_PROGRAM: "Apple_Terminal" }, "Fn"],
    [{ TERM_PROGRAM: "ghostty" }, "Shift"],
    [{}, "Shift"],
  ])("names the key of %j", (env, key) => {
    expect(ownMarkingWord(env, "darwin")).toBe(`${key}+drag marks with the terminal`);
  });

  it("says nothing where the key has to be switched on first", () => {
    expect(ownMarkingWord({ TERM_PROGRAM: "vscode" }, "darwin")).toBeUndefined();
    expect(ownMarkingWord({ TERM_PROGRAM: "vscode" }, "linux")).toContain("Shift");
  });
});
