/**
 * What a chat says when Omega has stopped and Enter goes on: one word, what happened, what is safe, and the keys that help. Only
 * words; how they look belongs to the screen.
 */
export interface Trouble {
  readonly head: "Not sent" | "Stopped" | "Cut off";
  /** One sentence, without a full stop at its end. */
  readonly what: string;
  readonly safe: string;
  /** Only keys that help, the first one first. Empty once it is over: the words stay as they are, for the row is printed. */
  readonly keys: readonly string[];
}

/** What the message box holds for the next Enter when work was begun. */
export const GO_ON = "go on";

export interface TroubleFacts {
  /** What happened, as a sentence: `OpenAI has trouble right now (error 502).` */
  readonly sentence: string;
  /** Steps that ran, and whether words of the answer are on the screen. */
  readonly steps: number;
  readonly hasWords: boolean;
  /** Messages that wait: the one that failed, and those behind it. */
  readonly messages: number;
  /** Whether another model or account could answer. */
  readonly hasOthers: boolean;
  /** The person is writing something else: their words stay in the box, and what failed is one Up away. */
  readonly isWriting?: boolean;
}

export function troubleOf({
  sentence,
  steps,
  hasWords,
  messages,
  hasOthers,
  isWriting = false,
}: TroubleFacts): Trouble {
  const head = steps > 0 ? "Stopped" : hasWords ? "Cut off" : "Not sent";
  return {
    head,
    what: sentence.trim().replace(/\.$/u, ""),
    safe:
      steps > 0
        ? "What was done so far is kept."
        : hasWords
          ? "What you read above is kept."
          : isWriting
            ? "Your message is one Up away."
            : messages > 1
              ? `Your ${messages} messages are back in the box.`
              : "Your message is back in the box.",
    keys: [
      isWriting
        ? steps > 0 || hasWords
          ? "Enter sends what you write"
          : "Up brings it back"
        : steps > 0 || hasWords
          ? "Enter goes on"
          : "Enter sends it again",
      ...(hasOthers ? ["Down takes another model"] : []),
    ],
  };
}

/** The same trouble once more: it is counted, and no second row is printed. */
export const isSameTrouble = (one: Trouble, other: Trouble): boolean =>
  one.head === other.head && one.what === other.what && one.safe === other.safe;

/** The same in one line, for the chat without the full screen, for copying and for the saved chat. */
export const troubleText = ({ what, safe }: Trouble): string => `${what}. ${safe}`;
