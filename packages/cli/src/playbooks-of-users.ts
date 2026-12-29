import type { MemoryRecord } from "@omega/core";
import { isPlaybook } from "@omega/memory";

export {
  everyPlaybookMadeOf,
  hasItsTasks,
  isNamelessPlaybook,
  isPlaybook,
  playbooksMadeOf,
  playbooksOfUsers,
} from "@omega/memory";

/** `records` with the playbooks first, so that an erase that is stopped in between leaves none without the task it is made of. */
export function playbooksFirst(records: readonly MemoryRecord[]): readonly MemoryRecord[] {
  return [...records.filter(isPlaybook), ...records.filter((record) => !isPlaybook(record))];
}

/** For the answer of a delete by id. */
export function alsoDeletedLine(count: number): string {
  return `also deleted: ${count} playbook${count === 1 ? "" : "s"} that ${count === 1 ? "was" : "were"} made of it and named no user`;
}
