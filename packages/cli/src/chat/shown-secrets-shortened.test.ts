import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createDefaultChatOperatorState,
  handleFeedbackCommand,
  handleSideNoteCommand,
} from "./operator-state.js";
import { restoreSessionTitle } from "./session-controls.js";
import { parseCodexSessionLog, SESSION_IMPORT_MAX_MESSAGE_CHARS } from "./session-import.js";
import {
  beginningWithoutSecrets,
  cutBeforeKey,
  shortEndWithoutSecrets,
  shortWithoutSecrets,
  withoutShownSecrets,
} from "./shown-secrets.js";
import { memberObjectiveDetail, salientToolCallDetail } from "./tui/tool-call-detail.js";
import { summarizeToolResult } from "./tui/tool-result-summary.js";

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
let made = 0;
/** Signs as if by chance, the same ones in every run. */
const some = (length: number, from = LETTERS): string => {
  made += 1;
  const bytes = createHash("shake256", { outputLength: length }).update(`${made}`).digest();
  return Array.from(bytes, (byte) => from[byte % from.length]).join("");
};
/** The beginning of a key, and what follows it. */
const KEYS: Readonly<Record<string, () => readonly [string, string]>> = {
  npm: () => ["npm_", some(36)],
  Google: () => ["AIza", some(35)],
  GitHub: () => ["ghp_", some(36)],
  AWS: () => ["AKIA", some(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")],
  Anthropic: () => [`sk-${"ant"}-api03-`, `${some(93)}AA`],
  DeepSeek: () => ["sk-", some(32, "0123456789abcdef")],
  Groq: () => ["gsk_", some(52)],
  "Hugging Face": () => ["hf_", some(34)],
};
const WORDS = "the shop in the old town sells bread and cheese to people who come by boat ".repeat(
  4,
);

/** The most signs in a row of `body` that stand in `text`. */
function shownOf(body: string, text: string): number {
  let most = 0;
  for (let at = 0; at < body.length; at += 1)
    while (at + most < body.length && text.includes(body.slice(at, at + most + 1))) most += 1;
  return most;
}

/** The same without a whole key: whoever writes the text masks it. */
const pieceOf = (body: string, text: string): number => shownOf(body, text.replaceAll(body, ""));

/** Each short form of a step that is made of a longer text, and how that text gets into it. */
const SHORT: Readonly<Record<string, (text: string) => string | undefined>> = {
  "a command": (text) => salientToolCallDetail("shell", { command: text }),
  "a page": (text) =>
    salientToolCallDetail("web_fetch", {
      url: `https://shop.example/${text.replaceAll(" ", "-")}`,
    }),
  "a pattern and its folder": (text) =>
    salientToolCallDetail("find_files", { name: text, path: "." }),
  "an argument of another tool": (text) =>
    salientToolCallDetail("shop_answer", { one: 1, two: text }),
  "arguments as text": (text) =>
    salientToolCallDetail("shop_answer", JSON.stringify({ query: text })),
  "arguments that were cut": (text) => salientToolCallDetail("shop_answer", `{"query":"${text}`),
  "what a helper is asked for": memberObjectiveDetail,
  "what a command printed": (text) => summarizeToolResult("shell", { exitCode: 0, stdout: text }),
  "what a tool answered": (text) => summarizeToolResult("shop_answer", text),
  "a tool's message": (text) => summarizeToolResult("shop_answer", { message: text }),
};

describe("a text that is shortened has lost its secrets before", () => {
  for (const [place, shorten] of Object.entries(SHORT))
    it.each(Object.entries(KEYS))(`${place}: no piece of a key of %s`, (_, make) => {
      for (let before = 0; before <= 90; before += 1) {
        const [front, body] = make();
        const text =
          `${WORDS.slice(0, before)} ${front}${body} and more of it ${WORDS}`.trimStart();
        const short = shorten(text) ?? "";
        expect(shownOf(body, short), short).toBeLessThan(6);
      }
    });

  it("a long path keeps its end, without a piece of a key in a folder's name", () => {
    for (let behind = 0; behind <= 70; behind += 1) {
      const [front, body] = KEYS.npm!();
      const file = `shop/work/in-the-old-town/${front}${body}/${"notes/".repeat(12).slice(0, behind)}list.txt`;
      const short = salientToolCallDetail("file_write", { path: file });
      expect(shownOf(body, short), short).toBeLessThan(6);
      expect(short.endsWith("list.txt"), short).toBe(true);
    }
  });

  it("the title of a chat, and a chat that comes from another tool", () => {
    const cuts = (
      max: number,
      look: (text: string) => string | undefined,
      most = shownOf,
    ): void => {
      for (let before = max - 42; before <= max; before += 1) {
        const [front, body] = KEYS.npm!();
        const words = WORDS.repeat(1 + Math.ceil(max / WORDS.length))
          .slice(0, before)
          .trimEnd();
        const kept = look(`${words} ${front}${body} and more of it ${WORDS}`) ?? "";
        expect(kept.startsWith("the shop in the")).toBe(true);
        expect(most(body, kept), kept.slice(-60)).toBeLessThan(6);
      }
    };
    const said = (text: string) =>
      [
        { id: "one", timestamp: "2026-11-20T08:00:00.000Z", instructions: null },
        { type: "message", role: "user", content: [{ type: "input_text", text }] },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n");
    cuts(120, (text) => restoreSessionTitle({ metadata: { sessionTitle: text } } as never));
    cuts(60, (text) => parseCodexSessionLog(said(text), "one.jsonl").session?.title);
    cuts(
      SESSION_IMPORT_MAX_MESSAGE_CHARS,
      (text) => parseCodexSessionLog(said(text), "one.jsonl").session?.messages[0]?.content,
      pieceOf,
    );
  });

  it("a text without a secret is cut as it always was, and a short one stays as it is", () => {
    for (let length = 1; length <= WORDS.length; length += 1) {
      const line = WORDS.slice(0, length).trim();
      const cut = line.length > 60 ? `${line.slice(0, 59)}…` : line;
      expect(shortWithoutSecrets(line, 60)).toBe(cut);
      expect(salientToolCallDetail("shell", { command: line })).toBe(cut);
      expect(shortEndWithoutSecrets(line, 60)).toBe(line.slice(-60));
    }
    const [front, body] = KEYS.AWS!();
    // Whoever takes a whole text masks it: that is said by the caller and stays so.
    expect(shortWithoutSecrets(front + body, 60)).toBe(front + body);
  });

  it("so much stands in a very long text as in a short one, also when it is one word", () => {
    const [front, body] = KEYS.Google!();
    const long = `${WORDS.slice(0, 40)} ${front}${body} ${WORDS.repeat(400)}`;
    expect(shortWithoutSecrets(long, 80)).toBe(
      `${withoutShownSecrets(long.slice(0, 400)).slice(0, 79)}…`,
    );
    expect(shortWithoutSecrets("x".repeat(9_000), 60)).toBe(`${"x".repeat(59)}…`);
    const keys = Array.from({ length: 400 }, () => KEYS.Anthropic!().join(""));
    for (const between of [" ", "\n"])
      for (const max of [300, 3_000, 9_000]) {
        const line = keys.join(between);
        expect(shortWithoutSecrets(line, max)).not.toMatch(/api03-\w/u);
        const kept = cutBeforeKey(line, max, "");
        expect(kept.length).toBeGreaterThan(max - 110);
        // Whole keys stand there as they stood in the text, and nothing of the next one.
        expect(kept.trimEnd().split(between)).toEqual(
          keys.slice(0, kept.trimEnd().split(between).length),
        );
      }
    // A long word behind a short one is kept as far as it was asked for.
    const encoded = `picture ${"iVBORw0KGgo".repeat(3_000)}`;
    expect(cutBeforeKey(encoded, 20_000, "")).toBe(encoded.slice(0, 20_000));
  });

  it("what a person writes down in the chat, and code that is kept", () => {
    const places: Record<string, readonly [number, (text: string) => string | undefined]> = {
      "a note": [
        240,
        (text) => {
          const state = createDefaultChatOperatorState();
          handleSideNoteCommand(text, state, false);
          return state.sideNotes[0];
        },
      ],
      feedback: [
        500,
        (text) => {
          const state = createDefaultChatOperatorState();
          handleFeedbackCommand(text, state, false);
          return state.feedbackItems[0]?.text;
        },
      ],
      "a diff": [6_000, (text) => cutBeforeKey(text, 6_000)],
    };
    const code = "const list: string = await read(user); ";
    for (const [place, [max, keep]] of Object.entries(places)) {
      const words = code.repeat(Math.ceil((max + 200) / code.length));
      expect(keep(words), place).toBe(`${words.slice(0, max)}…`);
      // The name of a type is no password.
      const typed = words.replaceAll("list", "token");
      expect(typed.startsWith((keep(typed) ?? "").slice(0, -1)), place).toBe(true);
      for (const make of Object.values(KEYS))
        for (const inside of [1, 9, 17, 33]) {
          const [front, body] = make();
          const start = words.slice(0, max - front.length - inside);
          const kept = keep(`${start} ${front}${body} ${words}`) ?? "";
          expect(pieceOf(body, kept), `${place}: ${kept.slice(-60)}`).toBeLessThan(6);
          // Nothing else is lost or changed.
          expect(kept.startsWith(start.slice(0, -40)), `${place}: ${kept.slice(-90)}`).toBe(true);
        }
    }
  });
});
