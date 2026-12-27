import { expect, it } from "vitest";
import type { ChatWordsLeft } from "../chat-words-left.js";
import { wordsLeftForPerson } from "./words-left-for-person.js";

const NOTHING: ChatWordsLeft = {
  turns: 0,
  turnFiles: [],
  ofUser: false,
  unclearTurns: 0,
  unclearFiles: [],
  unread: [],
  servers: [],
  prompts: 0,
  unclearPrompts: 0,
  promptFile: "/h/prompts.jsonl",
  drafts: [],
};
const says = (part: Partial<ChatWordsLeft>) =>
  wordsLeftForPerson({ ...NOTHING, ...part }, (file) => file);
const YOU_CAN =
  "Omega does not take them out by itself. You can: close every window of Omega, then delete the lines with these words from";

it("says nothing when nothing is left", () => {
  expect(says({})).toEqual([]);
});

it("names every place, how many there are, and what the person can do", () => {
  expect(says({ turns: 3, turnFiles: ["/h/turns.jsonl"] })).toEqual([
    "One file on this computer still holds some of its words: /h/turns.jsonl (earlier questions and answers).",
    `${YOU_CAN} that file.`,
  ]);
  expect(
    says({
      turns: 3,
      turnFiles: ["/h/turns.jsonl"],
      prompts: 2,
      unclearPrompts: 1,
      drafts: ["/h/draft"],
    }),
  ).toEqual([
    "Three files on this computer still hold some of its words: /h/turns.jsonl (earlier questions and answers), /h/prompts.jsonl (what you typed) and /h/draft (typed and not sent).",
    `${YOU_CAN} those files.`,
  ]);
});

it("does not say for certain what it cannot know", () => {
  expect(says({ unclearPrompts: 4 })[0]).toBe(
    "Some of its words can still be on this computer: /h/prompts.jsonl (what you typed).",
  );
  expect(
    says({
      prompts: 1,
      unclearTurns: 1,
      unclearFiles: ["/h/turns.jsonl"],
      unread: [{ file: "/h/old.jsonl", code: "EACCES" }],
    }).slice(0, 2),
  ).toEqual([
    "One file on this computer still holds some of its words: /h/prompts.jsonl (what you typed).",
    "Some can be here, too: /h/turns.jsonl (earlier questions and answers) and /h/old.jsonl (it cannot be read: EACCES).",
  ]);
  expect(says({ servers: ["db.shop.example"] })).toEqual([
    "The server at db.shop.example can have copies. Only whoever runs it can take them out there.",
  ]);
});
