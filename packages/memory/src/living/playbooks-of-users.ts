/**
 * Playbooks that name no user and are made of a named user's tasks. An earlier version could make such ones. A chat holds one back
 * while a task it is made of is there, so whoever erases that task erases the playbook too, and first: once the task is gone, nothing
 * says any more whose words the playbook has.
 */
import { ownField } from "../internal/own-fields.js";
import type { MemoryRecord } from "../types.js";
import { extractActionEpisodeFromRecord } from "./action-ledger.js";
import { extractPlaybookFromRecord } from "./skill-distiller.js";

function namesUser(record: MemoryRecord): boolean {
  const owner: unknown = ownField(record, "ownerId");
  return typeof owner === "string" && owner !== "";
}

/** A task by its own id, which is of its text only, with the place it was done in. */
function taskPlace(record: MemoryRecord, task: string): string {
  return JSON.stringify([ownField(record, "orgId"), ownField(record, "workspaceId"), task]);
}

function tasksOf(record: MemoryRecord): readonly string[] {
  const playbook = extractPlaybookFromRecord(record);
  const tasks: unknown = playbook && ownField(playbook, "provenanceEpisodeIds");
  return Array.isArray(tasks) ? tasks.map(String) : [];
}

/** @internal Those of `stored` that are made of a task among `going`, whoever did it, and are not in it themselves. */
export function everyPlaybookMadeOf(
  stored: readonly MemoryRecord[],
  going: readonly MemoryRecord[],
): readonly MemoryRecord[] {
  const tasks = new Set<string>();
  for (const record of going) {
    const task = extractActionEpisodeFromRecord(record)?.episodeId;
    if (task !== undefined) tasks.add(taskPlace(record, task));
  }
  if (tasks.size === 0) return [];
  const ids = new Set(going.map(({ id }) => id));
  return stored.filter(
    (record) =>
      !ids.has(record.id) && tasksOf(record).some((task) => tasks.has(taskPlace(record, task))),
  );
}

/** @internal The same, and they name no user. */
export function playbooksMadeOf(
  stored: readonly MemoryRecord[],
  going: readonly MemoryRecord[],
): readonly MemoryRecord[] {
  return everyPlaybookMadeOf(stored, going).filter((record) => !namesUser(record));
}

/**
 * @internal The playbooks among `stored` (every record of the store) that name no user and are made of a named user's task among
 * `going`, the records about to be erased. Those that are in `going` themselves are left out. Erase these before `going`. For Omega's
 * own ways to erase; it is no part of the public API.
 */
export function playbooksOfUsers(
  stored: readonly MemoryRecord[],
  going: readonly MemoryRecord[],
): readonly MemoryRecord[] {
  const ids = new Set(going.map(({ id }) => id));
  return playbooksMadeOf(stored, going.filter(namesUser)).filter(({ id }) => !ids.has(id));
}

/** @internal */
export function isPlaybook(record: MemoryRecord): boolean {
  return extractPlaybookFromRecord(record) !== undefined;
}

/** @internal A playbook that names no user: only the tasks it is made of say whose words it has. */
export function isNamelessPlaybook(record: MemoryRecord): boolean {
  return isPlaybook(record) && !namesUser(record);
}

/** What stands in place of a task in a playbook that was imported as a skill. */
const IMPORTED_SKILL = "gbrain-skill:";

/** @internal Whether every task that `playbook` is made of is among `stored`. */
export function hasItsTasks(playbook: MemoryRecord, stored: readonly MemoryRecord[]): boolean {
  const there = new Set<string>();
  for (const record of stored) {
    const task = extractActionEpisodeFromRecord(record)?.episodeId;
    if (task !== undefined) there.add(taskPlace(record, task));
  }
  return tasksOf(playbook)
    .filter((task) => !task.startsWith(IMPORTED_SKILL))
    .every((task) => there.has(taskPlace(playbook, task)));
}
