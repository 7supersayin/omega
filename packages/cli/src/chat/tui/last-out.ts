/**
 * The last message of the person leaves the chat, because another one takes its place (Esc twice), and comes back (`/rewind`). What this
 * window has to do with it; `replaced-message.ts` keeps the words.
 */
import type { Message } from "@omega/core";
import type { ReplacedMessages } from "../replaced-message.js";
import { broughtBackLine, inPlaceOfLine } from "../rewind-list.js";
import type { ChatTuiController } from "./types.js";

export interface ChatOfLastOut {
  readonly kept: ReplacedMessages;
  readonly history: () => Message[];
  /** The messages of the person with their places in `history`. */
  readonly messages: () => readonly { readonly text: string; readonly index: number }[];
  readonly isBusy: () => boolean;
  readonly lookForDeletion: () => Promise<unknown>;
  /** Takes the last message with its answer out of the chat. */
  readonly takeOut: () => Promise<void>;
  /** Saves the chat; undefined where no chat is saved. */
  readonly saver: () => (() => Promise<boolean>) | undefined;
  /** Another message stands in `history` now. */
  readonly cameBack: () => void;
}

export function createLastOut(
  chat: ChatOfLastOut,
): Required<Pick<ChatTuiController, "takeLastOut" | "replacedMessages" | "bringBack">> {
  const { kept } = chat;
  return {
    async takeLastOut(message) {
      const stays = (why: string) => ({
        ok: false,
        note: `Your earlier message stays: ${why}. This one goes behind it.`,
      });
      if (chat.isBusy()) return stays("Omega still works");
      await chat.lookForDeletion();
      const rows = chat.messages();
      const last = rows.at(-1);
      if (rows.length !== message.turn || last === undefined || last.text !== message.text)
        return stays("something came after it");
      const id = await kept.keep(message.turn - 1, chat.history().slice(last.index));
      if (id === undefined) return stays("the chat could not be saved");
      await chat.takeOut();
      if (chat.messages().length !== message.turn - 1) {
        await kept.drop(id);
        return stays("the chat could not be changed");
      }
      return { ok: true, note: inPlaceOfLine(message.text) };
    },
    replacedMessages: () => kept.words(),
    async bringBack(nth) {
      if (chat.isBusy())
        return {
          ok: false,
          note: "Omega still works, so nothing came back. Stop it with Esc, then send /rewind again.",
        };
      const save = chat.saver();
      const swapped = save === undefined ? "changed" : await kept.bringBack(nth, save);
      if (swapped === "changed")
        return {
          ok: false,
          note: "That message cannot come back any more: the chat before it has changed.",
        };
      if (swapped === "not saved")
        return { ok: false, note: "The chat could not be saved, so nothing came back." };
      chat.cameBack();
      return { ok: true, note: broughtBackLine(swapped) };
    },
  };
}
