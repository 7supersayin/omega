import { sanitizeExternalTerminalText } from "../terminal-text-sanitizer.js";
import { opensNoTurn } from "../begins-with-file.js";
import { withShortKeys } from "../typed-keys.js";
import { withoutMark } from "./page.js";
import type { TuiMessage } from "./types.js";

/** Rows of the question that are said again. */
const QUESTION_ROWS = 3;

const isAnswer = ({ role, text }: TuiMessage): boolean =>
  role === "assistant" && text.trim().length > 0;
const isFailure = ({ role, text }: TuiMessage): boolean =>
  role === "system" && /^Message failed\b/u.test(text);

/** A command or a `!` line that no model answered. What it printed is not what one wants back. */
function isOnlyCommand(messages: readonly TuiMessage[], at: number, isWritten: boolean): boolean {
  const { text, steered } = messages[at]!;
  if (steered === true || !opensNoTurn(text)) return false;
  const behind = messages.slice(at + 1);
  const next = behind.findIndex(({ role }) => role === "user");
  if (isWritten && next < 0) return false;
  return !(next < 0 ? behind : behind.slice(0, next)).some(
    (message) => isAnswer(message) || isFailure(message),
  );
}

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
  const isWritten = running.trim().length > 0;
  const asked = messages
    .map(({ role }, at) => role === "user" && !isOnlyCommand(messages, at, isWritten))
    .lastIndexOf(true);
  if (asked < 0) return "";
  const rows = withShortKeys(sanitizeExternalTerminalText(messages[asked]!.text))
    .trim()
    .split("\n");
  const question = `\u276F ${rows.slice(0, QUESTION_ROWS).join("\n  ")}${rows.length > QUESTION_ROWS ? " \u2026" : ""}\n\n`;
  const since = messages.slice(asked + 1);
  const answer = since.filter(isAnswer).at(-1);
  const text = isWritten ? running : answer?.text;
  // The last message has no answer, or was cut off: why, and what to do about it.
  const failure = isWritten
    ? undefined
    : since
        .slice(answer === undefined ? 0 : since.indexOf(answer) + 1)
        .filter(isFailure)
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
