import type { FolderKeys } from "./folder-question-keys.js";

/** What the first screen needs of the question about a folder. All the rest of it is loaded only where somebody is asked. */

/** At a start nothing that comes before the question has stood for this long (ms) says yes: people type into the box that was there. */
export const START_READABLE_MS = 600;

export const NO_KEY_YET: FolderKeys = {
  isNamed: false,
  isOwnGone: false,
  last: "words",
  typed: "",
  isByHand: false,
  begun: "",
  begunAt: Number.NEGATIVE_INFINITY,
  enterAt: Number.NEGATIVE_INFINITY,
};
