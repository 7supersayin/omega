import type { DevicePromptInfo } from "./oauth-flow.js";

/** Why what was pasted was no use: it belongs to an older sign-in, it is not the whole address, or the company does not know it. */
export type PasteAgain = "old" | "not-whole" | "refused";

/**
 * For somebody who shows a sign-in on a screen of its own: the address and the code as values, in the place of the lines that a
 * terminal prints. With a card the paste is asked for again until it is right or the person stops.
 */
export interface SignInCard {
  /** The page to open, on any computer. The code or the address that it ends with is asked for next. */
  readonly page: (address: string) => void;
  readonly again: (why: PasteAgain) => void;
  /** The page to sign in on opens in a browser here (`isOpened`), or no browser could be opened. The link is for who asks for it. */
  readonly browser?: (address: string, isOpened: boolean) => void;
  /** Nobody can be reached, and the sign-in tries again by itself at this time; undefined once it goes on. */
  readonly offline?: (nextTryAt: number | undefined) => void;
  /** A code to type on another device. */
  readonly code: (info: DevicePromptInfo) => void;
}
