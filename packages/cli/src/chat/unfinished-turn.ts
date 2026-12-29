/**
 * Saves a turn while it runs. A chat whose process ends in the middle of one (a crash, a closed terminal, a machine that
 * restarts) had saved nothing of it, not even the question, however many tools had run. The save at the end of the turn
 * takes the place of this one.
 */
import type { Message } from "@omega/core";
import { ownField } from "../own-fields.js";
import { createRunningSteps } from "./running-steps.js";
import { endedTurnRow, type EndedTurnSteps } from "./turn-checkpoint.js";
import { LAST_STEPS_CAN_BE_MISSING } from "./turn-work.js";
import { TURN_LOST } from "./turn-work-done.js";

/**
 * So long after the request went out the chat is saved with the question, so that it has it when it is opened again after its process
 * ended while the first word was still waited for. Not before the request: a long chat takes a fifth of a second to write, and the
 * answer would come that much later.
 */
const BEHIND_REQUEST_MS = 250;
/** The same where a turn begins and nobody says when its request goes out. */
export const BEFORE_REQUEST_MS = 1_000;

/** Calls that come close together are saved once. */
const FIRST_WAIT_MS = 500;
/** A step that can change something waits so long at most until its beginning is saved. A store that hangs does not hold the work up. */
const BEGIN_WAIT_MS = 1_000;
/** A long chat takes long to write: it is then written less often, so that the writes take a twentieth of the time. */
const REST_PER_WRITE = 20;

export interface UnfinishedTurn {
  /** The model is asked: `save` writes the chat with the question in a moment. Only the first request of a turn counts. */
  asked(save: () => Promise<unknown>, afterMs?: number): void;
  /** Something ran or began to run: saves it in a moment. The calls are read then, not now. */
  note(read: () => EndedTurnSteps): void;
  /**
   * A step that can change something is about to run. Resolves when it stands on the disk, so that a chat whose process ends in its
   * first moment knows that it may have run. The steps go into their own file at once; the whole chat is written only for the first one
   * of a turn, because it has to name that file.
   */
  begins(read: () => EndedTurnSteps): Promise<void>;
  /** The turn has ended. Resolves when no write of it is on its way any more. */
  end(): Promise<void>;
  /** The chat is being deleted: nothing of this turn stays beside it. */
  wipe(): void;
}

/** Said once in a turn whose steps cannot be written. */
export const STEPS_NOT_KEPT =
  "The steps of this message cannot be written beside the chat: the disk is full, or its folder is not writable. Omega works on. If it is cut off now, the chat knows only the newest steps.";

/**
 * `save` writes the chat as it stands with `row` behind the question; a failed write is left to the save at the end. `folder` is
 * where the steps stand meanwhile (running-steps.ts); `sayNotKept` tells the person when they cannot.
 */
export function createUnfinishedTurn(
  save: (row: Message) => Promise<unknown>,
  folder: () => string | undefined = () => undefined,
  sayNotKept: () => void = () => undefined,
): UnfinishedTurn {
  let steps = createRunningSteps(folder);
  let isSaid = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let later: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();
  let again = false;
  let busy = false;
  /** What the last look at the steps took, and the last write of the whole chat; when that one had ended. */
  let stepsMs = 0;
  let saveMs = 0;
  let savedAt = 0;
  let read: Parameters<UnfinishedTurn["note"]>[0] | undefined;
  /** Whether this turn has asked, and the timer until its question is saved. */
  let isAsked = false;
  /** Whether the saved chat has a row of this turn: what begins later is found by it. */
  let isKept = false;
  let question: ReturnType<typeof setTimeout> | undefined;
  const plan = (): void => {
    timer = setTimeout(() => write(), Math.max(FIRST_WAIT_MS, stepsMs * REST_PER_WRITE));
    timer.unref?.();
  };
  const stopWaiting = (): void => {
    for (const waiting of [timer, later]) if (waiting !== undefined) clearTimeout(waiting);
    timer = undefined;
    later = undefined;
  };
  const write = (isBeginning = false): void => {
    stopWaiting();
    const now = read?.();
    if (now === undefined) return;
    const started = Date.now();
    const row = endedTurnRow(TURN_LOST, now, { note: LAST_STEPS_CAN_BE_MISSING });
    if (row === undefined) return;
    const own = steps;
    const kept = own.keep(row);
    stepsMs = Date.now() - started;
    if (!own.isDue()) return;
    // Only the whole chat rests: the steps stand in their files already.
    const begun = Date.now();
    const rest = isBeginning && !isKept ? 0 : savedAt + saveMs * REST_PER_WRITE - begun;
    if (busy) again = true;
    else if (rest > 0) {
      later = setTimeout(() => write(), rest);
      later.unref?.();
    }
    if (busy || rest > 0) return;
    clearTimeout(question); // it is written with them
    follow(
      begun,
      save(kept).then((saved) => {
        if (isWritten(saved)) {
          own.isSaved();
          if (own === steps) isKept = true;
        }
        if (isOfDeletedChat(saved)) own.wipe();
        if (own !== steps || !own.hasFailed() || isSaid) return;
        isSaid = true;
        sayNotKept();
      }),
    );
  };
  /** One write of the whole chat at a time, and the next one after a rest. */
  const follow = (begun: number, saving: Promise<unknown>): void => {
    busy = true;
    writing = saving
      .catch(() => undefined)
      .then(() => {
        busy = false;
        savedAt = Date.now();
        saveMs = savedAt - begun;
        if (again && read !== undefined && timer === undefined) plan();
        again = false;
      });
  };
  return {
    asked(saveQuestion, afterMs = BEHIND_REQUEST_MS) {
      if (isAsked) return;
      isAsked = true;
      question = setTimeout(() => {
        if (!busy) follow(Date.now(), saveQuestion());
      }, afterMs);
      question.unref?.();
    },
    note(next) {
      read = next;
      if (timer === undefined) plan();
    },
    async begins(next) {
      read = next;
      const own = steps;
      if (!isKept) await within(writing, BEGIN_WAIT_MS); // the question can be on its way
      if (own !== steps) return;
      write(true);
      if (!isKept) await within(writing, BEGIN_WAIT_MS);
    },
    end() {
      read = undefined;
      isAsked = false;
      isKept = false;
      clearTimeout(question);
      stopWaiting();
      steps = createRunningSteps(folder);
      isSaid = false;
      return writing;
    },
    wipe: () => steps.wipe(),
  };
}

/** Ends with `work`, or after `ms`. */
async function within(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/** The store can be busy, or the disk full: a save does not throw then, it says so, and the next step tries again. */
const isWritten = (saved: unknown): boolean =>
  typeof saved !== "object" || saved === null || ownField(saved, "saved") !== false;

/** What a save says when another window has deleted the chat (session-controls.ts). */
const isOfDeletedChat = (saved: unknown): boolean =>
  typeof saved === "object" && saved !== null && ownField(saved, "isDeleted") === true;
