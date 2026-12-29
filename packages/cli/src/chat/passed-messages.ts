/**
 * passed-messages.ts: which newer messages the question before /undo still has to name. /undo goes to the newest message that changed
 * files with Omega's file tools. What the commands of later messages did stays, and the person hears that once.
 */
import type { ChatEditReply } from "./types.js";

export class PassedMessages {
  private readonly told = new WeakSet<ChatEditReply>();
  private readonly takenBack = new WeakSet<ChatEditReply>();
  /** `all`: the messages of the chat, oldest first. It grows. */
  constructor(private readonly all: readonly ChatEditReply[]) {}

  /** Those that no word was said about, oldest first. */
  get untold(): readonly ChatEditReply[] {
    return this.all.filter((reply) => !this.told.has(reply) && !this.takenBack.has(reply));
  }
  tell(reply: ChatEditReply): void {
    this.told.add(reply);
  }
  /** This message and all behind it, by their place (`ChatEditReply.nth`). */
  tellFrom(nth: number): void {
    for (const reply of this.all) if ((reply.nth ?? 0) >= nth) this.tell(reply);
  }
  /** /redo has brought this message back, so the next /undo passes over those behind it once more. */
  tellAgainBehind(nth: number): void {
    for (const reply of this.all) if ((reply.nth ?? 0) > nth) this.told.delete(reply);
  }
  /** /rewind has taken back this message and all behind it, and has said what stays of them. */
  takeBackFrom(nth: number): void {
    for (const reply of this.all) if ((reply.nth ?? 0) >= nth) this.takenBack.add(reply);
  }
  /** /rewind has taken back all behind this turn, and has said what stays of it. */
  tellBehindTurn(turn: number): void {
    for (const reply of this.all) if (reply.turn > turn) this.takenBack.add(reply);
  }
}
