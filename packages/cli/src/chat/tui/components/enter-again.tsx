import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

const SAID_MS = 4_000;

/** Why the message is still in the box: its Enter came right behind an answer, or it came in one piece with other lines. */
export const NOT_SENT = {
  again: "Not sent yet. Enter sends it.",
  lines: "Not sent yet. Enter sends all of it.",
  wait: "Not sent yet. Wait two seconds, then press Enter once.",
} as const;

export interface EnterAgain {
  readonly said: keyof typeof NOT_SENT | undefined;
  /** `wait`: one Enter more sends nothing either, for it comes too soon behind this one. */
  readonly say: (what?: "again" | "wait") => void;
  /**
   * The same for lines that were typed or pasted while the chat could not read them. It stays until they are sent or deleted:
   * whoever types on without a pause would never see it otherwise.
   */
  readonly stay: () => void;
  readonly end: () => void;
}

/**
 * Says that an Enter did not send the message: for a moment, or as long as lines stand there. `linesKept`: the screen before
 * this one said it about lines, and they stand in this box now.
 */
export function useEnterAgain(linesKept = false): EnterAgain {
  const [said, setSaid] = useState<EnterAgain["said"]>(linesKept ? "lines" : undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const areLines = useRef(linesKept);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = useCallback((what: "again" | "wait" = "again") => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaid(areLines.current ? "lines" : undefined), SAID_MS);
    setSaid(what);
  }, []);
  const stay = useCallback(() => {
    clearTimeout(timer.current);
    areLines.current = true;
    setSaid("lines");
  }, []);
  const end = useCallback(() => {
    clearTimeout(timer.current);
    areLines.current = false;
    setSaid(undefined);
  }, []);
  return { said, say, stay, end };
}

/** The message was sent or deleted: the next one has not been tried yet. The last row of the box says the words. */
export function EnterAgainEnds({
  enterAgain,
  draftStore,
}: {
  readonly enterAgain: EnterAgain;
  readonly draftStore: {
    readonly subscribe: (listener: () => void) => () => void;
    readonly hasNonWhitespace: () => boolean;
  };
}) {
  const waits = useSyncExternalStore(draftStore.subscribe, draftStore.hasNonWhitespace);
  const { end } = enterAgain;
  useEffect(() => {
    if (!waits) end();
  }, [waits, end]);
  return null;
}
