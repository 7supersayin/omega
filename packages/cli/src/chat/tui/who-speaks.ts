/**
 * Who speaks, said once: what the person wrote is a block of its own, and everything after it is Omega's, until they write again. So the
 * name of Omega stands once in a turn, above the first thing that is really drawn.
 */
import type { TuiMessage } from "./types.js";

type IsDrawn = (message: TuiMessage) => boolean;

/** Omega begins to speak where the person has just spoken, or with the first answer or step of a chat. A notice of the start or a linked steer receipt is nobody's. */
const opens = (message: TuiMessage, isAfterPerson: boolean): boolean =>
  message.steerEchoId === undefined &&
  (isAfterPerson || message.role === "assistant" || message.role === "tool");

/** The messages above which the name stands. */
export function omegaBegins(
  messages: readonly TuiMessage[],
  isDrawn: IsDrawn,
): ReadonlySet<TuiMessage> {
  const begins = new Set<TuiMessage>();
  let speaker: "person" | "omega" | undefined;
  for (const message of messages) {
    if (message.role === "user") speaker = "person";
    else if (speaker !== "omega" && isDrawn(message) && opens(message, speaker === "person")) {
      begins.add(message);
      speaker = "omega";
    }
  }
  return begins;
}

/** Whether what is written now, below these messages, is the first of Omega's part. */
export function omegaIsNext(messages: readonly TuiMessage[], isDrawn: IsDrawn): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user") return true;
    // Any row of Omega's between the last words of the person and here has the name; a notice before them has none.
    if (
      isDrawn(message) &&
      (message.role !== "system" || messages.slice(0, index).some(({ role }) => role !== "system"))
    )
      return false;
  }
  return true;
}

/** An answer that begins with code or a table has an empty row below the name; a sentence stands directly under it. */
export const beginsWithBlock = (text: string): boolean => /^\s*(?:```|~~~|\|)/u.test(text);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (value: number): string => String(value).padStart(2, "0");

/** When something was said, as short as it is clear: `21:37` today, `26 Dec, 21:37` before, with the year when it was another one. */
export function timeSaid(at: number | undefined, now: number = Date.now()): string | undefined {
  if (at === undefined || !Number.isFinite(at)) return undefined;
  const [then, today] = [new Date(at), new Date(now)];
  const clock = `${two(then.getHours())}:${two(then.getMinutes())}`;
  if (then.toDateString() === today.toDateString()) return clock;
  const year = then.getFullYear() === today.getFullYear() ? "" : ` ${then.getFullYear()}`;
  return `${then.getDate()} ${MONTHS[then.getMonth()]}${year}, ${clock}`;
}
