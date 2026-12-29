import type { ProjectProviderEntry } from "../../connect/project-provider-boundary.js";
import type { DirectoryTrustDecision } from "../directory-trust.js";
import {
  ALONE_MS,
  type EnterRun,
  type FolderKeys,
  type FolderSays,
} from "./folder-question-keys.js";
import { FIRST_REPEAT_MS } from "./held-key.js";
import type { FolderRead } from "./use-directory-trust-inventory.js";

/** The words of the question about a folder. The first screen says them too, so nothing heavy is loaded here. */

/** One line that answers the question. `id` comes back with the choice, for a caller with more than the two answers. */
export interface TrustAnswer {
  readonly words: string;
  readonly decision: DirectoryTrustDecision;
  readonly id?: string;
}
export const TRUST_ANSWERS: readonly TrustAnswer[] = [
  { words: "Yes", decision: "trusted" },
  { words: "Not now, allow nothing more", decision: "reduced" },
];

/** What the card hands back: a decision (saved only when `remember`), or nothing decided (Esc, Ctrl-C, or `wrote`: a message was sent here). */
export type TrustPromptChoice =
  | { readonly kind: "later"; readonly wrote?: true }
  | {
      readonly kind: "decide";
      readonly decision: DirectoryTrustDecision;
      readonly remember: boolean;
      readonly id?: string /** The models.json providers a `trusted` answer covers. */;
      readonly providers?: readonly ProjectProviderEntry[];
    };

/** The question as it stood on the first screen, for the chat that takes its place. */
export interface FolderBegun {
  /** Since when it has stood there. */
  readonly since: number;
  /** It had stood there for long enough when waiting keys were last read, so a no counts in the chat from its first picture on. */
  readonly hasStood?: boolean;
  /** When Enter came last, as long as no other key came behind it. */
  readonly enterAt?: number | undefined;
  /** What the last Enter was there. */
  readonly enterRun?: EnterRun | undefined;
  /** What the keys have come to, and what the card said about the last one. */
  readonly keys: FolderKeys;
  readonly says?: string | undefined;
  /** What was read of the folder behind the first screen. The chat goes on with it. */
  readonly read?: FolderRead | undefined;
  /**
   * The words about it that stand between the path and the answers, since when, and in which window (`columns x rows`). `isRead`: long
   * enough to be read, and every key from before that has been taken.
   */
  readonly stood?:
    | {
        readonly words: string;
        readonly size: string;
        readonly since: number;
        readonly isRead: boolean;
      }
    | undefined;
  /**
   * Enter took the marked Yes there, once `stood` could be read. The whole question gives this answer if it says the same and no key came
   * behind it: a second Enter would be a key that is held down.
   */
  readonly isYes?: boolean;
  /** It has its answer: nothing was decided, or a no. */
  readonly choice?: TrustPromptChoice;
}

/** `held`: commands are held in the folder. `asks`: they cannot be held here, so each one asks. `free`: they are neither held nor asked about. */
export type TrustReach = "held" | "asks" | "free";
/** What a yes means, in the words that are true on this computer. */
export const TRUST_MEANS: Readonly<Record<TrustReach, readonly [string, string]>> = {
  held: [
    "It can then run this project's own tests and scripts without asking.",
    "They can change files here, read your other files and use the internet.",
  ],
  asks: [
    "Omega then follows this project's own instructions.",
    "It still asks before it runs a command.",
  ],
  free: [
    "It can then run this project's own tests and scripts without asking.",
    "They can read and change all your files and use the internet.",
  ],
};
/** Up to so many columns those words are one text. */
export const COMPACT_UP_TO_COLUMNS = 60;
/** In a window of so many rows at the most the question has no empty row. */
export const SHORT_UP_TO_ROWS = 17;

/** The title, by the last part of the path; without a `name` that can be drawn as it is, it leaves it out. */
export function folderTitle(name: string | undefined, fits: (words: string) => boolean): string {
  return (
    [
      ...(name === undefined ? [] : [`Do you trust the folder ${name}?`]),
      "Do you trust the folder?",
    ].find(fits) ?? "Trust the folder?"
  );
}

