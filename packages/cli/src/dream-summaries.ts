/**
 * The summaries that dreams made of a memory, for `/forget` and the model's forget tool. The memory package erases them with the memory
 * they were made of. Here they come first, so that each has an answer of its own, and `/forget undo` leaves them out: the text of one can
 * be of several people, and the next dream makes it again of what is stored then.
 */
import type { MemoryRecord } from "@omega/core";
import { ownField } from "./own-fields.js";

/** The ids of the memories that a dream made `record` of; none when no dream made it. */
export function dreamSourcesOf(record: MemoryRecord): readonly string[] {
  const metadata: unknown = ownField(record, "metadata");
  if (metadata === null || typeof metadata !== "object") return [];
  const sources: unknown = ownField(metadata, "consolidatedFrom");
  if (typeof ownField(metadata, "dreamId") !== "string" || !Array.isArray(sources)) return [];
  return sources.filter((id): id is string => typeof id === "string");
}

export const isDreamSummary = (record: MemoryRecord): boolean => dreamSourcesOf(record).length > 0;

/** For each memory, by its id, the summaries among `records` that were made of it. */
function summariesBySource(
  records: readonly MemoryRecord[],
): ReadonlyMap<string, readonly MemoryRecord[]> {
  const made = new Map<string, MemoryRecord[]>();
  for (const record of records) {
    for (const source of new Set(dreamSourcesOf(record))) {
      const others = made.get(source);
      if (others === undefined) made.set(source, [record]);
      else others.push(record);
    }
  }
  return made;
}

/** The summaries among `records` that were made of one of `ids`, or of such a summary. */
export function summariesMadeOf(
  records: readonly MemoryRecord[],
  ids: ReadonlySet<string>,
): readonly MemoryRecord[] {
  const made = summariesBySource(records);
  const found = new Map<string, MemoryRecord>();
  const open = [...ids];
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    for (const summary of made.get(id) ?? []) {
      if (ids.has(summary.id) || found.has(summary.id)) continue;
      found.set(summary.id, summary);
      open.push(summary.id);
    }
  }
  return records.filter((record) => found.has(record.id));
}

/** `records` with the summaries first, and before them the summaries that were made of a summary. */
export function summariesFirst(records: readonly MemoryRecord[]): readonly MemoryRecord[] {
  const made = summariesBySource(records);
  if (made.size === 0) return records;
  const done = new Set<MemoryRecord>();
  const begun = new Set<MemoryRecord>();
  // Without recursion: a chain of summaries can have any length.
  const open = records.filter(isDreamSummary).reverse();
  for (let record = open.at(-1); record !== undefined; record = open.at(-1)) {
    if (begun.has(record)) {
      open.pop();
      done.add(record);
      continue;
    }
    begun.add(record);
    for (const summary of made.get(record.id) ?? []) if (!begun.has(summary)) open.push(summary);
  }
  return [...done, ...records.filter((record) => !done.has(record))];
}

/** What a person reads after a forget when summaries went too. `canUndo`: this chat has a `/forget undo`. */
export function forgottenSummariesLines(
  count: number | undefined,
  canUndo = true,
): readonly string[] {
  if (count === undefined || count === 0) return [];
  const went =
    count === 1
      ? "1 summary that a dream made of it was erased too."
      : `${count} summaries that dreams made of it were erased too.`;
  return [
    canUndo
      ? `${went} /forget undo does not bring back a summary; a later dream can make one again.`
      : `${went} A later dream can make one again.`,
  ];
}
