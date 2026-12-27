import { sanitizeExternalTerminalText } from "../terminal-text-sanitizer.js";
import { withoutMark } from "./page.js";
import type { TuiMessage } from "./types.js";

/** Rows of the question that are said again. */
const QUESTION_ROWS = 3;

/**
 * What a full-screen chat leaves in the shell: the last question, and the last answer as it stood in the chat. Not the
 * whole chat: it would push away what the shell had on its screen, and `omega chat --continue` brings it back.
 * `drawn` gives the rows of a message that is laid out now (without an id: of the answer that is being written).
 */
export function lastWords(
  messages: readonly TuiMessage[],
  running: string,
  drawn: (id?: string) => string | undefined,
): string {
  const asked = messages.map((message) => message.role).lastIndexOf("user");
  if (asked < 0) return "";
  const rows = sanitizeExternalTerminalText(messages[asked]!.text).trim().split("\n");
  const question = `\u276F ${rows.slice(0, QUESTION_ROWS).join("\n  ")}${rows.length > QUESTION_ROWS ? " \u2026" : ""}\n\n`;
  const isWritten = running.trim().length > 0;
  const since = messages.slice(asked + 1);
  const answer = since
    .filter((message) => message.role === "assistant" && message.text.trim().length > 0)
    .at(-1);
  const text = isWritten ? running : answer?.text;
  // The last message has no answer, or was cut off: why, and what to do about it.
  const failure = isWritten
    ? undefined
    : since
        .slice(answer === undefined ? 0 : since.indexOf(answer) + 1)
        .filter((message) => message.role === "system" && /^Message failed\b/u.test(message.text))
        .at(-1);
  const why =
    failure === undefined
      ? ""
      : `${drawn(failure.id)?.replace(/^(?:\s*\n)+|\s+$/gu, "") || sanitizeExternalTerminalText(failure.text).trim()}\n\n`;
  if (text === undefined) return `${question}${why}`;
  const isDrawn =
    drawn(isWritten ? undefined : answer!.id)?.replace(/^(?:\s*\n)+|\s+$/gu, "") ?? "";
  // The mark where the answer was being written belongs to the chat, not to the shell.
  const seen = isWritten
    ? isDrawn.replace(/(?:\s|\u001B\[[\d;]*m)*\u258D((?:\u001B\[[\d;]*m)*)$/u, "$1")
    : isDrawn;
  // Somebody who has scrolled far up leaves an answer that is not laid out: its own text then.
  return `${question}${seen.length > 0 ? seen : withoutMark(sanitizeExternalTerminalText(text)).trim()}\n\n${why}`;
}