/** The last line of the card while words stand in the message line and no key was meant for the question since. */
export const TRUST_ENTER_SENDS = "Enter sends your message";
/** Stands before it while a message waits and nothing is typed. */
export const TRUST_ARROWS_ANSWER = "Up or Down to answer";
/** Said when a number or a word has moved the mark: neither of them answers. */
export const TRUST_ENTER_TAKES = "Press Enter to choose it.";
export { START_READABLE_MS } from "./folder-question-start.js";
/** Stands in the place of the keys while no Enter answers yet: the answers are quiet until then, and the first Enter behind it counts. */
export const TRUST_TOO_EARLY = "One moment ...";
/** From so many seconds on a start says how long it has taken: then a person sees that it goes on. */
const TIMED_FROM_S = 3;
/**
 * The row below the answers while no Enter counts: why, and behind an Enter that came too soon what to do. `taken`: the yes was given, and
 * waits for the chat. `loadsFor`: the chat has been loading for so many seconds.
 */
export function waitWords(
  why: "starting" | "taken" | "soon",
  wasPressed: boolean,
  loadsFor = 0,
): string {
  const time = loadsFor < TIMED_FROM_S ? "" : `, ${loadsFor} s`;
  if (why === "taken") return `Yes, as soon as Omega has started${time}`;
  if (why === "starting") return `${wasPressed ? "Not yet: " : ""}Omega is still starting${time}`;
  return wasPressed ? "Wait a moment, then press Enter once" : TRUST_TOO_EARLY;
}
/** Stands in the place of the keys behind an Enter that did nothing, once the next one counts: else that one seems to have been lost. */
export const TRUST_NOW_PRESS = "Now press Enter once · Esc back";
/** So long (ms) after an Enter that did nothing, which was `run`, the next one counts (`enterBehind`). Sooner it could be a held key. */
export const nextEnterAfterMs = (run: EnterRun | undefined): number =>
  run === undefined || run === "early" ? FIRST_REPEAT_MS : ALONE_MS;
/** The same for a key that was typed while the chat was stopped from another window. */
export const TRUST_AFTER_STOP = "the chat was stopped: press it again";
/** The same for a key that was held down since before that. */
export const TRUST_KEY_HELD = "Let go for a second, then press Enter once";
/** Said while nothing is marked, in a row of its own: then Enter chooses nothing. */
export const TRUST_CHOOSE = "Choose with Up or Down, then Enter.";
/** What a key did, and while nothing is marked what to press, in one row. */
export function saidInOneRow(
  says: string | undefined,
  isUnmarked: boolean,
  fits: (row: string) => boolean,
): string | undefined {
  if (!isUnmarked) return says;
  const both = says === undefined ? TRUST_CHOOSE : `${says} · ${TRUST_CHOOSE}`;
  return fits(both) ? both : TRUST_CHOOSE;
}

/** The last line while an answer in words stands there. */
export const ENTER_SAYS = {
  leave: "Enter leaves Omega",
  later: "Enter answers with it",
  no: "Enter answers with it",
  yes: "Enter answers with it",
  mark: "Enter marks Yes",
} as const;
/** What the card says about a key (folder-question-keys.ts). */
export const TRUST_SAYS: Readonly<Record<FolderSays, (key: string) => string>> = {
  early: () => TRUST_TOO_EARLY,
  choose: () => TRUST_CHOOSE,
  enter: () => TRUST_ENTER_TAKES,
  none: (key) => `there is no ${key} here`,
  second: () => TRUST_KEY_HELD,
  side: () => "delete your text to answer here",
  alt: () => "press the key without Option or Alt",
  stop: () => TRUST_AFTER_STOP,
  pasted: () => "part of your paste: choose again",
  "pasted-words": () => "part of your paste: press Enter again",
};
