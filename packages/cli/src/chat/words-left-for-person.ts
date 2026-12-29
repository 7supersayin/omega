import type { ChatWordsLeft } from "../chat-words-left.js";

const NUMBERS = ["One file", "Two files", "Three files"];

/**
 * Where some words of a deleted chat still are, for the person who deleted it, and what they can do about it: the same places as
 * `chatWordsLeftText` names, without the names of fields. No line when nothing is left. `shown` is a path as a line may show it.
 */
export function wordsLeftForPerson(
  left: ChatWordsLeft,
  shown: (file: string) => string,
): readonly string[] {
  const answers = (files: readonly string[]): string[] =>
    files.map((file) => `${shown(file)} (earlier questions and answers)`);
  const typed = `${shown(left.promptFile)} (what you typed)`;
  const sure = [
    ...(left.turns > 0 ? answers(left.turnFiles) : []),
    ...(left.prompts > 0 ? [typed] : []),
    ...left.drafts.map((file) => `${shown(file)} (typed and not sent)`),
  ];
  const perhaps = [
    ...(left.unclearTurns > 0 ? answers(left.unclearFiles) : []),
    ...(left.unclearPrompts > 0 ? [typed] : []),
    ...left.unread.map(({ file, code }) => `${shown(file)} (it cannot be read: ${code})`),
    ...(left.unreadPrompts === undefined
      ? []
      : [`${shown(left.promptFile)} (it cannot be read: ${left.unreadPrompts})`]),
    ...(left.unreadConfig === undefined
      ? []
      : [`a file that ${shown(left.unreadConfig)} names (that one cannot be read)`]),
  ].filter((place) => !sure.includes(place));
  const count = sure.length + perhaps.length;
  return [
    ...(sure.length === 0
      ? []
      : [
          `${NUMBERS[sure.length - 1] ?? `${sure.length} files`} on this computer still ${sure.length === 1 ? "holds" : "hold"} some of its words: ${listed(sure)}.`,
        ]),
    ...(perhaps.length === 0
      ? []
      : [
          `${sure.length === 0 ? "Some of its words can still be on this computer" : "Some can be here, too"}: ${listed(perhaps)}.`,
        ]),
    ...(count === 0
      ? []
      : [
          `Omega does not take them out by itself. You can: close every window of Omega, then delete the lines with these words from ${count === 1 ? "that file" : "those files"}.`,
        ]),
    ...left.servers.map(
      (server) =>
        `The server at ${server} can have copies. Only whoever runs it can take them out there.`,
    ),
  ];
}

const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
