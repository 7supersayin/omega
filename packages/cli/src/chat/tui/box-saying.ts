import { useCallback, useEffect, useRef, useState } from "react";

/** How long it stands. */
export const BOX_SAYS_MS = 4_000;

export interface BoxSaying {
  readonly said: string | undefined;
  /** `stays`: until the text in the box changes. For what nobody has just done with a key, and so may not be looking for. */
  readonly say: (words: string, stays?: boolean) => void;
}

/**
 * What a key has just done, for the last row of the message box: `Cleared. Up brings it back.` It stands for a moment, or until the
 * text in the box changes. So nothing is printed into the chat that is true only now, and nothing moves.
 */
export function useBoxSaying(draft: {
  readonly read: () => string;
  readonly subscribe: (listener: () => void) => () => void;
}): BoxSaying {
  const [now, setNow] = useState<{ readonly words: string; readonly stays: boolean } | undefined>(
    undefined,
  );
  const beside = useRef("");
  const say = useCallback(
    (words: string, stays = false): void => {
      beside.current = draft.read();
      setNow({ words, stays });
    },
    [draft],
  );
  useEffect(() => {
    if (now === undefined) return undefined;
    const end = (): void => setNow((shown) => (shown === now ? undefined : shown));
    const look = (): void => {
      if (draft.read() !== beside.current) end();
    };
    look(); // a letter can have come before the words were drawn
    const stop = draft.subscribe(look);
    const timer = now.stays ? undefined : setTimeout(end, BOX_SAYS_MS);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [now, draft]);
  return { said: now?.words, say };
}
