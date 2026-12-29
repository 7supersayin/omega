/**
 * The full screen's part of an update: it says the one line of the update watch (../update-watch.ts), and only when
 * nothing runs, no question or menu is open, the message box is empty and nobody has typed for a moment.
 */
import { useEffect, useRef } from "react";
import { markOf, sameTexts } from "../file-marks.js";
import { hasNoRecord } from "../session-saves.js";
import { startIsGood } from "../start-is-good.js";
import type { UpdateLine, UpdateWatch } from "../update-watch.js";

const LOOK_MS = 500;
const FIRST_POLL_MS = 3_000;
const POLL_MS = 60_000;
const POLL_ANYWAY_MS = 60 * 60_000;
const PAUSE_MS = 3_000;

export interface UpdateLineInput {
  /** False in a demo and in a chat that runs somewhere else. */
  readonly enabled: boolean;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Something runs or waits, or a question or a menu is open. */
  readonly busy: boolean;
  readonly readDraft: () => string;
  /** The saved chat that is open, or undefined when nothing of it is saved. */
  readonly savedChat: () => string | undefined;
  readonly say: (line: string) => void;
}

export function useUpdateLine(input: UpdateLineInput): void {
  const live = useRef(input);
  live.current = input;
  const { enabled } = input;
  useEffect(() => startIsGood(), []);
  useEffect(() => {
    if (!enabled) return undefined;
    let watch: UpdateWatch | undefined;
    let waiting: UpdateLine | undefined;
    let nextPoll = Date.now() + FIRST_POLL_MS;
    let draft = live.current.readDraft();
    let typedAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let marks: readonly string[] | undefined;
    let polledAt = 0;
    let isAsking = false;
    let isOver = false;
    /** The files are read only after a change of one of them, and nothing waits for the disk to tell that. */
    const poll = async ({ places, poll: read }: UpdateWatch): Promise<void> => {
      if (places !== undefined) {
        const now = await Promise.all(places.map(markOf));
        const isSame = marks !== undefined && sameTexts(marks, now);
        marks = now;
        if (isOver || (isSame && Math.abs(Date.now() - polledAt) < POLL_ANYWAY_MS)) return;
      }
      polledAt = Date.now();
      const line = read();
      if (line === undefined) return;
      if (waiting === undefined) noteDraft(Date.now()); // nobody looked at the message box until now
      waiting = line;
    };
    const open = async (): Promise<void> => {
      const { openChatUpdateWatch } = await import("../../chat-command/update-notice.js");
      watch = await openChatUpdateWatch(live.current.cwd, live.current.env);
      if (watch !== undefined) nextPoll = 0;
    };
    const noteDraft = (now: number): void => {
      draft = live.current.readDraft();
      typedAt = now;
    };
    /** Looks often only while a line waits to be said. A chat at rest sleeps until the files are due again. */
    const lookLater = (): void => {
      clearTimeout(timer);
      if (isOver) return;
      const untilDue = Math.min(Math.max(nextPoll - Date.now(), LOOK_MS), POLL_MS);
      timer = setTimeout(look, waiting === undefined ? untilDue : LOOK_MS);
      timer.unref?.();
    };
    const look = (): void => {
      const now = Date.now();
      const { busy, readDraft, savedChat, say } = live.current;
      const text = readDraft();
      if (text !== draft) noteDraft(now);
      if (now >= nextPoll) {
        nextPoll = watch === undefined ? Number.POSITIVE_INFINITY : now + POLL_MS;
        if (watch === undefined) open().catch(() => undefined).then(lookLater);
        else if (!isAsking) {
          isAsking = true;
          void poll(watch)
            .catch(() => undefined)
            .then(() => {
              isAsking = false;
              lookLater();
            });
        }
      }
      lookLater();
      if (waiting === undefined || busy || text.length > 0 || now - typedAt < PAUSE_MS) return;
      const line = waiting(savedChat());
      waiting = undefined;
      say(line);
    };
    lookLater();
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [enabled]);
}

/** The id for `omega chat --session`, as in the line the chat ends with; undefined when no message of it is saved. */
export function savedChatId(
  chat: { readonly recordId: string; readonly sessionId: string } | undefined,
  messages: readonly { readonly role: string; readonly text: string }[],
): string | undefined {
  if (chat === undefined || hasNoRecord(chat.recordId)) return undefined;
  return messages.some(({ role, text }) => role === "user" && !/^[/!]/u.test(text))
    ? chat.sessionId
    : undefined;
}
