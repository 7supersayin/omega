/**
 * The summaries that dreams made of a memory. A dream copies words of the memories it reads into a summary or a lesson and names them in
 * `metadata.consolidatedFrom`. When one of them is erased, the summary goes too: it would keep the erased words, and a chat sends them to
 * the model. The memories it was made of stay, so the next dream makes it again, without the erased one.
 */
import { ownField } from "./internal/own-fields.js";
import { normalizeMemoryDuplicateText } from "./memory-plain-contradictions.js";
import { CONSOLIDATED_FROM_KEY } from "./mgmt/types.js";
import { erasureCouldOwn, erasureIdentityOf } from "./stores/memory-audit-erasure-copy.js";
import {
  isMemoryConnector,
  supportsMemoryOperationRedaction,
  type MemoryOperation,
  type MemoryStore,
} from "./stores/memory.js";
import type { MemoryRecord } from "./types.js";

/** The ids of the memories that a dream made `record` of. None when no dream made it. */
export function dreamSourcesOf(record: MemoryRecord): readonly string[] {
  const metadata: unknown = ownField(record, "metadata");
  if (metadata === null || typeof metadata !== "object") return [];
  const sources: unknown = ownField(metadata, CONSOLIDATED_FROM_KEY);
  if (typeof ownField(metadata, "dreamId") !== "string" || !Array.isArray(sources)) return [];
  return sources.filter((id): id is string => typeof id === "string");
}

/** `ids` and all that `madeOf` leads to from them, each after what was made of it. Without recursion: a chain can have any length. */
function madeFirst(ids: readonly string[], madeOf: (id: string) => readonly string[]): string[] {
  const done = new Set<string>();
  const begun = new Set<string>();
  const open = [...ids].reverse();
  for (let id = open.at(-1); id !== undefined; id = open.at(-1)) {
    if (begun.has(id)) {
      open.pop();
      done.add(id);
      continue;
    }
    begun.add(id);
    for (const made of madeOf(id)) if (!begun.has(made)) open.push(made);
  }
  return [...done];
}

/** Which summaries were made of which memory. */
export class DreamSummaries {
  private readonly madeOf = new Map<string, Map<string, MemoryRecord>>();

  constructor(records: Iterable<MemoryRecord>) {
    for (const record of records) {
      for (const source of dreamSourcesOf(record)) {
        const made = this.madeOf.get(source);
        if (made === undefined) this.madeOf.set(source, new Map([[record.id, record]]));
        else made.set(record.id, record);
      }
    }
  }

  /** The summaries that were made of `id`, or of such a summary: one made of another comes before it. `may` leaves some out. */
  of(
    id: string,
    may: (summary: MemoryRecord) => boolean = () => true,
  ): ReadonlyMap<string, MemoryRecord> {
    const found = new Map<string, MemoryRecord>();
    const ids = madeFirst([id], (source) => {
      const made = [...(this.madeOf.get(source)?.values() ?? [])].filter(may);
      for (const summary of made) found.set(summary.id, summary);
      return made.map((summary) => summary.id);
    });
    return new Map(ids.flatMap((each) => (each === id ? [] : [[each, found.get(each)!] as const])));
  }

  /** `ids` in an order in which each summary comes before the memories it was made of: each then has an erase, and a receipt, of its own. */
  first(ids: readonly string[]): readonly string[] {
    if (this.madeOf.size === 0) return ids;
    const asked = new Set(ids);
    return madeFirst(ids, (id) =>
      [...(this.madeOf.get(id)?.keys() ?? [])].filter((made) => asked.has(made)),
    );
  }
}

export interface SummaryErasure {
  /** The erased memory as it was stored, or undefined when only its id is known. */
  readonly erased: MemoryRecord | undefined;
  /** Summaries that stay. */
  readonly kept: readonly string[];
  readonly redactContent: boolean;
  readonly cascadeLinks: boolean;
  /** The parked records of the store. */
  readonly parked: () => Promise<readonly MemoryRecord[]>;
}

export interface SummariesErased {
  readonly gone: readonly MemoryRecord[];
  /** Whether one is still stored: it was to be kept, or the store did not erase it. */
  readonly left: boolean;
}

/** Whether no organization and no owner stands in the way: a dream never makes one summary of the memories of two. */
export function couldBeMadeOf(erased: MemoryRecord | undefined, summary: MemoryRecord): boolean {
  if (erased === undefined) return true;
  return (["orgId", "ownerId"] as const).every((field) => {
    const own = ownField(erased, field) ?? "",
      other = ownField(summary, field) ?? "";
    return own === "" || other === "" || own === other;
  });
}

/** The live and the parked records in which summaries are looked for. */
export interface SummaryRecords {
  readonly live: readonly MemoryRecord[];
  readonly parked: readonly MemoryRecord[];
}

/** Erases the summaries among `records` that were made of one of `ids`, with the links that name them. */
export async function eraseSummariesOf(
  store: MemoryStore,
  ids: readonly string[],
  how: SummaryErasure,
  { live, parked }: SummaryRecords,
): Promise<SummariesErased> {
  if (ids.length === 0) return { gone: [], left: false };
  const connector = isMemoryConnector(store) ? store : undefined;
  const summaries = new DreamSummaries([...parked, ...live]); // the live one counts when an id is both
  const may = (one: MemoryRecord): boolean =>
    !ids.includes(one.id) && couldBeMadeOf(how.erased, one);
  const goes = (one: MemoryRecord): boolean => may(one) && !how.kept.includes(one.id);
  const gone = new Map<string, MemoryRecord>();
  for (const summary of ids.flatMap((id) => [...summaries.of(id, goes).values()])) {
    if (gone.has(summary.id)) continue;
    if (how.cascadeLinks && connector !== undefined)
      for (const { id, sourceId, targetId } of await connector.listLinks())
        if (sourceId === summary.id || targetId === summary.id) await connector.deleteLink(id);
    const deleted = await store.delete(summary.id, { redactContent: how.redactContent });
    const wasParked = !deleted && parked.some(({ id }) => id === summary.id);
    if (!deleted && !(wasParked && (await how.parked()).every(({ id }) => id !== summary.id)))
      continue;
    gone.set(summary.id, summary);
    if (how.redactContent && supportsMemoryOperationRedaction(store))
      await store.redactMemoryOperations(summary.id, { includeLinks: connector !== undefined });
  }
  const left = ids.some((id) => [...summaries.of(id, may).keys()].some((one) => !gone.has(one)));
  return { gone: [...gone.values()], left };
}

/** The memories that dreams took out because they said the same as `erased`: the log still has the text of each. */
export function equalOnesTakenOut(
  erased: MemoryRecord,
  operations: readonly MemoryOperation[],
): readonly string[] {
  const place = erasureIdentityOf(erased),
    text = normalizeMemoryDuplicateText(erased.content);
  const isEqual = ({ kind, memoryId, before, metadata }: MemoryOperation): boolean => {
    if (kind !== "record.delete" || memoryId === erased.id) return false;
    if (before === undefined || place === undefined) return false;
    if (typeof ownField(metadata ?? {}, "dreamId") !== "string") return false;
    const at = erasureIdentityOf(before),
      content: unknown = ownField(before, "content");
    return (
      at !== undefined &&
      erasureCouldOwn(place, at) &&
      typeof content === "string" &&
      normalizeMemoryDuplicateText(content) === text
    );
  };
  return [...new Set(operations.filter(isEqual).flatMap(({ memoryId }) => memoryId ?? []))];
}
