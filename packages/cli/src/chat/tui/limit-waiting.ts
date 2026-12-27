/**
 * The chat's side of waiting out a used-up limit (limit-wait.ts): it begins with the question or with the person's choice,
 * ends with Esc or any message, and goes on with the work at the time, at most once while nobody is there.
 */
import { type LimitWait, startLimitWait, type WaitChoice, wentOnLine } from "../limit-wait.js";

export interface LimitWaitingChat {
  /** For the bottom row: until when the chat waits, or undefined when it no longer does. */
  readonly showWait: (until: number | undefined) => void;
  /** Until when another window has noted the same plan as used up. */
  readonly notedEnd: () => number | undefined;
  /** The branch and the last commit of the project; undefined where there is none. */
  readonly projectState: () => Promise<string | undefined>;
  /** For the next start, when the window is closed meanwhile; undefined when nothing waits any more. */
  readonly note: (work: { readonly since: number; readonly until: number } | undefined) => void;
  /** The chat that is open: the work belongs to one. */
  readonly chatId: () => string;
  /** Takes up the work: the refused message again, or what had begun when it is undefined. `line` tells the person. */
  readonly goOn: (refused: string | undefined, line: string) => unknown;
  /** The work stays where it is, and the person is asked, with `why` above the question. */
  readonly askAgain: (why: string) => void;
}

/** Somebody worked on in the project: what Omega would do now was meant for another state of it. */
export const PROJECT_CHANGED =
  "The project has new commits or another branch, so I did not go on by myself.";

export interface LimitWaiting {
  /** The chat went on by itself, and nobody has pressed a key since. */
  readonly wentOnAlone: boolean;
  /** That, or the project has moved on: nothing happens by itself again before somebody has pressed a key. */
  readonly needsPerson: boolean;
  /** Waiting is one of the ways on of the question, or what the chat does. */
  readonly isOffered: boolean;
  /** The person chose to wait, and the question is gone. */
  readonly isChosen: boolean;
  /** The question is on the screen; a choice that happens by itself waits from now on. */
  offered(choice: WaitChoice | undefined, refused: string | undefined, since?: number): void;
  chosen(choice: WaitChoice): void;
  /** Somebody is at the question: nothing happens by itself any more, and waiting can still be chosen. */
  hold(): void;
  /** Esc, a message or another way on. True when the chat did wait. */
  stop(): boolean;
  /** Omega ends: the work waits on for the next start. */
  close(): void;
  personIsHere(): void;
}

export function createLimitWaiting(
  chat: LimitWaitingChat,
  start: typeof startLimitWait = startLimitWait,
): LimitWaiting {
  let wait: LimitWait | undefined;
  let work:
    | {
        readonly refused: string | undefined;
        readonly project: Promise<string | undefined>;
        readonly chatId: string;
        readonly since: number;
      }
    | undefined;
  let wentOnAlone = false;
  let isHeldBack = false;
  let isChosen = false;
  const project = (): Promise<string | undefined> => chat.projectState().catch(() => undefined);

  const hold = (): boolean => {
    const waited = wait !== undefined;
    wait?.stop();
    wait = undefined;
    if (waited) chat.showWait(undefined);
    return waited;
  };
  const stop = (): boolean => {
    if (work !== undefined) chat.note(undefined);
    work = undefined;
    isChosen = false;
    return hold();
  };
  const begin = (until: number): void => {
    if (work === undefined || wait !== undefined) return;
    const own = work;
    const mine = start({
      until,
      notedEnd: chat.notedEnd,
      onLater: (later) => {
        chat.showWait(later);
        chat.note({ since: own.since, until: later });
      },
      onTime: ({ sleptUntil }) => {
        void Promise.all([own.project, project()]).then(([before, now]) => {
          if (work !== own || wait !== mine) return; // the person was faster
          stop();
          if (own.chatId !== chat.chatId()) return;
          if (before !== now) {
            isHeldBack = true;
            chat.askAgain(PROJECT_CHANGED);
            return;
          }
          wentOnAlone = true;
          chat.goOn(own.refused, wentOnLine(sleptUntil));
        });
      },
    });
    wait = mine;
    chat.showWait(until);
  };
  return {
    get wentOnAlone() {
      return wentOnAlone;
    },
    get needsPerson() {
      return wentOnAlone || isHeldBack;
    },
    get isOffered() {
      return work !== undefined;
    },
    get isChosen() {
      return isChosen;
    },
    offered(choice, refused, since = Date.now()) {
      stop();
      if (choice === undefined) return;
      work = { refused, project: project(), chatId: chat.chatId(), since };
      chat.note({ since: work.since, until: choice.until });
      if (choice.byItself === true) begin(choice.until);
    },
    chosen({ until }) {
      const own = work;
      if (own !== undefined && until <= Date.now()) {
        stop();
        chat.goOn(own.refused, wentOnLine(undefined)); // the person says so, whatever the project looks like
        return;
      }
      begin(until);
      isChosen = wait !== undefined;
    },
    hold: () => void hold(),
    close: () => wait?.stop(),
    stop,
    personIsHere() {
      wentOnAlone = false;
      isHeldBack = false;
    },
  };
}
