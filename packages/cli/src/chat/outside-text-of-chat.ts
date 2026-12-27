/**
 * What the commands that change the chat of a window tell the runtime about text from outside, such as a web page: whether it stands in the open chat
 * (approval-gate.ts, `hasOutsideText`).
 */
export interface OutsideTextOfChat {
  /** The window goes on with an empty chat (/new, /clear, /delete): what was read before stands nowhere in it. Work of the chat before goes on as marked. */
  readonly chatIsNew: () => void;
  /** A chat with steps is in the window again (/resume). Not every step says what it brought, so what this window has read counts for it. */
  readonly chatIsOpened: () => void;
}

/** What the turn has read, for a swarm that goes on when the turn is over. */
export interface ReadsOfTurn {
  readonly keeper: KeepsForMessage;
  /** Where the turn, or the swarm that asks, has read a secret of the person. */
  readonly turnReadEvidence: () => { readonly sensitiveSource?: string };
}

const known = new WeakMap<object, OutsideTextOfChat>();
const reads = new WeakMap<object, ReadsOfTurn>();
export const bindOutsideTextToApp = (app: object, chat: OutsideTextOfChat): void => {
  known.set(app, chat);
};
export const bindReadsToApp = (app: object, turn: ReadsOfTurn): void => {
  reads.set(app, turn);
};
export const readsOfTurnOf = (app: object): ReadsOfTurn | undefined => reads.get(app);
export const outsideTextOf = (app: object): OutsideTextOfChat | undefined => known.get(app);
import type { KeepsForMessage } from "./beside-scope.js";
