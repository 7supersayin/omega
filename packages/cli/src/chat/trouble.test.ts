import { describe, expect, it } from "vitest";
import { type TroubleFacts, isSameTrouble, troubleOf, troubleText } from "./trouble.js";

const facts = (more: Partial<TroubleFacts> = {}): TroubleFacts => ({
  sentence: "OpenAI has trouble right now (error 502).",
  steps: 0,
  hasWords: false,
  messages: 1,
  hasOthers: false,
  ...more,
});

describe("what a chat says when Omega has stopped", () => {
  it("begins with what became of it, and names only keys that help", () => {
    expect(troubleOf(facts())).toEqual({
      head: "Not sent",
      what: "OpenAI has trouble right now (error 502)",
      safe: "Your message is back in the box.",
      keys: ["Enter sends it again"],
    });
    expect(troubleOf(facts({ steps: 3, hasOthers: true }))).toMatchObject({
      head: "Stopped",
      safe: "What was done so far is kept.",
      keys: ["Enter goes on", "Down takes another model"],
    });
    expect(troubleOf(facts({ hasWords: true }))).toMatchObject({
      head: "Cut off",
      safe: "What you read above is kept.",
    });
    expect(troubleOf(facts({ messages: 3 })).safe).toBe("Your 3 messages are back in the box.");
  });

  it("is the same trouble again when nothing in the row would change", () => {
    const first = troubleOf(facts());
    expect(isSameTrouble(first, troubleOf(facts({ hasOthers: true })))).toBe(true);
    expect(isSameTrouble(first, troubleOf(facts({ sentence: "OpenAI does not answer." })))).toBe(
      false,
    );
    expect(isSameTrouble(first, troubleOf(facts({ steps: 1 })))).toBe(false);
    expect(isSameTrouble(first, troubleOf(facts({ messages: 2 })))).toBe(false);
  });

  it("is one line for the chat without the full screen", () => {
    expect(troubleText(troubleOf(facts()))).toBe(
      "OpenAI has trouble right now (error 502). Your message is back in the box.",
    );
  });

  it("leaves the words that the person is writing, and says where the failed message is", () => {
    expect(troubleOf(facts({ isWriting: true }))).toMatchObject({
      safe: "Your message is one Up away.",
      keys: ["Up brings it back"],
    });
    expect(troubleOf(facts({ isWriting: true, steps: 2 }))).toMatchObject({
      safe: "What was done so far is kept.",
      keys: ["Enter sends what you write"],
    });
  });
});
