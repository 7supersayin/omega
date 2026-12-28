/**
 * The messages that another one took the place of (Esc twice), each with its answer. They are out of the chat, so no model gets them, but
 * the chat keeps them where it is saved: `/rewind` brings one back, also after a new start, and then keeps what stood in its place in the
 * same way.
 */
import { createHash } from "node:crypto";
import type { DurableRunRecord, DurableRunStore, JsonValue, Message } from "@omega/core";
import { changeReplaced, replacedIn, type ReplacedRows } from "./replaced-in-record.js";
import {
  CHAT_TRANSCRIPT_METADATA_KEY,
  restoreTranscript,
  transcriptMessages,
} from "./session-controls.js";
import { typedWords } from "./steer-delivery.js";

export interface ChatOfReplaced {
  readonly history: () => Message[];
  /** Where the chat is saved. */
  readonly saved: () => { readonly store: DurableRunStore; readonly recordId: string } | undefined;
  /** The messages of the person with their places in `history`. */
  readonly messages: () => readonly { readonly message: Message; readonly index: number }[];
}

const savedForm = (rows: readonly Message[], recordId?: string): readonly JsonValue[] =>
  transcriptMessages(rows, recordId) as unknown as readonly JsonValue[];

const messagesOf = (rows: readonly JsonValue[]): Message[] =>
  restoreTranscript({
    metadata: { [CHAT_TRANSCRIPT_METADATA_KEY]: rows },
  } as unknown as DurableRunRecord);

const wordsOf = (rows: readonly Message[]): string => {
  const content = rows.find(({ role }) => role === "user")?.content;
  return typeof content === "string" ? typedWords(content) : "";
};

export class ReplacedMessages {
  readonly #chat: ChatOfReplaced;
  /** The rows as this window had them, with the steps of the answer, which a saved chat does not have. */
  readonly #asTheyWere = new Map<string, readonly Message[]>();

  constructor(chat: ChatOfReplaced) {
    this.#chat = chat;
  }

  /** The words of those that fit in again where they stood, the newest first. */
  words(): readonly string[] {
    return this.#fitting().map((entry) => wordsOf(this.#rowsOf(entry)));
  }

  /** `rows` are about to go out of the chat, behind `turns` messages of the person. Undefined when they cannot be saved. */
  async keep(turns: number, rows: readonly Message[]): Promise<string | undefined> {
    const chat = this.#chat.saved();
    if (chat === undefined) return undefined;
    try {
      const id = await changeReplaced(chat.store, chat.recordId, {
        add: { turns, before: this.#digestOf(turns), rows: savedForm(rows, chat.recordId) },
      });
      this.#asTheyWere.set(id, rows);
      return id;
    } catch {
      return undefined;
    }
  }

  /** It stayed in the chat after all, or is in it again. */
  async drop(id: string): Promise<void> {
    const chat = this.#chat.saved();
    this.#asTheyWere.delete(id);
    if (chat !== undefined)
      await changeReplaced(chat.store, chat.recordId, { without: id }).catch(() => undefined);
  }

  /** The chat was deleted; its record has nothing of it any more. */
  forget(): void {
    this.#asTheyWere.clear();
  }

  /**
   * Brings one back, `nth` of {@link words}, and keeps what stood there since. At no moment is one of the two in neither place: what goes
   * out is kept first, and what comes in is taken from the list last. `save` saves the chat. Gives the words of both.
   */
  async bringBack(
    nth: number,
    save: () => Promise<boolean>,
  ): Promise<{ readonly back: string; readonly out: string } | "changed" | "not saved"> {
    const entry = this.#fitting()[nth];
    if (entry === undefined) return "changed";
    const history = this.#chat.history();
    const at = this.#chat.messages()[entry.turns]?.index ?? history.length;
    const since = history.slice(at);
    const rows = this.#rowsOf(entry);
    const kept = since.length === 0 ? "" : await this.keep(entry.turns, since);
    if (kept === undefined) return "not saved";
    history.splice(at, history.length, ...rows);
    if (!(await save())) {
      history.splice(at, history.length, ...since);
      if (kept !== "") await this.drop(kept);
      return "not saved";
    }
    await this.drop(entry.id);
    return { back: wordsOf(rows), out: wordsOf(since) };
  }

  #rowsOf(entry: ReplacedRows): readonly Message[] {
    return this.#asTheyWere.get(entry.id) ?? messagesOf(entry.rows);
  }

  #fitting(): readonly ReplacedRows[] {
    const chat = this.#chat.saved();
    if (chat === undefined) return [];
    const count = this.#chat.messages().length;
    return replacedIn(chat.store, chat.recordId).filter(
      ({ turns, before, rows }) =>
        turns <= count && this.#digestOf(turns) === before && !this.#stillStands(turns, rows),
    );
  }

  /** This window has it in the chat still: another one took it out. */
  #stillStands(turns: number, rows: readonly JsonValue[]): boolean {
    const at = this.#chat.messages()[turns]?.index;
    if (at === undefined) return false;
    const words = (list: readonly Message[]): string =>
      JSON.stringify(list.map(({ role, content }) => [role, content]));
    const saved = messagesOf(rows);
    const here = messagesOf(savedForm(this.#chat.history().slice(at)));
    return words(here.slice(0, saved.length)) === words(saved);
  }

  /** The message in front of the place, as it is saved: it is the same one after a new start. */
  #digestOf(turns: number): string {
    const message = this.#chat.messages()[turns - 1]?.message;
    if (message === undefined) return "";
    return createHash("sha256")
      .update(String(transcriptMessages([message])[0]?.content))
      .digest("hex");
  }
}
