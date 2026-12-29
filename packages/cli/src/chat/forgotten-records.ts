/** What `/forget undo` puts back: the records of the last forget of this chat, by the command or by the agent's tool. */
import type { MemoryRecord } from "@omega/core";
import { ownField } from "../own-fields.js";

export interface ForgottenRecords {
  get(): readonly MemoryRecord[];
  /** Keeps `records` as the last forget. With `run`, the agent's run: what its tool erases in several calls of one run is one forget. */
  keep(records: readonly MemoryRecord[], run?: string): void;
}

/** What a person gets back with `record`: its words for whom they are, or the past requests it stands for. */
const givesBack = (record: MemoryRecord): string => {
  const place = (["content", "scope", "workspaceId", "ownerId"] as const).map(
    (name) => ownField(record, name) ?? null,
  );
  return JSON.stringify([...place, ownField(record.metadata ?? {}, "turns") ?? null]);
};

export function createForgottenRecords(): ForgottenRecords {
  let last: readonly MemoryRecord[] = [];
  let lastRun: string | undefined;
  return {
    get: () => last,
    keep(records, run) {
      const again = new Set(records.map(givesBack)); // saved anew in between and erased once more: it comes back once
      const earlier =
        run !== undefined && run === lastRun
          ? last.filter((one) => !again.has(givesBack(one)))
          : [];
      last = [...earlier, ...records];
      lastRun = run;
    },
  };
}

/** The run of a request that a person types: the same one again goes on where the first stopped. */
export const forgetRun = (request: string): string =>
  `/forget ${request.replace(/\s+/gu, " ").trim().toLowerCase()}`;

/** What the answer of the agent's `forget`, and its card, say of memories that say the same and that the model of the chat may not be told. */
export function keptFromModelLines(count = 0): readonly string[] {
  if (count === 0) return [];
  return count === 1
    ? ["1 memory that is kept from this model says the same and is still stored: /memory shows it"]
    : [
        `${count} memories that are kept from this model say the same and are still stored: /memory shows them`,
      ];
}
