/**
 * What a chat recalls for a message is no part of what memory keeps of that message (recalled-facts.ts). This view keeps it out
 * both ways: a message is written without it, and one that an earlier version wrote with it is read without it. So a fact
 * reaches the model from the memory that holds it, and from nowhere else once that one is erased.
 */
import type { MemoryRecord, MemorySearchResult, MemoryStore } from "@omega/core";
import { ownField, regExpMatchAll } from "../own-fields.js";
import { isFixedMember } from "./fixed-member.js";
import { ownWords } from "./recalled-facts.js";

/** The bounded lookup a store may offer beside `list()` (chat-user-memory.ts reads through it too). */
const FIND_LIVE = Symbol.for("omega.memory.findLive");

/** `record` with the person's own words; `record` itself when nothing had been recalled for it. */
function withOwnWords<R extends { readonly content: MemoryRecord["content"] }>(record: R): R {
  if (typeof record.content !== "string") return record;
  const words = ownWords(record.content);
  return words === record.content ? record : { ...record, content: words };
}

const hasWords = (record: MemoryRecord): boolean => record.content !== "";

/** The memory of a chat. Work on the whole file (`unfilteredChatMemory`), such as an erase, still sees what is stored. */
export function withOwnWordsOnly<S extends MemoryStore>(inner: S): S {
  const read = (records: readonly MemoryRecord[]): MemoryRecord[] =>
    records.map(withOwnWords).filter(hasWords);
  return new Proxy(inner, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function" || property === "constructor") return value;
      if (property === "put") {
        return (
          record: Parameters<MemoryStore["put"]>[0],
          ...rest: unknown[]
        ): Promise<MemoryRecord> =>
          value.call(target, withOwnWords(record), ...rest) as Promise<MemoryRecord>;
      }
      if (property === "search") {
        return async (...asked: unknown[]): Promise<MemorySearchResult[]> =>
          ((await value.apply(target, asked)) as MemorySearchResult[])
            .map((hit) => {
              const record = withOwnWords(hit.record);
              keepIfSent(record);
              return record === hit.record ? hit : { ...hit, record };
            })
            .filter((hit) => hasWords(hit.record));
      }
      if (property === "list" || property === FIND_LIVE) {
        return async (...asked: unknown[]): Promise<MemoryRecord[]> =>
          read((await value.apply(target, asked)) as MemoryRecord[]);
      }
      return isFixedMember(target, property) ? value : (value.bind(target) as unknown);
    },
  });
}

/**
 * Messages that the person sent in an earlier chat of the folder and that a search of this one gave back, by the id of their record.
 * Only the chat writes such a record, with nothing in it but the message, and says so in its metadata. An answer of Omega's is none.
 */
const sentEarlier = new Map<string, string>();
const MOST_SENT = 1_000;
/** What turn-checkpoint.ts writes into such a record. It is not imported: it loads the gate, and the gate loads this file. */
const SENT = { field: "checkpointSource", by: "omega-chat/turn-checkpoint" } as const;

function keepIfSent({ id, content, metadata }: MemoryRecord): void {
  if (typeof content !== "string" || metadata === undefined) return;
  if (ownField(metadata, SENT.field) !== SENT.by) return;
  if (sentEarlier.size >= MOST_SENT) sentEarlier.clear();
  sentEarlier.set(id, content.trim());
}

/** The start of a row of memory in a request, up to the words of the record (renderLegacyContextPack in @omega/memory). */
const ROW =
  /^- \[mem:([^\]\s]+)\] \[workspace\] score=\S+ reason=[^\n]*? written=\S+ (?:Said earlier, not a request now: )?/gmu;

/** `text` without the rows of memory that hold a message of an earlier chat and nothing else, and those messages. */
export function withoutSentEarlier(text: string): {
  readonly rest: string;
  readonly messages: readonly string[];
} {
  const messages: string[] = [];
  if (sentEarlier.size === 0 || !text.includes("- [mem:")) return { rest: text, messages };
  let rest = "";
  let from = 0;
  for (const row of regExpMatchAll(text, ROW)) {
    const message = sentEarlier.get(row[1]!);
    const begin = row.index + row[0].length;
    if (message === undefined || message === "" || row.index < from) continue;
    // One of several lines can hold a file or a letter that the person pasted there: it counts as something that was read.
    if (message.includes("\n")) continue;
    const end = begin + message.length;
    // A row that was cut, or that goes on with other words, is not this message alone.
    if (!text.startsWith(message, begin) || (end < text.length && text[end] !== "\n")) continue;
    rest += text.slice(from, row.index);
    from = end;
    messages.push(message);
  }
  return { rest: rest + text.slice(from), messages };
}
