/** look-again-words.ts: what is said when a write waits because its file has changed (files-seen.ts). */

/** The model reads this. */
export const lookAgainFirst = (name: string): string =>
  `Not written: ${name}${CHANGED}. Read it again, and make your change on the new text.`;
const CHANGED = " has changed since you read it, and this would have written over that";

/** The name of the file in {@link lookAgainFirst}; undefined for any other error. */
export function changedSinceRead(error: string): string | undefined {
  const at = error.indexOf(CHANGED);
  return error.startsWith("Not written: ") && at > 0
    ? error.slice("Not written: ".length, at)
    : undefined;
}
