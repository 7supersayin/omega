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

const known = new WeakMap<object, OutsideTextOfChat>();
export const bindOutsideTextToApp = (app: object, chat: OutsideTextOfChat): void => {
  known.set(app, chat);
};
export const outsideTextOf = (app: object): OutsideTextOfChat | undefined => known.get(app);
