/** Which frames wait for the second, and which are drawn at once. */
import { expect, it } from "vitest";
import { changesTheState } from "./status-frames.js";

it("draws another branch at once, because a card can stand above it, and numbers once a second", () => {
  expect(changesTheState({ branch: "next" })).toBe(true);
  expect(changesTheState({ usedTokens: 900 })).toBe(false);
});
