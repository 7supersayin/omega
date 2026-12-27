import { quotedToCopy } from "../copy-line.js";
import { asTyped, goOnCommand, onNextLine } from "./go-on-command.js";

/**
 * The id of a saved chat in a command that a person copies: as it is, or in quotes, so that a chat somebody named themselves
 * opens too. The id can come from a file of the project, which `--continue` takes: one that no quotes keep stands as SESSION.
 */
export function chatToCopy(sessionId: string): string {
  return quotedToCopy(sessionId) ?? "SESSION";
}

/** How to open the chat again, for a line that ends with it. Scripts read it since 1.0, so its words stay. */
export function resumeWords(sessionId: string): string {
  const { command, note } = goOnCommand();
  return `resume: ${command} (or --session ${chatToCopy(sessionId)})${onNextLine(note)}`;
}

/** What a chat without a person at the terminal ends with once it is saved. */
export const savedChatLineForScripts = (sessionId: string): string =>
  `session saved — ${resumeWords(sessionId)}\n`;

/**
 * How a person goes on with this chat, in one sentence with the command. That is the short one for the newest chat of the folder; while another
 * chat is open there, that one can be newer by then, so the command names this chat.
 */
export function goesOnHere(sessionId: string, isAnotherOpen = false): string {
  const { command, note } = goOnCommand(isAnotherOpen ? { session: sessionId } : {});
  // The command stands last, so a double click or a drag to the end of the line takes all of it and nothing else.
  return `To go on with this chat: ${asTyped(command)}${onNextLine(note)}`;
}

/** What a chat of a person ends with once it is saved. */
export const savedChatLine = (sessionId: string, isAnotherOpen = false): string =>
  `Saved. ${goesOnHere(sessionId, isAnotherOpen)}\n`;
