import { describe, expect, it } from "vitest";
import {
  createTuiExitText,
  registerTuiExitEpilogue,
  registerTuiLastWords,
} from "./exit-epilogue.js";
import { lastWords } from "./last-words.js";
import type { TuiMessage } from "./types.js";

const messages: readonly TuiMessage[] = [
  { id: "u1", role: "user", text: "the first question" },
  { id: "a1", role: "assistant", text: "the first answer" },
  { id: "u2", role: "user", text: "the last question" },
  { id: "a2", role: "assistant", text: "Let me look." },
  { id: "s1", role: "system", text: "a note" },
  { id: "a3", role: "assistant", text: "It is **this**." },
];
const drawn = (id?: string): string => `\n\n  drawn ${id ?? "running"}   \n\n`;

describe("what the full-screen chat leaves in the shell", () => {
  it("is the last question and the last answer as it was drawn", () => {
    expect(lastWords(messages, "", drawn)).toBe("❯ the last question\n\n  drawn a3\n\n");
  });
  it("names why the last message has no answer, or was cut off", () => {
    const failure = { id: "f1", role: "system", text: "Message failed: no connection." } as const;
    expect(lastWords([messages[0]!, failure], "", drawn)).toBe(
      "❯ the first question\n\n  drawn f1\n\n",
    );
    expect(lastWords([messages[0]!, failure], "", () => undefined)).toBe(
      "❯ the first question\n\nMessage failed: no connection.\n\n",
    );
    expect(lastWords([...messages, failure], "", drawn)).toBe(
      "❯ the last question\n\n  drawn a3\n\n  drawn f1\n\n",
    );
    // An earlier one that a later answer has made good is no news.
    expect(lastWords([messages[0]!, failure, messages[1]!], "", drawn)).toBe(
      "❯ the first question\n\n  drawn a1\n\n",
    );
  });
  it("goes past commands to the last question that was answered", () => {
    const effort: readonly TuiMessage[] = [
      { id: "u3", role: "user", text: "/effort high" },
      { id: "s3", role: "system", text: "effort high" },
      { id: "u4", role: "user", text: "!ls" },
      { id: "s4", role: "system", text: "a.txt" },
    ];
    expect(lastWords([...messages, ...effort], "", drawn)).toBe(
      "❯ the last question\n\n  drawn a3\n\n",
    );
    expect(lastWords(effort, "", drawn)).toBe("");
    // A command that a model answers is a question, too; so is a message that begins with a file, or that went into a running answer.
    const review: readonly TuiMessage[] = [
      { id: "u5", role: "user", text: "/my-review" },
      { id: "a5", role: "assistant", text: "Two faults." },
    ];
    expect(lastWords([...messages, ...review, ...effort], "", drawn)).toBe(
      "❯ /my-review\n\n  drawn a5\n\n",
    );
    expect(lastWords([...messages, review[0]!], "half", drawn)).toBe(
      "❯ /my-review\n\n  drawn running\n\n",
    );
    for (const more of [
      { text: "/srv/a.png what is this?" },
      { text: "/tmp too", steered: true },
    ] as const)
      expect(lastWords([...messages, { id: "u6", role: "user", ...more }], "", drawn)).toBe(
        `❯ ${more.text}\n\n`,
      );
    const failure = { id: "f1", role: "system", text: "Message failed: no connection." } as const;
    expect(lastWords([...messages, review[0]!, failure], "", drawn)).toBe(
      "❯ /my-review\n\n  drawn f1\n\n",
    );
  });
  it("prints no key of the question, also behind a command", () => {
    const key = ["sk", "ant", "api03", "MADEUP0123456789abcdefMADEUP0123456789"].join("-");
    const left = (text: string): string =>
      lastWords(
        [{ id: "u1", role: "user", text }, messages[1]!, { id: "u2", role: "user", text: "/cost" }],
        "",
        drawn,
      );
    const once = left(`is ${key} right?`);
    expect(once).not.toContain("MADEUP0123456789abcdef");
    expect(once).toMatch(/^❯ is sk-\S*•{4}\S+ right\?\n\n  drawn a1/u);
    expect(left(once.slice(2).split("\n")[0]!)).toBe(once);
  });
  it("is what was written so far when somebody leaves in the middle, and nothing in an empty chat", () => {
    expect(lastWords(messages.slice(0, 3), "half", drawn)).toBe(
      "❯ the last question\n\n  drawn running\n\n",
    );
    expect(lastWords([], "", drawn)).toBe("");
  });
  it("is the answer's own text when it is not laid out, and the start of a long question", () => {
    const long: readonly TuiMessage[] = [
      { id: "u", role: "user", text: "a\nb\nc\nd\ne" },
      { id: "a", role: "assistant", text: "yes" },
    ];
    expect(lastWords(long, "", () => undefined)).toBe("❯ a\n  b\n  c …\n\nyes\n\n");
  });
  it("holds no order to the terminal, also none that is only there when another one is taken out", () => {
    const hidden = "say \u001b\u001b[0m]52;c;AAAA\u0007 it";
    const said = lastWords(
      [
        { id: "u", role: "user", text: hidden },
        { id: "a", role: "assistant", text: hidden },
      ],
      "",
      () => undefined,
    );
    expect(said).not.toMatch(/[\u0000-\u0009\u000B-\u001F\u007F]/u);
  });
  it("stands above the closing line, once", () => {
    const controller = {};
    const written: string[] = [];
    registerTuiExitEpilogue(controller, () => "closing line\n");
    registerTuiLastWords(controller, () => "answer\n");
    const exit = createTuiExitText(controller, (text) => {
      written.push(text);
    });
    exit.read();
    exit.print();
    exit.flush();
    expect(written).toEqual(["answer\nclosing line\n"]);
  });
});
