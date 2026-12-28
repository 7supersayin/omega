/**
 * Where a saved chat keeps the messages that another one took the place of, with their answers (replaced-message.ts). They stand beside its
 * messages, so they are there again after a new start, and they go with the chat when it is deleted.
 */
import { randomUUID } from "node:crypto";
import type { DurableRunRecord, DurableRunStore, JsonObject, JsonValue } from "@omega/core";
import { ownField } from "../own-fields.js";
import { savedUnder } from "./session-saves.js";
import { canReadModifyWrite } from "./session-route.js";

const REPLACED = "replacedMessages";
const KEPT_AT_MOST = 100;

export interface ReplacedRows {
  readonly id: string;
  /** When it went out of the chat. */
  readonly at: string;
  /** How many messages of the person stood before it, and a digest of the last of them: only there it fits in again. */
  readonly turns: number;
  readonly before: string;
  /** Its rows, as the chat saves them. */
  readonly rows: readonly JsonValue[];
}

const known = new WeakMap<DurableRunStore, Map<string, readonly ReplacedRows[]>>();

function inRecord(record: DurableRunRecord): readonly ReplacedRows[] {
  const saved = ownField(record.metadata ?? {}, REPLACED);
  const deletedAt = ownField(record.metadata ?? {}, "deletedAt");
  if (!Array.isArray(saved)) return [];
  return (saved as readonly JsonValue[]).flatMap((entry) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
    const [id, at, turns, before, rows] = ["id", "at", "turns", "before", "rows"].map((key) =>
      ownField(entry, key),
    );
    if (typeof id !== "string" || typeof at !== "string" || typeof before !== "string") return [];
    if (typeof turns !== "number" || !Array.isArray(rows)) return [];
    // An older version that deletes the chat does not know of these.
    if (typeof deletedAt === "string" && at <= deletedAt) return [];
    return [{ id, at, turns, before, rows: rows as readonly JsonValue[] }];
  });
}

/** The record was read or written: from here on the chat knows what it keeps, also what another window took out. */
export function noteReplaced(
  store: DurableRunStore,
  recordId: string,
  record: DurableRunRecord,
): void {
  const byRecord = known.get(store) ?? new Map<string, readonly ReplacedRows[]>();
  known.set(store, byRecord.set(savedUnder(recordId), inRecord(record)));
}

/** What a deletion adds to its write: a field without a value is not saved. */
export const withoutReplaced = (record: DurableRunRecord): JsonObject =>
  (ownField(record.metadata ?? {}, REPLACED) === undefined
    ? {}
    : { [REPLACED]: undefined }) as unknown as JsonObject;

/** What the chat keeps, the newest first. */
export const replacedIn = (store: DurableRunStore, recordId: string): readonly ReplacedRows[] =>
  [...(known.get(store)?.get(savedUnder(recordId)) ?? [])].reverse();

/** Adds to what the record keeps, or takes the entry `without` out. Throws when it cannot be saved. */
export async function changeReplaced(
  store: DurableRunStore,
  chat: string,
  change: { readonly add?: Omit<ReplacedRows, "id" | "at">; readonly without?: string },
): Promise<string> {
  const recordId = savedUnder(chat);
  const id = randomUUID();
  const patch = (record: DurableRunRecord) => {
    const { add } = change;
    /** The same message with the same answer at the same place, from a window that was killed before the new one was saved. */
    const isSame = (entry: ReplacedRows): boolean =>
      add !== undefined &&
      entry.turns === add.turns &&
      entry.before === add.before &&
      JSON.stringify(entry.rows) === JSON.stringify(add.rows);
    const kept = inRecord(record).filter((entry) => entry.id !== change.without && !isSame(entry));
    const added =
      change.add === undefined ? [] : [{ id, at: new Date().toISOString(), ...change.add }];
    return {
      metadata: { [REPLACED]: [...kept, ...added].slice(-KEPT_AT_MOST) as unknown as JsonValue },
    };
  };
  if (canReadModifyWrite(store)) {
    noteReplaced(store, recordId, await store.updateFrom(recordId, patch));
    return id;
  }
  const record = await store.get(recordId);
  if (record === undefined) throw new Error("The chat has no record.");
  noteReplaced(store, recordId, await store.update(recordId, patch(record)));
  return id;
}
