// Whom the project's memory names: one concern. A record that a conversation left says whose it is and in which session, also after
// its run was deleted (evidence.ts). Read once in the process that holds the project's code; only names, times and counts leave it.

import type { OmegaRuntime } from "@omega/core";
import type { StudioProjectEntry } from "../project/types.js";
import type { StudioWorkflowFixture } from "../server.js";
import { ownField } from "../own-fields.js";
import type { MemoryNames } from "./evidence.js";

interface MemoryNamesApp {
  readonly runtime?: OmegaRuntime;
  /** An app in a worker: undefined when the worker did not answer. */
  memoryNames?(before: string): Promise<readonly MemoryNames[] | undefined>;
}

const own = (value: unknown, key: string): string | undefined => {
  const text =
    value !== null && typeof value === "object" && Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key]
      : undefined;
  return typeof text === "string" && text !== "" ? text : undefined;
};

/** The names in `records` that were written before `before`, by session, owner and workspace. */
export function memoryNamesOf(records: Iterable<object>, before: string): readonly MemoryNames[] {
  const found = new Map<string, { names: Omit<MemoryNames, "runs">; runs: Set<string> }>();
  for (const record of records) {
    const metadata = (record as { readonly metadata?: unknown }).metadata;
    const sessionId = own(record, "sessionId") ?? own(metadata, "sessionId");
    const at = own(record, "createdAt");
    if (sessionId === undefined || at === undefined || at >= before) continue;
    const ownerId = own(record, "ownerId");
    const workspaceId = own(record, "workspaceId");
    const key = JSON.stringify([sessionId, ownerId, workspaceId]);
    const use = found.get(key) ?? {
      names: { sessionId, ownerId, workspaceId, firstAt: at, lastAt: at },
      runs: new Set(),
    };
    const { firstAt, lastAt } = use.names;
    use.names = {
      ...use.names,
      firstAt: at < firstAt ? at : firstAt,
      lastAt: at > lastAt ? at : lastAt,
    };
    use.runs.add(own(metadata, "runId") ?? "");
    found.set(key, use);
  }
  return [...found.values()].map(({ names, runs }) => ({ ...names, runs: runs.size }));
}

/** The names in the memory of one entry; empty for an entry without memory, undefined when it could not be read. */
export async function fixtureMemoryNames(
  fixture: StudioWorkflowFixture | undefined,
  before: string,
): Promise<readonly MemoryNames[] | undefined> {
  const app = fixture?.app as MemoryNamesApp | undefined;
  if (app?.memoryNames !== undefined) return app.memoryNames(before);
  const memory = (app === undefined ? fixture?.runnerOptions?.runtime : app.runtime)?.memory;
  return memory === undefined ? [] : memoryNamesOf(await memory.list(), before);
}

/** The names in the memory of a project's entries; undefined when one of them could not be read. Entries may share a store. */
export async function projectMemoryNames(
  entries: Iterable<StudioProjectEntry>,
  before: string,
): Promise<readonly MemoryNames[] | undefined> {
  const found = new Map<string, MemoryNames>();
  for (const { kind, body, loadError } of entries) {
    // A bridge's process and an Omega Agents session keep no memory here.
    if (kind === "bridge" || kind === "omega-agent") continue;
    if (loadError !== undefined) return undefined;
    const names = await fixtureMemoryNames(body?.fixture, before).catch(() => undefined);
    if (names === undefined) return undefined;
    for (const use of names) {
      const key = JSON.stringify([
        use.sessionId,
        ownField(use, "ownerId"),
        ownField(use, "workspaceId"),
      ]);
      const known = found.get(key);
      if (known === undefined || known.runs < use.runs) found.set(key, use);
    }
  }
  return [...found.values()];
}
